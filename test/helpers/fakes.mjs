/**
 * Deterministic fakes for the host title pipeline and the session services.
 * No network, no real timers unless a test drives them explicitly.
 */

export function makeCtx(services = {}) {
  const ctx = {
    ...services,
    get(name) { return services[name] },
    logger: { warn() {}, info() {}, error() {}, debug() {} },
    effect(fn) { return fn() },
    inject(names, cb) {
      const child = makeCtx(Object.fromEntries(names.map(name => [name, services[name]])))
      cb(child)
      return { await: async () => undefined }
    },
  }
  return ctx
}

export function createFakeSlot({ route = { provider: 'stub-provider', model: 'stub-model' }, configure, resolve } = {}) {
  const record = { resolves: [] }
  const slot = {
    record,
    async resolve(primary, signal) {
      record.resolves.push({ primary, signal, active: signal ? !signal.aborted : undefined })
      if (resolve) return await resolve(primary, signal)
      return { route: { ...route }, configure: configure ?? (controls => controls) }
    },
  }
  return slot
}

export async function* titleStream(text, finish = { kind: 'stop' }) {
  if (text !== undefined && text !== null && text !== '') yield { type: 'text-delta', index: 0, text }
  yield { type: 'finish', reason: finish }
}

/** Async generator of arbitrary chunks, optionally awaiting gates between them. */
export async function* chunksGenerator(chunks) {
  for (const chunk of chunks) {
    if (typeof chunk === 'function') {
      const value = await chunk()
      if (value !== undefined) yield value
    } else yield chunk
  }
}

export function createFakeLlm(options = {}) {
  const record = { prepares: [], streams: [], streamOpened: [] }
  let seq = 0
  const llm = {
    record,
    options,
    async prepareCall(params, signal, configure) {
      seq += 1
      const id = seq
      record.prepares.push({ seq: id, params, signal, configure })
      if (options.prepare) {
        const result = await options.prepare({ seq: id, params, signal, configure })
        if (result !== undefined) return result
      }
      const config = { ...params }
      return {
        config,
        stream(streamOptions) {
          record.streams.push({ seq: id, options: streamOptions })
          const gen = options.stream
            ? options.stream({ seq: id, options: streamOptions, signal, config })
            : titleStream(options.title ?? 'Harbor Lights', options.finish ?? { kind: 'stop' })
          return (async function* wrapped() {
            record.streamOpened.push(id)
            yield* gen
          })()
        },
      }
    },
  }
  return llm
}

export function textBlock(text) {
  return { type: 'text', text }
}

export function assistantEvent(seq, messageId, content) {
  return { type: 'assistant/message', seq, data: { message: { id: messageId, role: 'assistant', content } } }
}

/**
 * Fake sessions + sessionPersistence services.
 * - live: sessionId -> session object (e.g. { id, seq })
 * - logs: sessionId -> event array returned by handle.read(from, count)
 * - stats: sessionId -> {eventCount} | Error | undefined (absent)
 */
export function createSessionEnv({ live = {}, logs = {}, stats = {} } = {}) {
  const liveMap = new Map(Object.entries(live))
  const logMap = new Map(Object.entries(logs))
  const statMap = new Map(Object.entries(stats))
  const calls = { get: [], flush: [], stat: [], open: [], read: [], close: [] }

  const sessions = {
    get(sessionId) { calls.get.push(sessionId); return liveMap.get(sessionId) },
    async flush(session) { calls.flush.push(session) },
  }

  const persistence = {
    async stat(sessionId) {
      calls.stat.push(sessionId)
      if (!statMap.has(sessionId)) return undefined
      const value = statMap.get(sessionId)
      if (value instanceof Error) throw value
      return { ...value }
    },
    async open(sessionId, mode) {
      calls.open.push({ sessionId, mode })
      if (!logMap.has(sessionId)) {
        const error = new Error(`no log for ${sessionId}`)
        error.code = 'ENOENT'
        throw error
      }
      const events = logMap.get(sessionId)
      const handle = {
        async read(from, count, opts) {
          calls.read.push({ sessionId, from, count, signal: opts?.signal })
          return { events: events.slice(from, from + count) }
        },
        async close() { calls.close.push(sessionId) },
        async [Symbol.asyncDispose]() { await handle.close() },
      }
      return handle
    },
  }

  return { calls, sessions, persistence, liveMap, logMap, statMap }
}

/** A promise that is resolved/rejected from outside. */
export function deferred() {
  let resolve
  let reject
  const promise = new Promise((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

/** Async generator that yields `first`, then waits on gate.promise before finishing. */
export function gatedTextStream(first, gate, finish = { kind: 'stop' }) {
  return (async function* gated() {
    if (first) yield { type: 'text-delta', index: 0, text: first }
    await gate.promise
    yield { type: 'finish', reason: finish }
  })()
}
