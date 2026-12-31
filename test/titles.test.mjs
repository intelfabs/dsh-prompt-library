import assert from 'node:assert/strict'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import test from 'node:test'
import {
  chunksGenerator, createFakeLlm, createFakeSlot, deferred, gatedTextStream, makeCtx, titleStream,
} from './helpers/fakes.mjs'
import {
  cleanup, FIXED_NOW, flushMicrotasks, makeFallbackRecord, makePendingRecord, makeRecord, makeTempDir, waitFor,
} from './helpers/fixtures.mjs'
import { loadHostModules, requireExport } from './helpers/surface.mjs'

const modules = await loadHostModules()
const createPromptStore = requireExport(modules, 'createPromptStore')
const createTitleService = requireExport(modules, 'createTitleService')
const DEFAULT_LIMITS = requireExport(modules, 'DEFAULT_LIMITS')
const fallbackTitle = requireExport(modules, 'fallbackTitle')
const TITLE_MARKER = requireExport(modules, 'TITLE_MARKER')

async function setupService(t, { limits: limitOverrides = {}, llm: llmOptions = {}, slot: slotOptions = {}, fileContent } = {}) {
  const root = await makeTempDir('dsh-prompt-library-titles-')
  const stateDir = join(root, 'state')
  if (fileContent !== undefined) {
    await mkdir(stateDir, { recursive: true })
    await writeFile(join(stateDir, 'prompts.v1.json'), fileContent, 'utf8')
  }
  const limits = { ...DEFAULT_LIMITS, ...limitOverrides }
  const store = createPromptStore({ stateDir, limits })
  const slot = createFakeSlot(slotOptions)
  const llm = createFakeLlm(llmOptions)
  const ctx = makeCtx({ llm })
  const titles = createTitleService({ ctx, store, slot, limits })
  t.after(async () => {
    try { titles.dispose() } catch { /* cleanup */ }
    await cleanup(root)
  })
  const filePath = join(stateDir, 'prompts.v1.json')
  return { root, stateDir, filePath, store, slot, llm, ctx, titles, limits }
}

const userTextOf = options => options?.messages?.[0]?.content?.[0]?.text ?? ''
const isAbortSignal = value => value instanceof AbortSignal

test('a title job follows slot.resolve -> prepareCall -> stream with the auxiliary task payload', async t => {
  const order = []
  const configure = (controls) => ({ ...controls, configured: true })
  let capturedResolve
  let capturedPrepare
  let capturedStream
  const env = await setupService(t, {
    slot: {
      resolve: async (primary, signal) => {
        order.push('resolve')
        capturedResolve = { primary, signal }
        return { route: { provider: 'aux-provider', model: 'aux-model' }, configure }
      },
    },
    llm: {
      prepare: async (args) => {
        order.push('prepare')
        capturedPrepare = args
        return undefined
      },
      stream: ({ options }) => {
        order.push('stream')
        capturedStream = options
        return titleStream('**"Harbor Lights"**')
      },
    },
  })
  const body = 'Draft a calm harbor status update.'
  const saved = await env.store.save({ body, source: null })
  const id = saved.prompt.id
  env.titles.schedule(id)
  await env.titles.whenIdle()

  assert.deepEqual(order, ['resolve', 'prepare', 'stream'], 'resolve -> prepareCall -> stream order')
  assert.equal(capturedResolve.primary, undefined, 'no primary route is passed to slot.resolve')
  assert.ok(isAbortSignal(capturedResolve.signal))
  assert.deepEqual({ ...capturedPrepare.params }, { provider: 'aux-provider', model: 'aux-model', maxTokens: DEFAULT_LIMITS.titleMaxTokens })
  assert.ok(isAbortSignal(capturedPrepare.signal))
  assert.equal(capturedPrepare.configure, configure, 'slot configure is handed to prepareCall unchanged')

  assert.equal(capturedStream.provider, 'aux-provider')
  assert.equal(capturedStream.model, 'aux-model')
  assert.equal(capturedStream.maxTokens, DEFAULT_LIMITS.titleMaxTokens)
  assert.equal(capturedStream.purpose, 'prompt-title')
  assert.ok(isAbortSignal(capturedStream.signal))
  assert.equal(typeof capturedStream.system, 'string')
  assert.match(capturedStream.system, /title/i)
  assert.equal(capturedStream.messages.length, 1)
  const message = capturedStream.messages[0]
  assert.equal(message.role, 'user')
  assert.deepEqual(message.source, { kind: 'dsh-prompt-library' })
  assert.equal(message.content.length, 1)
  assert.equal(message.content[0].type, 'text')
  assert.ok(message.content[0].text.startsWith(`${TITLE_MARKER}\n\n`), 'user text starts with the literal marker')
  assert.ok(message.content[0].text.includes(body))
  assert.equal(message.content[0].text.split(body).length, 2, 'body appears once')

  const settled = await env.store.get(id)
  assert.equal(settled.titleState, 'ready')
  assert.equal(settled.titleSource, 'auxiliary')
  assert.equal(settled.title, 'Harbor Lights', 'model markdown/quote wrappers are sanitized away')
  assert.equal(settled.titleError, undefined)
  assert.equal(settled.titledAt, settled.updatedAt)
  assert.ok(Number.isSafeInteger(settled.titledAt))
  assert.equal(settled.body, body)
  assert.equal(env.slot.record.resolves.length, 1)
  assert.equal(env.llm.record.prepares.length, 1)
  assert.equal(env.llm.record.streams.length, 1)
})

test('a localized model title is stored as plain text', async t => {
  const env = await setupService(t, { llm: { stream: () => titleStream('**"海港灯火"**') } })
  const saved = await env.store.save({ body: '写一段海港清晨的提示词', source: null })
  env.titles.schedule(saved.prompt.id)
  await env.titles.whenIdle()
  const record = await env.store.get(saved.prompt.id)
  assert.equal(record.titleState, 'ready')
  assert.equal(record.title, '海港灯火')
})

const failureCases = [
  ['tool-calls finish', { stream: () => titleStream('Tool title', { kind: 'tool-calls' }) }, /tool calls/i],
  ['max-tokens finish', { stream: () => titleStream('Long title', { kind: 'max-tokens' }) }, /token limit/i],
  ['error finish', { stream: () => titleStream('', { kind: 'error', failure: { code: 'SERVER', message: 'upstream boom' } }) }, /SERVER/],
  ['aborted finish', { stream: () => titleStream('', { kind: 'aborted', failure: { code: 'ABORTED', message: 'cancelled upstream' } }) }, /cancelled upstream|ABORTED/],
  ['empty output', { stream: () => titleStream('') }, /empty title/i],
  ['whitespace/control-only output', { stream: () => titleStream('\u0007\u0000 \n\t') }, /empty title/i],
  ['tool-call block with stop finish', {
    stream: () => chunksGenerator([
      { type: 'block-start', index: 0, blockType: 'tool-call' },
      { type: 'tool-call-delta', index: 0, id: 'call-1', name: 'lookup', argumentsDelta: '{}' },
      { type: 'finish', reason: { kind: 'stop' } },
    ]),
  }, /tool calls/i],
  ['stream throws before yielding', { stream: () => { throw new Error('transport exploded') } }, /transport exploded/],
  ['stream throws mid-stream', {
    stream: async function* failing() {
      yield { type: 'text-delta', index: 0, text: 'Partial' }
      throw new Error('mid-stream boom')
    },
  }, /mid-stream boom/],
  ['prepareCall throws', { prepare: async () => { throw new Error('no credentials') } }, /no credentials/],
]

for (const [name, llmOptions, pattern] of failureCases) {
  test(`title failure -> deterministic fallback: ${name}`, async t => {
    const env = await setupService(t, { llm: llmOptions })
    const body = 'Some prompt body for a deterministic fallback.'
    const saved = await env.store.save({ body, source: null })
    const id = saved.prompt.id
    env.titles.schedule(id)
    await env.titles.whenIdle()
    const record = await env.store.get(id)
    assert.equal(record.titleState, 'fallback')
    assert.equal(record.titleSource, 'fallback')
    assert.equal(record.title, fallbackTitle(body, DEFAULT_LIMITS.maxTitleChars))
    assert.equal(typeof record.titleError, 'string')
    assert.ok(record.titleError.length > 0 && record.titleError.length <= 200)
    assert.match(record.titleError, pattern)
    assert.equal(record.titledAt, record.updatedAt)
    assert.equal(record.body, body, 'the prompt body is never lost on a title failure')
    assert.equal((await env.store.list()).length, 1, 'the prompt is never removed by a title failure')
  })
}

test('a rejecting slot.resolve and an unavailable LLM service also settle to fallback', async t => {
  const env = await setupService(t, { slot: { resolve: async () => { throw new Error('no route available') } } })
  const saved = await env.store.save({ body: 'Slot rejects', source: null })
  env.titles.schedule(saved.prompt.id)
  await env.titles.whenIdle()
  const record = await env.store.get(saved.prompt.id)
  assert.equal(record.titleState, 'fallback')
  assert.match(record.titleError, /no route available/)

  const env2 = await setupService(t)
  env2.llm.prepareCall = undefined
  const saved2 = await env2.store.save({ body: 'No LLM service', source: null })
  env2.titles.schedule(saved2.prompt.id)
  await env2.titles.whenIdle()
  const record2 = await env2.store.get(saved2.prompt.id)
  assert.equal(record2.titleState, 'fallback')
  assert.match(record2.titleError, /LLM service is unavailable/)
})

test('a very long failure message is bounded to 200 characters in titleError', async t => {
  const env = await setupService(t, { llm: { stream: () => { throw new Error('E'.repeat(500)) } } })
  const saved = await env.store.save({ body: 'Bound the diagnostic', source: null })
  env.titles.schedule(saved.prompt.id)
  await env.titles.whenIdle()
  const record = await env.store.get(saved.prompt.id)
  assert.equal(record.titleState, 'fallback')
  assert.equal(Array.from(record.titleError).length, 200)
  assert.match(record.titleError, /^E+$/)
})

test('a title job that exceeds titleTimeoutMs settles to fallback with a timeout diagnostic and aborted signal', async t => {
  const never = deferred()
  let capturedSignal
  const env = await setupService(t, {
    limits: { titleTimeoutMs: 40 },
    llm: {
      stream: ({ options }) => {
        capturedSignal = options.signal
        return gatedTextStream('Late title', never)
      },
    },
  })
  t.after(() => never.resolve())
  const body = 'Timeout prompt body'
  const saved = await env.store.save({ body, source: null })
  env.titles.schedule(saved.prompt.id)
  await env.titles.whenIdle()
  const record = await env.store.get(saved.prompt.id)
  assert.equal(record.titleState, 'fallback')
  assert.equal(record.titleSource, 'fallback')
  assert.equal(record.title, fallbackTitle(body, 60))
  assert.equal(record.titleError, 'timeout after 40ms')
  assert.equal(capturedSignal.aborted, true, 'the job signal is aborted on timeout')
  never.resolve()
})

test('deleting a prompt during generation never resurrects it', async t => {
  const gate = deferred()
  const started = deferred()
  const env = await setupService(t, {
    llm: {
      stream: () => {
        started.resolve()
        return gatedTextStream('Partial title', gate)
      },
    },
  })
  const saved = await env.store.save({ body: 'Delete while titling', source: null })
  const id = saved.prompt.id
  env.titles.schedule(id)
  await started.promise
  await env.store.delete(id)
  env.titles.drop(id)
  gate.resolve()
  await env.titles.whenIdle()
  await flushMicrotasks()
  assert.equal(await env.store.get(id), undefined)
  assert.deepEqual(await env.store.list(), [])
  const envelope = JSON.parse(await readFile(env.filePath, 'utf8'))
  assert.deepEqual(envelope.prompts, [], 'late title work writes nothing to disk')
})

test('editing a prompt supersedes the stale job so only the new body/title wins', async t => {
  const gateFirst = deferred()
  const startedFirst = deferred()
  let call = 0
  const env = await setupService(t, {
    llm: {
      stream: ({ options }) => {
        call += 1
        if (call === 1) {
          startedFirst.resolve()
          return gatedTextStream('Stale Title', gateFirst)
        }
        assert.ok(userTextOf(options).includes('Second body'), 'the second job titles the edited body')
        return titleStream('Fresh Title')
      },
    },
  })
  const saved = await env.store.save({ body: 'First body', source: null })
  const id = saved.prompt.id
  env.titles.schedule(id)
  await startedFirst.promise

  const edited = await env.store.updateBody(id, 'Second body')
  assert.equal(edited.prompt.titleState, 'pending')
  env.titles.schedule(id) // supersedes the active job
  gateFirst.resolve()
  await env.titles.whenIdle()
  await new Promise(resolve => setTimeout(resolve, 15))
  const record = await env.store.get(id)
  assert.equal(record.body, 'Second body')
  assert.equal(record.titleState, 'ready')
  assert.equal(record.title, 'Fresh Title')
  assert.equal(record.titleSource, 'auxiliary')
  assert.equal(env.slot.record.resolves.length, 2)
  assert.equal(call, 2)
})

test('regenerate runs a fresh auxiliary job and replaces the title', async t => {
  const llmOptions = { title: 'First Title' }
  const env = await setupService(t, { llm: llmOptions })
  const saved = await env.store.save({ body: 'Regenerate this prompt', source: null })
  const id = saved.prompt.id
  env.titles.schedule(id)
  await env.titles.whenIdle()
  assert.equal((await env.store.get(id)).title, 'First Title')

  llmOptions.title = 'Second Title'
  const pending = await env.store.setTitlePending(id)
  assert.equal(pending.titleState, 'pending')
  assert.equal(pending.title, 'First Title')
  env.titles.schedule(id)
  await env.titles.whenIdle()
  const record = await env.store.get(id)
  assert.equal(record.titleState, 'ready')
  assert.equal(record.title, 'Second Title')
  assert.equal(env.slot.record.resolves.length, 2)
  assert.equal(env.llm.record.prepares.length, 2)
})

test('start() resumes pending records after a restart and leaves ready/fallback records alone', async t => {
  const pending = makePendingRecord({ id: 'p_00000000-0000-4000-8000-0000000000a1', body: 'Pending body from before restart', source: null })
  const ready = makeRecord({
    id: 'p_00000000-0000-4000-8000-0000000000a2',
    body: 'Ready body from before restart',
    title: 'Kept ready title',
    createdAt: FIXED_NOW - 2000,
    updatedAt: FIXED_NOW - 2000,
    titledAt: FIXED_NOW - 1000,
    source: null,
  })
  const fallback = makeFallbackRecord({
    id: 'p_00000000-0000-4000-8000-0000000000a3',
    body: 'Fallback body from before restart',
    title: 'Kept fallback title',
    createdAt: FIXED_NOW - 3000,
    updatedAt: FIXED_NOW - 3000,
    titledAt: FIXED_NOW - 1500,
    source: null,
  })
  const fileContent = JSON.stringify({ version: 1, updatedAt: FIXED_NOW, prompts: [pending, ready, fallback] })
  const env = await setupService(t, { fileContent, llm: { stream: () => titleStream('Resumed Title') } })

  await env.titles.start()
  await env.titles.start() // idempotent
  await env.titles.whenIdle()

  assert.equal(env.llm.record.prepares.length, 1, 'only the pending record is re-enqueued')
  assert.equal(env.slot.record.resolves.length, 1)
  const resumed = await env.store.get(pending.id)
  assert.equal(resumed.titleState, 'ready')
  assert.equal(resumed.title, 'Resumed Title')
  assert.equal(resumed.titleSource, 'auxiliary')
  const untouchedReady = await env.store.get(ready.id)
  assert.equal(untouchedReady.title, 'Kept ready title')
  assert.equal(untouchedReady.titledAt, ready.titledAt)
  const untouchedFallback = await env.store.get(fallback.id)
  assert.equal(untouchedFallback.title, 'Kept fallback title')
  assert.equal(untouchedFallback.titleState, 'fallback')
  assert.equal(untouchedFallback.titleError, fallback.titleError)
  assert.equal(untouchedFallback.titledAt, fallback.titledAt)
})

test('start() on a corrupt store resolves without jobs and without touching the file', async t => {
  const corrupt = '{ broken json'
  const env = await setupService(t, { fileContent: corrupt })
  await env.titles.start()
  await env.titles.whenIdle()
  assert.equal(env.llm.record.prepares.length, 0)
  assert.equal(env.slot.record.resolves.length, 0)
  await assert.rejects(() => env.store.get('p_00000000-0000-4000-8000-0000000000a1'), { code: 'STORE_CORRUPT' })
  assert.equal(await readFile(env.filePath, 'utf8'), corrupt)
})

test('titles run FIFO with at most titleConcurrency active jobs', async t => {
  const bodies = ['Prompt one', 'Prompt two', 'Prompt three', 'Prompt four']
  const gates = new Map(bodies.map(body => [body, deferred()]))
  const started = []
  let active = 0
  let maxActive = 0
  const env = await setupService(t, {
    limits: { titleConcurrency: 2 },
    llm: {
      stream: ({ options }) => {
        const body = bodies.find(candidate => userTextOf(options).includes(candidate))
        started.push(body)
        return (async function* gated() {
          active += 1
          maxActive = Math.max(maxActive, active)
          try {
            yield { type: 'text-delta', index: 0, text: `Title for ${body}` }
            await gates.get(body).promise
            yield { type: 'finish', reason: { kind: 'stop' } }
          } finally {
            active -= 1
          }
        })()
      },
    },
  })
  const saved = []
  for (const body of bodies) saved.push(await env.store.save({ body, source: null }))
  for (const entry of saved) env.titles.schedule(entry.prompt.id)

  await waitFor(() => started.length === 2, { label: 'two active jobs' })
  await new Promise(resolve => setTimeout(resolve, 25))
  assert.deepEqual(started, ['Prompt one', 'Prompt two'], 'only concurrency=2 jobs start; the rest wait')
  assert.equal(maxActive, 2)

  gates.get('Prompt one').resolve()
  await waitFor(() => started.length === 3, { label: 'third job starts after the first finishes' })
  assert.equal(started[2], 'Prompt three', 'FIFO order')

  gates.get('Prompt two').resolve()
  await waitFor(() => started.length === 4, { label: 'fourth job starts after the second finishes' })
  assert.equal(started[3], 'Prompt four')

  gates.get('Prompt three').resolve()
  gates.get('Prompt four').resolve()
  await env.titles.whenIdle()
  assert.equal(maxActive, 2)
  assert.deepEqual(started, bodies)
  for (const body of bodies) {
    const record = (await env.store.list()).find(item => item.body === body)
    assert.equal(record.titleState, 'ready')
    assert.equal(record.title, `Title for ${body}`)
  }
})

test('ensureScheduled adds no duplicate job; supersede leaves the record pending until re-ensured', async t => {
  const gate = deferred()
  const started = deferred()
  let call = 0
  const env = await setupService(t, {
    llm: {
      stream: () => {
        call += 1
        if (call === 1) {
          started.resolve()
          return gatedTextStream('First attempt', gate)
        }
        return titleStream('Retry Title')
      },
    },
  })
  const saved = await env.store.save({ body: 'Ensure and supersede', source: null })
  const id = saved.prompt.id
  env.titles.schedule(id)
  await started.promise
  env.titles.ensureScheduled(id)
  env.titles.ensureScheduled(id)
  assert.equal(env.slot.record.resolves.length, 1, 'ensureScheduled while a job exists is a no-op')

  env.titles.supersede(id)
  assert.equal((await env.store.get(id)).titleState, 'pending')
  gate.resolve()
  await env.titles.whenIdle()
  const afterSupersede = await env.store.get(id)
  assert.equal(afterSupersede.titleState, 'pending', 'an aborted job writes neither ready nor fallback')
  assert.equal('titledAt' in afterSupersede, false)

  env.titles.ensureScheduled(id)
  await env.titles.whenIdle()
  const ready = await env.store.get(id)
  assert.equal(ready.titleState, 'ready')
  assert.equal(ready.title, 'Retry Title')
  assert.equal(env.slot.record.resolves.length, 2)
})

test('shutdown leaves pending records pending on disk and ignores later schedules', async t => {
  const gate = deferred()
  const started = deferred()
  const env = await setupService(t, {
    llm: {
      stream: () => {
        started.resolve()
        return gatedTextStream('Never settled', gate)
      },
    },
  })
  const saved = await env.store.save({ body: 'Shutdown pending prompt', source: null })
  const id = saved.prompt.id
  env.titles.schedule(id)
  await started.promise
  env.titles.dispose()
  env.titles.dispose() // idempotent
  gate.resolve()
  await env.titles.whenIdle()
  await new Promise(resolve => setTimeout(resolve, 20))
  const record = await env.store.get(id)
  assert.equal(record.titleState, 'pending')
  assert.equal('titleSource' in record, false)
  assert.equal('titledAt' in record, false)
  const disk = JSON.parse(await readFile(env.filePath, 'utf8'))
  assert.equal(disk.prompts[0].titleState, 'pending')
  env.titles.schedule(id)
  env.titles.ensureScheduled(id)
  await flushMicrotasks()
  assert.equal(env.slot.record.resolves.length, 1, 'no jobs are scheduled after dispose')
})

test('limits bound the title request input, system prompt and stored title length', async t => {
  let captured
  const env = await setupService(t, {
    limits: { maxTitleChars: 42, titleMaxInputChars: 20 },
    llm: {
      stream: ({ options }) => {
        captured = options
        return titleStream('x'.repeat(100))
      },
    },
  })
  const body = 'abcdefghij'.repeat(10)
  const saved = await env.store.save({ body, source: null })
  env.titles.schedule(saved.prompt.id)
  await env.titles.whenIdle()
  assert.match(captured.system, /at most 42 characters/i)
  const userText = userTextOf(captured)
  assert.ok(userText.startsWith(`${TITLE_MARKER}\n\n`))
  assert.ok(userText.endsWith('abcdefghij'.repeat(2)), 'body is truncated to titleMaxInputChars code points')
  assert.ok(!userText.includes('abcdefghij'.repeat(3)))
  const record = await env.store.get(saved.prompt.id)
  assert.equal(record.titleState, 'ready')
  assert.equal(Array.from(record.title).length, 42)
  assert.equal(record.title, `${'x'.repeat(41)}…`)
})

test('titleMaxInputChars truncation counts code points (astral emoji are not split)', async t => {
  let captured
  const env = await setupService(t, {
    limits: { titleMaxInputChars: 3 },
    llm: {
      stream: ({ options }) => {
        captured = options
        return titleStream('ok')
      },
    },
  })
  const body = '😀'.repeat(10)
  const saved = await env.store.save({ body, source: null })
  env.titles.schedule(saved.prompt.id)
  await env.titles.whenIdle()
  const userText = userTextOf(captured)
  assert.ok(userText.endsWith('😀'.repeat(3)))
  assert.ok(!userText.endsWith('😀'.repeat(4)))
})

test('the title system prompt names the stored body language and a compatible first title settles after one call', async t => {
  let captured
  const env = await setupService(t, {
    llm: {
      stream: ({ options }) => {
        captured = options
        return titleStream('海港清晨问候')
      },
    },
  })
  const body = '写一段海港清晨的提示词，用来向早班渡轮船员说明天气和出发时间。'
  const saved = await env.store.save({ body, source: null })
  env.titles.schedule(saved.prompt.id)
  await env.titles.whenIdle()

  assert.equal(env.llm.record.streams.length, 1, 'a compatible first title needs no retry')
  assert.equal(env.slot.record.resolves.length, 1)
  assert.match(captured.system, /Write the title in Chinese \(zh\)\./)
  assert.doesNotMatch(captured.system, /prompt's own language/i)
  const record = await env.store.get(saved.prompt.id)
  assert.equal(record.titleState, 'ready')
  assert.equal(record.titleSource, 'auxiliary')
  assert.equal(record.title, '海港清晨问候')
  assert.equal(record.titleError, undefined)
})

test('a confident wrong-language title is retried once with the same target and settles ready on the retry', async t => {
  const attempts = []
  const env = await setupService(t, {
    llm: {
      stream: ({ options }) => {
        attempts.push(options)
        if (attempts.length === 1) return titleStream('Write a calm harbor status update for the ferry crew')
        return titleStream('海港清晨提示词')
      },
    },
  })
  const body = '写一段海港清晨的提示词，用来向早班渡轮船员说明天气和出发时间。'
  const saved = await env.store.save({ body, source: null })
  env.titles.schedule(saved.prompt.id)
  await env.titles.whenIdle()

  assert.equal(attempts.length, 2, 'exactly one retry in the same job')
  assert.equal(env.slot.record.resolves.length, 2, 'the retry re-resolves the same auxiliary route')
  assert.match(attempts[0].system, /Write the title in Chinese \(zh\)\./)
  assert.equal(attempts[1].system, attempts[0].system, 'the retry passes the same explicit target')
  assert.equal(attempts[1].signal, attempts[0].signal, 'both attempts share the job signal/timeout budget')
  assert.match(attempts[1].messages[0].content[0].text, /海港清晨的提示词/)
  const record = await env.store.get(saved.prompt.id)
  assert.equal(record.titleState, 'ready')
  assert.equal(record.titleSource, 'auxiliary')
  assert.equal(record.title, '海港清晨提示词')
  assert.equal(record.titleError, undefined)
})

test('two confident wrong-language titles settle to the deterministic body-derived fallback with a bounded diagnostic', async t => {
  const wrongTitles = [
    'Write a calm harbor status update for the ferry crew',
    'Draft a short guide about the morning ferry schedule',
  ]
  let calls = 0
  const env = await setupService(t, {
    llm: {
      stream: () => {
        const title = wrongTitles[calls] ?? 'Unexpected extra attempt'
        calls += 1
        return titleStream(title)
      },
    },
  })
  const body = '写一段海港清晨的提示词，用来向早班渡轮船员说明天气和出发时间。'
  const saved = await env.store.save({ body, source: null })
  const id = saved.prompt.id
  env.titles.schedule(id)
  await env.titles.whenIdle()

  assert.equal(calls, 2, 'only one retry; no third attempt')
  const record = await env.store.get(id)
  assert.equal(record.titleState, 'fallback')
  assert.equal(record.titleSource, 'fallback')
  assert.equal(record.title, fallbackTitle(body, DEFAULT_LIMITS.maxTitleChars))
  assert.notEqual(record.title, wrongTitles[0])
  assert.notEqual(record.title, wrongTitles[1])
  assert.equal(typeof record.titleError, 'string')
  assert.ok(Array.from(record.titleError).length > 0 && Array.from(record.titleError).length <= 200)
  assert.match(record.titleError, /title language mismatch/i)
  assert.match(record.titleError, /zh \(Chinese\)/)
  assert.match(record.titleError, /en \(English\)/)
  assert.equal(record.titledAt, record.updatedAt)
  assert.equal(record.body, body, 'the stored body is untouched')
  assert.equal((await env.store.list()).length, 1, 'the prompt is never removed')
})

test('non-language title failures still fall back immediately without a retry', async t => {
  let calls = 0
  const env = await setupService(t, {
    llm: {
      stream: () => {
        calls += 1
        if (calls === 1) {
          return titleStream('', { kind: 'error', failure: { code: 'SERVER', message: 'upstream boom' } })
        }
        return titleStream('海港清晨提示词')
      },
    },
  })
  const body = '写一段海港清晨的提示词，用来向早班渡轮船员说明天气和出发时间。'
  const saved = await env.store.save({ body, source: null })
  env.titles.schedule(saved.prompt.id)
  await env.titles.whenIdle()

  assert.equal(calls, 1, 'non-language failure is settled on the first attempt')
  const record = await env.store.get(saved.prompt.id)
  assert.equal(record.titleState, 'fallback')
  assert.equal(record.titleSource, 'fallback')
  assert.equal(record.title, fallbackTitle(body, DEFAULT_LIMITS.maxTitleChars))
  assert.match(record.titleError, /SERVER/)
  assert.doesNotMatch(record.titleError, /language mismatch/i)
})

test('the title retry shares the job timeout budget and a timeout during retry settles to a timeout fallback', async t => {
  const never = deferred()
  let calls = 0
  let capturedSignal
  const env = await setupService(t, {
    limits: { titleTimeoutMs: 80 },
    llm: {
      stream: ({ options }) => {
        calls += 1
        capturedSignal = options.signal
        if (calls === 1) return titleStream('Write a calm harbor status update for the ferry crew')
        return gatedTextStream('海港清晨提示词', never)
      },
    },
  })
  t.after(() => never.resolve())
  const body = '写一段海港清晨的提示词，用来向早班渡轮船员说明天气和出发时间。'
  const saved = await env.store.save({ body, source: null })
  env.titles.schedule(saved.prompt.id)
  await env.titles.whenIdle()

  assert.equal(calls, 2, 'the retry starts inside the same job')
  assert.equal(capturedSignal.aborted, true)
  const record = await env.store.get(saved.prompt.id)
  assert.equal(record.titleState, 'fallback')
  assert.equal(record.titleSource, 'fallback')
  assert.equal(record.title, fallbackTitle(body, 60))
  assert.equal(record.titleError, 'timeout after 80ms')
  never.resolve()
})

test('block, manual, and extracted saves all derive the title target from the stored body', async t => {
  const cases = [
    {
      label: 'block',
      body: 'Write a calm harbor status update for the ferry crew.',
      source: { kind: 'block', sessionId: 'session-block-1', lang: 'prompt' },
      targetPattern: /Write the title in English \(en\)\./,
      title: 'Harbor Ferry Status Update',
    },
    {
      label: 'manual',
      body: '请写一段海港清晨的提示词，用来向早班渡轮船员说明天气和出发时间。',
      source: null,
      targetPattern: /Write the title in Chinese \(zh\)\./,
      title: '海港清晨提示词',
    },
    {
      label: 'extracted',
      body: '海港の朝の様子を落ち着いて伝えるプロンプトを書いてください。',
      source: { kind: 'message', sessionId: 'session-extract-1', messageId: 'message-extract-1' },
      targetPattern: /Write the title in Japanese \(ja\)\./,
      title: '海港の朝の様子',
    },
  ]
  const env = await setupService(t, {
    llm: {
      stream: ({ options }) => {
        const text = options.messages[0].content[0].text
        const entry = cases.find(candidate => text.includes(candidate.body))
        assert.ok(entry, 'the stream receives the stored body verbatim')
        return titleStream(entry.title)
      },
    },
  })
  for (const entry of cases) {
    const saved = await env.store.save({ body: entry.body, source: entry.source })
    env.titles.schedule(saved.prompt.id)
    await env.titles.whenIdle()
    const record = await env.store.get(saved.prompt.id)
    assert.equal(record.titleState, 'ready', `${entry.label}: ${JSON.stringify(record)}`)
    assert.equal(record.titleSource, 'auxiliary', entry.label)
    assert.equal(record.title, entry.title, entry.label)
    assert.equal(record.body, entry.body, `${entry.label}: body preserved`)
    assert.deepEqual(record.source, entry.source, `${entry.label}: source preserved`)
  }
  const systems = env.llm.record.streams.map(stream => stream.options.system)
  assert.equal(systems.length, cases.length, 'one call per compatible title')
  for (let index = 0; index < cases.length; index += 1) {
    assert.match(systems[index], cases[index].targetPattern, `${cases[index].label}: explicit target`)
  }
})
