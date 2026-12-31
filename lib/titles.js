/**
 * Auxiliary-model title generation queue (docs/API-CONTRACT.md §5.3–§5.4).
 *
 * One current job per prompt id, FIFO across ids with `limits.titleConcurrency`
 * active jobs. A job is:
 *   slot.resolve(undefined, signal)
 *   -> ctx.llm.prepareCall({ ...route, maxTokens }, signal, configure)
 *   -> call.stream({ ...call.config, messages, system, purpose:'prompt-title', signal })
 *   -> BlockAssembler -> strict finish/text checks -> sanitizeGeneratedTitle
 *   -> titleMatchesLanguage against the body-derived target
 *   -> store.finalizeTitle (conditional settlement under the store lock).
 *
 * Failures, timeouts, and unusable model output settle the record to a
 * deterministic fallback title. A confident title-language mismatch retries
 * the model once within the same job and timeout budget; a second mismatch
 * settles to the body-derived fallback with a bounded diagnostic. Superseded,
 * deleted, or disposed jobs never write anything.
 */
import { BlockAssembler, createUserMessage } from '@deepseek-ai/dsh-llm'
import {
  buildTitleSystemPrompt, buildTitleUserText, fallbackTitle, sanitizeGeneratedTitle,
} from './titles-format.js'
import { detectLanguage, titleMatchesLanguage } from './language.js'
import { normalizeLimits } from './limits.js'
import { truncateText } from './util.js'

export { fallbackTitle, sanitizeGeneratedTitle }

/** Internal marker for a title that stayed in the wrong language after retry. */
class TitleLanguageMismatchError extends Error {
  constructor(message) {
    super(message)
    this.name = 'TitleLanguageMismatch'
  }
}

function describeLanguage(detection) {
  if (detection === null || detection === undefined) return 'unknown language'
  const code = typeof detection.code === 'string' && detection.code !== '' ? detection.code : 'unknown'
  const name = typeof detection.name === 'string' && detection.name !== '' ? detection.name : code
  return `${code} (${name})`
}

function languageMismatchDiagnostic(target, detected) {
  return `title language mismatch after 2 attempts: expected ${describeLanguage(target)}, got ${describeLanguage(detected)}`
}

/**
 * @param {{ctx: object, store: object, slot: {resolve: Function}, limits?: object}} deps
 */
export function createTitleService({ ctx, store, slot, limits: rawLimits }) {
  const limits = normalizeLimits(rawLimits ?? {})
  const concurrency = limits.titleConcurrency
  const timeoutMs = limits.titleTimeoutMs

  /** @type {Map<string, any>} current job per prompt id (queued or active) */
  const jobs = new Map()
  /** @type {any[]} FIFO queue of jobs not yet started */
  const queue = []
  /** @type {Set<Function>} waiters for whenIdle() */
  const idleWaiters = new Set()
  let activeCount = 0
  let jobCounter = 0
  let disposed = false
  /** @type {Promise<void>|null} */
  let startPromise = null
  const shutdownController = new AbortController()

  function logWarn(message) {
    try {
      ctx?.logger?.warn?.(message)
    } catch {
      // Logging must never break a title job.
    }
  }

  function isIdle() {
    return activeCount === 0 && queue.length === 0
  }

  function settleIdleWaiters() {
    if (!isIdle()) return
    for (const resolve of [...idleWaiters]) {
      idleWaiters.delete(resolve)
      resolve()
    }
  }

  function isCurrentJob(job) {
    return !disposed && jobs.get(job.id) === job
  }

  function abortJob(job, reason) {
    job.cancelled = true
    try {
      job.controller.abort(new Error(reason))
    } catch {
      // ignore abort errors
    }
  }

  /** Cancel and remove the current job for `id` (no new job is enqueued). */
  function supersede(id) {
    const existing = jobs.get(id)
    if (existing === undefined) return
    jobs.delete(id)
    const index = queue.indexOf(existing)
    if (index !== -1) queue.splice(index, 1)
    abortJob(existing, 'title job superseded')
    settleIdleWaiters()
  }

  function describeFailure(error) {
    if (error instanceof Error) {
      const code = typeof error.code === 'string' ? error.code : ''
      const message = typeof error.message === 'string' ? error.message : ''
      if (message !== '' && code !== '' && !message.includes(code)) return `${code}: ${message}`
      if (message !== '') return message
      if (code !== '') return code
      return error.name || 'title job failed'
    }
    if (typeof error === 'string' && error !== '') return error
    return 'title job failed'
  }

  function describeFinish(finish) {
    const kind = finish && typeof finish.kind === 'string' ? finish.kind : 'unknown'
    if (kind === 'tool-calls') return 'title model requested tool calls'
    if (kind === 'max-tokens') return 'title model reached the token limit'
    if (kind === 'error' || kind === 'aborted') {
      const failure = finish.failure ?? {}
      const code = typeof failure.code === 'string' ? failure.code : ''
      const message = typeof failure.message === 'string' ? failure.message : ''
      if (message !== '' && code !== '' && !message.includes(code)) return `${code}: ${message}`
      if (message !== '') return message
      if (code !== '') return code
      return kind === 'aborted' ? 'title request was aborted' : 'title model failed'
    }
    return `unexpected title finish: ${kind}`
  }

  function titleDiagnostic(text) {
    const cleaned = String(text).replace(/\s+/g, ' ').trim()
    const bounded = truncateText(cleaned === '' ? 'title job failed' : cleaned, 200)
    return bounded === '' ? 'title job failed' : bounded
  }

  function resolveLlm() {
    let candidate
    try {
      if (typeof ctx?.get === 'function') candidate = ctx.get('llm')
    } catch {
      candidate = undefined
    }
    if (candidate === undefined || candidate === null) candidate = ctx?.llm
    return candidate
  }

  async function runPipeline(body, target, signal) {
    if (signal.aborted) throw signal.reason instanceof Error ? signal.reason : new Error('title job aborted')
    if (slot === null || slot === undefined || typeof slot.resolve !== 'function') {
      throw new Error('title task slot is unavailable')
    }
    const selection = await slot.resolve(undefined, signal)
    if (signal.aborted) throw signal.reason instanceof Error ? signal.reason : new Error('title job aborted')
    if (selection === null || typeof selection !== 'object' || selection.route === null || typeof selection.route !== 'object') {
      throw new Error('title task route is unavailable')
    }
    const { route, configure } = selection
    const llm = resolveLlm()
    if (llm === null || llm === undefined || typeof llm.prepareCall !== 'function') {
      throw new Error('LLM service is unavailable')
    }
    const call = await llm.prepareCall({ ...route, maxTokens: limits.titleMaxTokens }, signal, configure)
    if (signal.aborted) throw signal.reason instanceof Error ? signal.reason : new Error('title job aborted')
    if (call === null || call === undefined || typeof call.stream !== 'function') {
      throw new Error('LLM call could not be prepared')
    }
    const system = buildTitleSystemPrompt(limits.maxTitleChars, target)
    const messages = [createUserMessage({
      content: [{ type: 'text', text: buildTitleUserText(body, limits.titleMaxInputChars) }],
      source: { kind: 'dsh-prompt-library' },
    })]
    const options = {
      ...call.config,
      messages,
      system,
      purpose: 'prompt-title',
      signal,
    }
    const assembler = new BlockAssembler()
    for await (const chunk of call.stream(options)) {
      if (signal.aborted) throw signal.reason instanceof Error ? signal.reason : new Error('title job aborted')
      assembler.push(chunk)
    }
    if (signal.aborted) throw signal.reason instanceof Error ? signal.reason : new Error('title job aborted')
    const finish = assembler.finish
    if (!finish || finish.kind !== 'stop') throw new Error(describeFinish(finish))
    const blocks = assembler.blocks()
    if (blocks.some((block) => block && block.type === 'tool-call')) {
      throw new Error('title model returned tool calls')
    }
    const rawText = blocks
      .filter((block) => block && block.type === 'text' && typeof block.text === 'string')
      .map((block) => block.text)
      .join('\n')
    const title = sanitizeGeneratedTitle(rawText, limits.maxTitleChars)
    if (title === '') throw new Error('title model returned an empty title')
    return title
  }

  async function runJob(job) {
    const { id } = job
    const timeoutController = new AbortController()
    let timedOut = false
    let timer
    const clearTimer = () => {
      if (timer !== undefined) {
        clearTimeout(timer)
        timer = undefined
      }
    }
    timer = setTimeout(() => {
      timedOut = true
      try { timeoutController.abort(new Error(`timeout after ${timeoutMs}ms`)) } catch { /* ignore */ }
    }, timeoutMs)
    if (typeof timer.unref === 'function') timer.unref()
    const signal = AbortSignal.any([job.controller.signal, shutdownController.signal, timeoutController.signal])
    let onAbort
    const aborted = new Promise((_, reject) => {
      onAbort = () => {
        if (timedOut) reject(new Error(`timeout after ${timeoutMs}ms`))
        else reject(signal.reason instanceof Error ? signal.reason : new Error('title job aborted'))
      }
      if (signal.aborted) onAbort()
      else signal.addEventListener('abort', onAbort, { once: true })
    })
    aborted.catch(() => {})
    try {
      const record = await store.get(id)
      if (record === undefined || record === null || record.titleState !== 'pending') return
      if (!isCurrentJob(job)) return
      // Targets are always derived from the stored body, regardless of how
      // the record was saved (messages, extracted prompts, blocks, manual).
      const target = detectLanguage(record.body)
      const runAttempt = () => Promise.race([runPipeline(record.body, target, signal), aborted])
      let title = await runAttempt()
      if (signal.aborted && timedOut) throw new Error(`timeout after ${timeoutMs}ms`)
      if (!isCurrentJob(job)) return
      let verdict = titleMatchesLanguage(title, target)
      if (!verdict.ok && verdict.confident) {
        // One retry with the same target, inside the same job timeout budget.
        const retried = await runAttempt()
        if (signal.aborted && timedOut) throw new Error(`timeout after ${timeoutMs}ms`)
        if (!isCurrentJob(job)) return
        verdict = titleMatchesLanguage(retried, target)
        if (!verdict.ok && verdict.confident) {
          throw new TitleLanguageMismatchError(languageMismatchDiagnostic(target, verdict.detected))
        }
        title = retried
      }
      clearTimer()
      await store.finalizeTitle(id, (current) => {
        if (current === undefined || current === null || current.titleState !== 'pending') return null
        if (!isCurrentJob(job)) return null
        return { title, titleState: 'ready', titleSource: 'auxiliary' }
      })
    } catch (error) {
      clearTimer()
      if (!isCurrentJob(job)) return
      const message = error instanceof TitleLanguageMismatchError
        ? error.message
        : (timedOut ? `timeout after ${timeoutMs}ms` : describeFailure(error))
      const diagnostic = titleDiagnostic(message)
      try {
        await store.finalizeTitle(id, (current) => {
          if (current === undefined || current === null || current.titleState !== 'pending') return null
          if (!isCurrentJob(job)) return null
          return {
            title: fallbackTitle(current.body, limits.maxTitleChars),
            titleState: 'fallback',
            titleSource: 'fallback',
            titleError: diagnostic,
          }
        })
      } catch (settleError) {
        logWarn(`dsh-prompt-library: could not record title fallback: ${describeFailure(settleError)}`)
      }
    } finally {
      clearTimer()
      if (onAbort !== undefined) {
        try { signal.removeEventListener('abort', onAbort) } catch { /* ignore */ }
      }
      if (jobs.get(id) === job) jobs.delete(id)
      activeCount -= 1
      settleIdleWaiters()
      pump()
    }
  }

  function pump() {
    while (!disposed && activeCount < concurrency && queue.length > 0) {
      const job = queue.shift()
      if (job.cancelled || jobs.get(job.id) !== job) continue
      activeCount += 1
      job.active = true
      // runJob contains its own try/catch/finally; the extra catch is a last
      // resort that keeps a crash from becoming an unhandled rejection.
      void runJob(job).catch((error) => {
        logWarn(`dsh-prompt-library: title job crashed: ${describeFailure(error)}`)
      })
    }
    settleIdleWaiters()
  }

  function enqueueNewJob(id) {
    jobCounter += 1
    const job = {
      id,
      token: jobCounter,
      controller: new AbortController(),
      cancelled: false,
      active: false,
    }
    jobs.set(id, job)
    queue.push(job)
    pump()
  }

  /** Supersede any current job for `id` and enqueue a new one. */
  function schedule(id) {
    if (disposed || typeof id !== 'string' || id === '') return
    supersede(id)
    enqueueNewJob(id)
  }

  /** Enqueue a job only when none is queued or active for `id`. */
  function ensureScheduled(id) {
    if (disposed || typeof id !== 'string' || id === '') return
    if (jobs.has(id)) return
    enqueueNewJob(id)
  }

  /** Drop the current job for `id` without enqueueing another (delete). */
  function drop(id) {
    if (typeof id !== 'string' || id === '') return
    supersede(id)
  }

  /**
   * Load the store and enqueue every pending record. Never throws: a corrupt
   * store is surfaced by routes and starts no jobs.
   */
  function start() {
    if (startPromise !== null) return startPromise
    startPromise = (async () => {
      if (disposed) return
      let records
      try {
        records = await store.list()
      } catch (error) {
        logWarn(`dsh-prompt-library: title queue did not start: ${describeFailure(error)}`)
        return
      }
      if (disposed) return
      for (const record of records) {
        if (record && record.titleState === 'pending') ensureScheduled(record.id)
      }
    })()
    return startPromise
  }

  /** Abort queued/active jobs on plugin shutdown; pending records stay pending. */
  function dispose() {
    if (disposed) return
    disposed = true
    for (const job of [...jobs.values()]) {
      job.cancelled = true
      try { job.controller.abort(new Error('title service disposed')) } catch { /* ignore */ }
    }
    jobs.clear()
    queue.length = 0
    try { shutdownController.abort(new Error('title service disposed')) } catch { /* ignore */ }
    settleIdleWaiters()
  }

  function whenIdle() {
    if (isIdle()) return Promise.resolve()
    return new Promise((resolve) => { idleWaiters.add(resolve) })
  }

  return {
    start,
    dispose,
    schedule,
    ensureScheduled,
    supersede,
    drop,
    whenIdle,
  }
}
