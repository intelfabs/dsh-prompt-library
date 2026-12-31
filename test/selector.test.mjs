import assert from 'node:assert/strict'
import test from 'node:test'
import './helpers/dsh-resolve.mjs'
import {
  chunksGenerator, createFakeLlm, createFakeSlot, deferred, gatedTextStream, makeCtx, titleStream,
} from './helpers/fakes.mjs'

const {
  DEFAULT_SELECTOR_MAX_INPUT_CHARS,
  DEFAULT_SELECTOR_MAX_TOKENS,
  DEFAULT_SELECTOR_TIMEOUT_MS,
  SELECTION_MARKER,
  SELECTION_PURPOSE,
  buildSelectionSystemPrompt,
  buildSelectionUserText,
  createPromptSelector,
  parseSelection,
} = await import('../lib/selector.js')

const CANDIDATES = [
  { id: 'c1', body: 'Write a poem about the harbor at dawn.' },
  { id: 'c2', body: 'Write a short story about a lighthouse keeper.' },
]

const userTextOf = options => options?.messages?.[0]?.content?.[0]?.text ?? ''
const isAbortSignal = value => value instanceof AbortSignal

function makeSelector({ llmOptions = {}, slot, limits, ctx, includeSlot = true } = {}) {
  const llm = createFakeLlm(llmOptions)
  const context = ctx ?? makeCtx({ llm })
  const deps = { ctx: context, limits }
  if (includeSlot) deps.slot = slot ?? createFakeSlot()
  return { selector: createPromptSelector(deps), llm, slot: deps.slot }
}

test('selector constants and system prompt require a single id or whole and forbid prose', () => {
  assert.equal(SELECTION_MARKER, 'PROMPT_SELECTION_CANDIDATES')
  assert.equal(SELECTION_PURPOSE, 'prompt-extract')
  assert.equal(DEFAULT_SELECTOR_TIMEOUT_MS, 4000)
  assert.equal(DEFAULT_SELECTOR_MAX_TOKENS, 64)
  assert.equal(DEFAULT_SELECTOR_MAX_INPUT_CHARS, 6000)

  const system = buildSelectionSystemPrompt()
  assert.match(system, /candidate id/i)
  assert.match(system, /\bwhole\b/)
  assert.match(system, /only one token/i)
  assert.match(system, /do not write/i)
  assert.match(system, /rewrite/i)
  assert.match(system, /explain/i)
})

test('buildSelectionUserText starts with the marker, lists only ids and bodies, and bounds total input', () => {
  const full = buildSelectionUserText([
    { id: 'c1', body: 'First body', kind: 'SECRET_KIND', label: 'SECRET_LABEL' },
    { id: 'c2', body: 'Second body' },
  ])
  assert.ok(full.startsWith(`${SELECTION_MARKER}\n\n`))
  assert.ok(full.includes('[c1]\nFirst body'))
  assert.ok(full.includes('[c2]\nSecond body'))
  assert.ok(!full.includes('SECRET_KIND'))
  assert.ok(!full.includes('SECRET_LABEL'))

  const bounded = buildSelectionUserText([
    { id: 'c1', body: 'A'.repeat(200) },
    { id: 'c2', body: 'B'.repeat(200) },
  ], 80)
  assert.ok(bounded.startsWith(SELECTION_MARKER))
  assert.ok(Array.from(bounded).length <= 80, 'total selector input is bounded by maxInputChars')
  assert.ok(bounded.includes('[c1]'))
  assert.ok(bounded.includes('[c2]'))
  assert.ok(!bounded.includes('A'.repeat(200)))

  const emoji = buildSelectionUserText([{ id: 'c1', body: '😀'.repeat(100) }], 60)
  assert.ok(Array.from(emoji).length <= 60)
  assert.ok(!/[\uD800-\uDFFF]/.test(emoji.replace(/😀/gu, '')), 'no lone surrogate from code-point truncation')
})

test('parseSelection accepts only exact trimmed whole or candidate ids', () => {
  assert.deepEqual(parseSelection('c1', CANDIDATES), { kind: 'candidate', id: 'c1' })
  assert.deepEqual(parseSelection('  c2 \n', CANDIDATES), { kind: 'candidate', id: 'c2' })
  assert.deepEqual(parseSelection('whole', CANDIDATES), { kind: 'whole' })
  assert.deepEqual(parseSelection('\n whole\t', CANDIDATES), { kind: 'whole' })
  assert.deepEqual(parseSelection('option-a', [{ id: 'option-a', body: 'x' }]), { kind: 'candidate', id: 'option-a' })
})

test('parseSelection rejects invalid ids, extra text, prose, labels, Markdown, quotes, and non-strings', () => {
  const rejected = [
    '', '   ', '\n\t', 42, null, undefined, {},
    'c3', 'C1', 'Whole', 'WHOLE',
    '**c1**', '`c1`', '"c1"', "'c1'", '“c1”',
    'Candidate: c1', 'Candidate c1', 'id: c1', 'c1.', '[c1]', '{c1}', '<c1>',
    'c1 extra', 'whole\nc1', 'c1\nc2', 'c1\nWrite another prompt.',
    'Write another prompt.', 'c1 c2', 'c1, c2',
  ]
  for (const raw of rejected) {
    const parsed = parseSelection(raw, CANDIDATES)
    assert.equal(parsed.kind, 'invalid', `expected invalid for ${JSON.stringify(raw)}`)
    assert.equal(typeof parsed.reason, 'string')
    assert.ok(parsed.reason.length > 0)
  }
})

test('selector mirrors the auxiliary title pipeline and returns an exact candidate id', async () => {
  const configure = controls => ({ ...controls, configured: true })
  const order = []
  let resolveArgs
  let prepareArgs
  const slot = {
    async resolve(primary, signal) {
      order.push('resolve')
      resolveArgs = { primary, signal }
      return {
        route: { provider: 'aux-provider', model: 'aux-model' },
        configure,
      }
    },
  }
  const llm = createFakeLlm({
    prepare: async (args) => {
      order.push('prepare')
      prepareArgs = args
      return undefined
    },
    stream: ({ options }) => {
      order.push('stream')
      assert.ok(options)
      return titleStream('c1')
    },
  })
  const selector = createPromptSelector({
    ctx: makeCtx({ llm }),
    slot,
    limits: { selectorMaxTokens: 12, selectorMaxInputChars: 200 },
  })

  const result = await selector.select(CANDIDATES)
  assert.deepEqual(result, { kind: 'candidate', id: 'c1' })
  assert.deepEqual(order, ['resolve', 'prepare', 'stream'])
  assert.equal(resolveArgs.primary, undefined)
  assert.ok(isAbortSignal(resolveArgs.signal))
  assert.deepEqual({ ...prepareArgs.params }, {
    provider: 'aux-provider',
    model: 'aux-model',
    maxTokens: 12,
  })
  assert.ok(isAbortSignal(prepareArgs.signal))
  assert.equal(prepareArgs.configure, configure)

  assert.equal(llm.record.prepares.length, 1)
  assert.equal(llm.record.streams.length, 1)
  const streamOptions = llm.record.streams[0].options
  assert.equal(streamOptions.provider, 'aux-provider')
  assert.equal(streamOptions.model, 'aux-model')
  assert.equal(streamOptions.maxTokens, 12)
  assert.equal(streamOptions.purpose, 'prompt-extract')
  assert.ok(isAbortSignal(streamOptions.signal))
  assert.equal(streamOptions.system, buildSelectionSystemPrompt())
  assert.equal(streamOptions.messages.length, 1)
  const message = streamOptions.messages[0]
  assert.equal(message.role, 'user')
  assert.deepEqual(message.source, { kind: 'dsh-prompt-library' })
  assert.equal(message.content.length, 1)
  assert.equal(message.content[0].type, 'text')
  assert.ok(message.content[0].text.startsWith(SELECTION_MARKER))
  assert.ok(message.content[0].text.includes('Write a poem about the harbor at dawn.'))
  assert.ok(message.content[0].text.includes('Write a short story about a lighthouse keeper.'))
  assert.ok(Array.from(message.content[0].text).length <= 200)
})

test('selector defaults maxTokens to 64 and maxInputChars to 6000', async () => {
  const { selector, llm } = makeSelector({
    llmOptions: {
      stream: ({ options }) => {
        assert.ok(Array.from(userTextOf(options)).length <= 6000)
        return titleStream('whole')
      },
    },
  })
  const result = await selector.select([
    { id: 'c1', body: 'A'.repeat(7000) },
    { id: 'c2', body: 'B'.repeat(7000) },
  ])
  assert.equal(result.kind, 'whole')
  assert.equal(llm.record.prepares[0].params.maxTokens, 64)
  assert.ok(Array.from(llm.record.streams[0].options.messages[0].content[0].text).length <= 6000)
})

test('selector accepts an exact whole response without returning model prose', async () => {
  const { selector } = makeSelector({ llmOptions: { stream: () => titleStream('  whole\n') } })
  const result = await selector.select(CANDIDATES)
  assert.equal(result.kind, 'whole')
  assert.equal(typeof result.reason, 'string')
  assert.equal(result.id, undefined)
  assert.equal(result.body, undefined)
})

test('invalid selector output always falls back to whole and never returns replacement prose', async () => {
  const outputs = [
    'c3',
    'c1 extra explanation',
    '**c1**',
    '`c1`',
    '"c1"',
    'Candidate: c1',
    'Write a brand new prompt instead.',
    'c1\nWrite another prompt.',
  ]
  for (const output of outputs) {
    const { selector } = makeSelector({ llmOptions: { stream: () => titleStream(output) } })
    const result = await selector.select(CANDIDATES)
    assert.equal(result.kind, 'whole', `output ${JSON.stringify(output)} must fall back`)
    assert.equal(result.id, undefined)
    assert.equal(result.body, undefined)
    assert.match(result.reason, /invalid selector output/i)
  }
})

const serviceFailureCases = [
  ['non-stop tool-calls finish', { stream: () => titleStream('c1', { kind: 'tool-calls' }) }, /tool calls/i],
  ['non-stop max-tokens finish', { stream: () => titleStream('c1', { kind: 'max-tokens' }) }, /token limit/i],
  ['error finish', {
    stream: () => titleStream('c1', { kind: 'error', failure: { code: 'SERVER', message: 'upstream boom' } }),
  }, /SERVER.*upstream boom/i],
  ['aborted finish', {
    stream: () => titleStream('c1', { kind: 'aborted', failure: { code: 'ABORTED', message: 'cancelled upstream' } }),
  }, /ABORTED|cancelled upstream/i],
  ['tool-call block with stop finish', {
    stream: () => chunksGenerator([
      { type: 'block-start', index: 0, blockType: 'tool-call' },
      { type: 'tool-call-delta', index: 0, id: 'call-1', name: 'lookup', argumentsDelta: '{}' },
      { type: 'finish', reason: { kind: 'stop' } },
    ]),
  }, /tool calls/i],
  ['empty stop stream', {
    stream: () => chunksGenerator([{ type: 'finish', reason: { kind: 'stop' } }]),
  }, /empty selector output/i],
  ['whitespace-only output', {
    stream: () => titleStream(' \n\t '),
  }, /empty selector output/i],
  ['prepare failure', {
    prepare: async () => { throw new Error('no credentials') },
  }, /no credentials/i],
  ['stream throws before yielding', {
    stream: () => { throw new Error('transport exploded') },
  }, /transport exploded/i],
  ['stream throws mid-stream', {
    stream: async function* failing() {
      yield { type: 'text-delta', index: 0, text: 'c1' }
      throw new Error('mid-stream boom')
    },
  }, /mid-stream boom/i],
]

for (const [name, llmOptions, pattern] of serviceFailureCases) {
  test(`selector failure -> whole: ${name}`, async () => {
    const { selector } = makeSelector({ llmOptions })
    const result = await selector.select(CANDIDATES)
    assert.equal(result.kind, 'whole')
    assert.equal(result.id, undefined)
    assert.match(result.reason, pattern)
  })
}

test('slot.resolve rejection, missing route, and failed prepareCall resolve to whole', async () => {
  const rejecting = makeSelector({
    slot: { resolve: async () => { throw new Error('no route available') } },
  }).selector
  const rejected = await rejecting.select(CANDIDATES)
  assert.equal(rejected.kind, 'whole')
  assert.match(rejected.reason, /no route available/)

  const noRoute = makeSelector({ slot: { resolve: async () => null } }).selector
  const missingRoute = await noRoute.select(CANDIDATES)
  assert.equal(missingRoute.kind, 'whole')
  assert.match(missingRoute.reason, /route is unavailable/i)

  const noCall = makeSelector({ llmOptions: { prepare: async () => null } }).selector
  const missingCall = await noCall.select(CANDIDATES)
  assert.equal(missingCall.kind, 'whole')
  assert.match(missingCall.reason, /could not be prepared/i)
})

test('missing slot, missing LLM, and malformed candidate input never throw', async () => {
  const noSlot = createPromptSelector({ ctx: makeCtx({ llm: createFakeLlm() }), slot: null })
  const slotResult = await noSlot.select(CANDIDATES)
  assert.equal(slotResult.kind, 'whole')
  assert.match(slotResult.reason, /slot is unavailable/i)

  const withoutSlot = createPromptSelector({ ctx: makeCtx({ llm: createFakeLlm() }) })
  assert.equal((await withoutSlot.select(CANDIDATES)).kind, 'whole')

  const noLlm = createPromptSelector({ ctx: makeCtx({}), slot: createFakeSlot() })
  const llmResult = await noLlm.select(CANDIDATES)
  assert.equal(llmResult.kind, 'whole')
  assert.match(llmResult.reason, /LLM service is unavailable/i)

  const brokenCtx = createPromptSelector({
    ctx: { get() { throw new Error('ctx unavailable') } },
    slot: createFakeSlot(),
  })
  assert.equal((await brokenCtx.select(CANDIDATES)).kind, 'whole')

  const { selector } = makeSelector()
  for (const bad of [null, undefined, {}, 'not an array', [], [{ id: 4, body: 'x' }]]) {
    const result = await selector.select(bad)
    assert.equal(result.kind, 'whole')
    assert.match(result.reason, /no selector candidates/i)
  }
})

test('a hanging stream times out into whole, aborts its signal, and does not leak the timer', async t => {
  const gate = deferred()
  let capturedSignal
  const { selector } = makeSelector({
    limits: { selectorTimeoutMs: 35 },
    llmOptions: {
      stream: ({ options }) => {
        capturedSignal = options.signal
        return gatedTextStream('c1', gate)
      },
    },
  })
  t.after(() => gate.resolve())
  const result = await selector.select(CANDIDATES)
  assert.deepEqual(result, { kind: 'whole', reason: 'timeout after 35ms' })
  assert.equal(capturedSignal.aborted, true, 'the timeout aborts the composed call signal')
  gate.resolve()
})

test('a hanging slot.resolve also times out into whole', async t => {
  const gate = deferred()
  let capturedSignal
  const slot = {
    async resolve(_primary, signal) {
      capturedSignal = signal
      await gate.promise
      return { route: { provider: 'p', model: 'm' }, configure: c => c }
    },
  }
  t.after(() => gate.resolve())
  const { selector } = makeSelector({ slot, limits: { selectorTimeoutMs: 30 } })
  const result = await selector.select(CANDIDATES)
  assert.deepEqual(result, { kind: 'whole', reason: 'timeout after 30ms' })
  assert.equal(capturedSignal.aborted, true)
  gate.resolve()
})

test('a caller abort resolves to whole and aborts the in-flight request', async t => {
  const gate = deferred()
  const started = deferred()
  let capturedSignal
  const { selector } = makeSelector({
    llmOptions: {
      stream: ({ options }) => {
        capturedSignal = options.signal
        started.resolve()
        return gatedTextStream('c1', gate)
      },
    },
  })
  t.after(() => gate.resolve())
  const controller = new AbortController()
  const pending = selector.select(CANDIDATES, controller.signal)
  await started.promise
  controller.abort(new Error('caller cancelled'))
  const result = await pending
  assert.equal(result.kind, 'whole')
  assert.match(result.reason, /caller cancelled/)
  assert.equal(capturedSignal.aborted, true)
  gate.resolve()
})

test('an already-aborted caller signal resolves to whole without calling the model', async () => {
  const controller = new AbortController()
  controller.abort(new Error('already stopped'))
  const { selector, llm, slot } = makeSelector()
  const result = await selector.select(CANDIDATES, controller.signal)
  assert.equal(result.kind, 'whole')
  assert.match(result.reason, /already stopped/)
  assert.equal(slot.record.resolves.length, 0)
  assert.equal(llm.record.prepares.length, 0)
  assert.equal(llm.record.streams.length, 0)
})
