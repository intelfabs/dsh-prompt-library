import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import test from 'node:test'
import {
  assistantEvent, createFakeLlm, createFakeSlot, createSessionEnv, deferred, gatedTextStream, makeCtx, textBlock, titleStream,
} from './helpers/fakes.mjs'
import {
  cleanup, findPathLeaks, httpJson, makePendingRecord, makeRecord, makeTempDir, readStoreFile, sha256, startRouteServer, waitFor,
} from './helpers/fixtures.mjs'
import { loadHostModules, requireExport } from './helpers/surface.mjs'

const modules = await loadHostModules()
const createPromptStore = requireExport(modules, 'createPromptStore')
const createMessageResolver = requireExport(modules, 'createMessageResolver')
const createTitleService = requireExport(modules, 'createTitleService')
const createRoutes = requireExport(modules, 'createRoutes')
const ROUTE_PREFIX = requireExport(modules, 'ROUTE_PREFIX')
const DEFAULT_LIMITS = requireExport(modules, 'DEFAULT_LIMITS')
const { buildSelectionSystemPrompt, createPromptSelector } = await import('../lib/selector.js')

assert.equal(ROUTE_PREFIX, '/plugins/dsh-prompt-library', 'route prefix is part of the contract')

async function setupRoutes(t, {
  limits: limitOverrides = {},
  llm: llmOptions = {},
  slot: slotOptions = {},
  selectorSlot: selectorSlotOptions = {},
  env: envOptions = {},
  fileContent,
  selector: selectorOverride,
  withSelector = false,
} = {}) {
  const limits = { ...DEFAULT_LIMITS, ...limitOverrides }
  const dir = await makeTempDir('dsh-prompt-library-routes-')
  const stateDir = join(dir, 'dsh-prompt-library')
  if (fileContent !== undefined) {
    await mkdir(stateDir, { recursive: true })
    await writeFile(join(stateDir, 'prompts.v1.json'), fileContent, 'utf8')
  }
  const store = createPromptStore({ stateDir, limits })
  const env = createSessionEnv(envOptions)
  const slot = createFakeSlot(slotOptions)
  const selectorSlot = createFakeSlot(selectorSlotOptions)
  const llm = createFakeLlm(llmOptions)
  const ctx = makeCtx({ sessions: env.sessions, sessionPersistence: env.persistence, llm })
  const resolver = createMessageResolver({ ctx, limits })
  const titles = createTitleService({ ctx, slot, store, limits })
  const selector = selectorOverride !== undefined
    ? selectorOverride
    : (withSelector ? createPromptSelector({ ctx, slot: selectorSlot, limits }) : undefined)
  const routes = createRoutes({ store, titles, resolver, selector, limits })
  const server = await startRouteServer((req, res) => routes.handle(req, res))
  if (typeof titles.start === 'function') {
    Promise.resolve(titles.start()).catch(() => {})
  }
  t.after(async () => {
    try { await titles.dispose?.() } catch { /* cleanup */ }
    await server.close().catch(() => {})
    await cleanup(dir)
  })
  const base = `${server.base}${ROUTE_PREFIX}`
  const filePath = join(stateDir, 'prompts.v1.json')
  return {
    limits, dir, stateDir, filePath, store, env, slot, selectorSlot, selector, llm, ctx, resolver, titles, routes, server, base,
  }
}

const assertErrorShape = (res, code, { status, exactError } = {}) => {
  if (status !== undefined) assert.equal(res.status, status, `status for ${code}: ${res.text}`)
  assert.ok(res.json, `expected JSON body, got: ${res.text.slice(0, 200)}`)
  assert.equal(res.json.ok, false, 'error payload ok:false')
  if (code !== undefined) assert.equal(res.json.code, code, `error code (${res.text.slice(0, 200)})`)
  assert.equal(typeof res.json.code, 'string')
  assert.equal(typeof res.json.error, 'string')
  assert.ok(res.json.error.length > 0 && res.json.error.length <= 300, 'error text bounded to 300 characters')
  if (exactError !== undefined) assert.equal(res.json.error, exactError)
  assert.deepEqual(findPathLeaks(res.json), [], 'no filesystem paths in error responses')
}

const postJson = (env, path, body, headers = {}) => httpJson(env.base + path, { method: 'POST', body, headers })
const patchJson = (env, path, body, headers = {}) => httpJson(env.base + path, { method: 'PATCH', body, headers })
const getJson = (env, path, headers = {}) => httpJson(env.base + path, { headers })
const deleteJson = (env, path) => httpJson(env.base + path, { method: 'DELETE' })

const waitTitleState = async (env, predicate = null, timeoutMs = 2500) => {
  let last = null
  try {
    await waitFor(async () => {
      const res = await getJson(env, '/prompts')
      last = res.json?.prompts ?? []
      return predicate ? predicate(last) : last.length > 0 && last.every(prompt => prompt.titleState !== 'pending')
    }, { timeoutMs, label: 'title settlement' })
  } catch (error) {
    throw new Error(`${error.message}; last prompts: ${JSON.stringify(last)?.slice(0, 600)}`)
  }
  const res = await getJson(env, '/prompts')
  return res.json.prompts
}

const normalizedText = text => text.replace(/\r\n?/g, '\n')

/** Every prompt record returned by GET /prompts and persisted on disk lacks savedAs. */
const assertNoStoredSavedAs = async (env) => {
  const list = await getJson(env, '/prompts')
  assert.equal(list.status, 200)
  for (const prompt of list.json.prompts) {
    assert.equal(Object.hasOwn(prompt, 'savedAs'), false, 'GET /prompts records never include savedAs')
  }
  const disk = JSON.parse(await readFile(env.filePath, 'utf8'))
  for (const prompt of disk.prompts) {
    assert.equal(Object.hasOwn(prompt, 'savedAs'), false, 'stored records never include savedAs')
  }
}

/** Fake LLM stream that dispatches selector and title calls by their purpose. */
const purposeStreams = ({ select = 'whole', title = 'Auxiliary Title' } = {}) => ({
  stream: ({ options }) => titleStream(options.purpose === 'prompt-extract' ? select : title),
})

/** Reply with a prompt cue and two non-prompt fenced candidates -> extraction decision 'select'. */
const ambiguousReply = (first = 'First candidate body', second = 'Second candidate body') => [
  'Pick one of these prompts:',
  '',
  '```',
  first,
  '```',
  '',
  '```',
  second,
  '```',
].join('\n')

test('ROUTE_PREFIX and GET /health expose the contract identity, limits and task metadata without host paths', async t => {
  assert.equal(ROUTE_PREFIX, '/plugins/dsh-prompt-library')
  const env = await setupRoutes(t)
  const res = await getJson(env, '/health')
  assert.equal(res.status, 200)
  assert.equal(res.headers.get('content-type'), 'application/json; charset=utf-8')
  assert.equal(res.headers.get('cache-control'), 'no-store')
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff')
  assert.equal(res.headers.get('referrer-policy'), 'no-referrer')
  assert.equal(res.headers.get('cross-origin-resource-policy'), 'same-origin')
  assert.deepEqual(res.json, {
    ok: true,
    version: '0.3.0',
    storage: 'ok',
    limits: { maxPrompts: 500, maxBodyChars: 50000, maxTitleChars: 60 },
    titleTask: {
      id: 'prompt-title',
      settingsNs: 'auxiliary-model-prompt-title',
      defaultModel: 'auxiliary',
      defaultEffort: 'lowest',
    },
    selectionTask: {
      id: 'prompt-extract',
      settingsNs: 'auxiliary-model-prompt-extract',
      defaultModel: 'auxiliary',
      defaultEffort: 'lowest',
    },
  })
  assert.deepEqual(findPathLeaks(res.json), [])
  assert.equal(existsSync(env.filePath), false, 'health does not create the state file')
  assert.equal(existsSync(env.stateDir), false, 'health does not create the state directory')
})

test('GET /prompts on a missing file is an empty library and writes nothing', async t => {
  const env = await setupRoutes(t)
  const res = await getJson(env, '/prompts')
  assert.equal(res.status, 200)
  assert.deepEqual(res.json, {
    ok: true,
    version: 1,
    prompts: [],
    count: 0,
    limits: { maxPrompts: 500, maxBodyChars: 50000, maxTitleChars: 60 },
  })
  assert.equal(existsSync(env.filePath), false)
})

test('POST /prompts saves a live finalized reply as a pending record, then settles to an auxiliary title', async t => {
  const events = [
    { type: 'user/message', seq: 1, data: { message: { id: 'user-1', content: [] } } },
    assistantEvent(2, 'msg-other', [textBlock('Not the target.')]),
    assistantEvent(3, 'msg-target-1', [
      { type: 'reasoning', text: 'private reasoning must not be saved' },
      textBlock('First '),
      { type: 'tool-call', id: 'call-1', name: 'x', arguments: '{}' },
      textBlock('Second.'),
    ]),
    assistantEvent(4, 'msg-target-1-other', [textBlock('Different message.')]),
  ]
  const gate = deferred()
  const env = await setupRoutes(t, {
    env: { live: { 'session-live-1': { id: 'session-live-1', seq: events.length } }, logs: { 'session-live-1': events } },
    llm: { stream: () => gatedTextStream('Harbor Lights', gate) },
  })
  const res = await postJson(env, '/prompts', { sessionId: 'session-live-1', messageId: 'msg-target-1' })
  assert.equal(res.status, 201, res.text)
  assert.equal(res.json.ok, true)
  assert.equal(res.json.created, true)
  assert.equal(res.json.deduped, false)
  assert.equal(res.json.savedAs, 'full-reply', 'plain prose reply is stored whole')
  const prompt = res.json.prompt
  assert.equal(Object.hasOwn(prompt, 'savedAs'), false, 'savedAs is a response-only field')
  assert.match(prompt.id, /^p_[0-9a-f-]{36}$/)
  assert.equal(prompt.body, 'First Second.')
  assert.equal(prompt.bodyHash, sha256('First Second.'))
  assert.equal(prompt.titleState, 'pending')
  assert.ok(typeof prompt.title === 'string' && prompt.title.trim().length > 0 && Array.from(prompt.title).length <= 60)
  assert.equal(prompt.titleSource, undefined)
  assert.equal(prompt.titledAt, undefined)
  assert.equal(prompt.titleError, undefined)
  assert.ok(Number.isSafeInteger(prompt.createdAt) && prompt.createdAt >= 0)
  assert.ok(Number.isSafeInteger(prompt.updatedAt) && prompt.updatedAt >= prompt.createdAt)
  assert.deepEqual(prompt.source, { kind: 'message', sessionId: 'session-live-1', messageId: 'msg-target-1' })
  assert.deepEqual(findPathLeaks(res.json), [])

  // The live path flushed the session and read through persistence, closing the handle.
  assert.equal(env.env.calls.flush.length, 1)
  assert.equal(env.env.calls.flush[0], env.env.liveMap.get('session-live-1'))
  assert.ok(env.env.calls.open.some(call => call.sessionId === 'session-live-1' && call.mode === 'read'))
  assert.ok(env.env.calls.close.includes('session-live-1'))

  // The durable record exists before any title settles.
  const onDiskPending = JSON.parse(await readFile(env.filePath, 'utf8'))
  assert.equal(onDiskPending.version, 1)
  assert.equal(onDiskPending.prompts.length, 1)
  assert.equal(onDiskPending.prompts[0].id, prompt.id)
  assert.equal(onDiskPending.prompts[0].titleState, 'pending', 'record is durable before the async title job settles')
  assert.equal(Object.hasOwn(onDiskPending.prompts[0], 'savedAs'), false, 'savedAs is never persisted')

  gate.resolve()
  const [settled] = await waitTitleState(env)
  assert.equal(settled.titleState, 'ready')
  assert.equal(settled.titleSource, 'auxiliary')
  assert.equal(settled.title, 'Harbor Lights')
  assert.equal(settled.titleError, undefined)
  assert.ok(Number.isSafeInteger(settled.titledAt) && settled.titledAt >= settled.createdAt)
  assert.equal(settled.createdAt, prompt.createdAt)
  assert.equal(settled.body, prompt.body)
  await assertNoStoredSavedAs(env)

  // The auxiliary call shape: slot.resolve -> prepareCall -> stream with purpose 'prompt-title'.
  assert.equal(env.slot.record.resolves.length, 1)
  assert.equal(env.slot.record.resolves[0].primary, undefined)
  assert.equal(env.llm.record.prepares.length, 1)
  const prepare = env.llm.record.prepares[0]
  assert.equal(prepare.params.provider, 'stub-provider')
  assert.equal(prepare.params.model, 'stub-model')
  assert.equal(prepare.params.maxTokens, DEFAULT_LIMITS.titleMaxTokens)
  const stream = env.llm.record.streams[0]
  assert.equal(stream.options.purpose, 'prompt-title')
  assert.equal(stream.options.model, 'stub-model')
  assert.equal(stream.options.provider, 'stub-provider')
  assert.ok(stream.options.system)
})

test('stored sessions are read through persistence.stat with eventCount when no live session exists', async t => {
  const events = [
    assistantEvent(0, 'other', [textBlock('x')]),
    assistantEvent(1, 'msg-stored-1', [textBlock('Stored reply.'), textBlock(' Tail')]),
  ]
  const env = await setupRoutes(t, {
    env: { logs: { 'session-stored-1': events }, stats: { 'session-stored-1': { eventCount: events.length } } },
  })
  const res = await postJson(env, '/prompts', { sessionId: 'session-stored-1', messageId: 'msg-stored-1' })
  assert.equal(res.status, 201, res.text)
  assert.equal(res.json.savedAs, 'full-reply')
  assert.equal(res.json.prompt.body, 'Stored reply. Tail')
  assert.equal(env.env.calls.flush.length, 0)
  assert.deepEqual(env.env.calls.stat, ['session-stored-1'])
  assert.ok(env.env.calls.open.some(call => call.sessionId === 'session-stored-1' && call.mode === 'read'))
  assert.ok(env.env.calls.close.includes('session-stored-1'))
  await waitTitleState(env)
})

test('saving an existing body dedupes with HTTP 200, performs no write and does not reset the title', async t => {
  const events = [assistantEvent(1, 'msg-dup', [textBlock('Dedupe me please.')])]
  const env = await setupRoutes(t, {
    env: { live: { 'session-dup': { id: 'session-dup', seq: 1 } }, logs: { 'session-dup': events } },
  })
  const first = await postJson(env, '/prompts', { sessionId: 'session-dup', messageId: 'msg-dup' })
  assert.equal(first.status, 201)
  assert.equal(first.json.savedAs, 'full-reply')
  await waitTitleState(env)
  const fileBefore = await readFile(env.filePath, 'utf8')
  const readyBefore = (await getJson(env, '/prompts')).json.prompts[0]
  assert.equal(readyBefore.titleState, 'ready')
  assert.equal(env.slot.record.resolves.length, 1)

  const second = await postJson(env, '/prompts', { sessionId: 'session-dup', messageId: 'msg-dup' })
  assert.equal(second.status, 200, second.text)
  assert.equal(second.json.ok, true)
  assert.equal(second.json.created, false)
  assert.equal(second.json.deduped, true)
  assert.equal(second.json.savedAs, 'full-reply', 'a deduped reply still reports how this request resolved')
  assert.equal(second.json.prompt.id, first.json.prompt.id)
  assert.equal(second.json.prompt.titleState, 'ready')
  assert.equal(second.json.prompt.titledAt, readyBefore.titledAt)
  assert.equal(second.json.prompt.updatedAt, readyBefore.updatedAt)
  assert.equal(await readFile(env.filePath, 'utf8'), fileBefore, 'dedupe performs no disk write')
  assert.equal(env.slot.record.resolves.length, 1, 'dedupe does not schedule another title job')

  // A fence block with an equivalent body (line endings normalized) also dedupes.
  const viaBlock = await postJson(env, '/prompts', { sessionId: 'session-other', block: { lang: 'prompt', code: 'Dedupe me please.\r\n' } })
  // note: trailing \n makes this body different; the identical one dedupes
  assert.equal(viaBlock.status, 201)
  assert.equal(viaBlock.json.savedAs, 'prompt', 'block saves report savedAs prompt')
  const exact = await postJson(env, '/prompts', { sessionId: 'session-other', block: { lang: 'prompt', code: 'Dedupe me please.' } })
  assert.equal(exact.status, 200, exact.text)
  assert.equal(exact.json.deduped, true)
  assert.equal(exact.json.savedAs, 'prompt')
  assert.equal(exact.json.prompt.id, first.json.prompt.id)
  await assertNoStoredSavedAs(env)
})

test('POST /prompts block shape validates lang, code and keys and stores normalized block source', async t => {
  const env = await setupRoutes(t)
  const ok = await postJson(env, '/prompts', { sessionId: 'session-block-1', block: { lang: ' Prompt ', code: 'Line A\r\nLine B' } })
  assert.equal(ok.status, 201, ok.text)
  assert.equal(ok.json.savedAs, 'prompt')
  assert.equal(Object.hasOwn(ok.json.prompt, 'savedAs'), false)
  assert.equal(ok.json.prompt.body, 'Line A\nLine B')
  assert.equal(ok.json.prompt.bodyHash, sha256('Line A\nLine B'))
  assert.deepEqual(ok.json.prompt.source, { kind: 'block', sessionId: 'session-block-1', lang: 'prompt' })
  await waitTitleState(env)
  await assertNoStoredSavedAs(env)

  const badLang = await postJson(env, '/prompts', { sessionId: 's1', block: { lang: 'markdown', code: 'x' } })
  assertErrorShape(badLang, 'invalid-block', { status: 422, exactError: 'Only fenced prompt blocks can be saved directly.' })

  const blank = await postJson(env, '/prompts', { sessionId: 's1', block: { lang: 'prompt', code: '  \n\t ' } })
  assertErrorShape(blank, 'empty-body', { status: 422 })

  for (const body of [
    { sessionId: 's1', block: { lang: 'prompt' } },
    { sessionId: 's1', block: { lang: 'prompt', code: 5 } },
    { sessionId: 's1', block: { lang: 'prompt', code: 'x', extra: true } },
    { sessionId: 's1', block: { code: 'x' } },
    { sessionId: 's1', block: 'prompt' },
    { sessionId: 's1', block: null },
    { block: { lang: 'prompt', code: 'x' } },
    { sessionId: '../bad', block: { lang: 'prompt', code: 'x' } },
  ]) {
    const res = await postJson(env, '/prompts', body)
    assertErrorShape(res, 'invalid-request', { status: 400 })
  }
})

test('deduping a still-pending prompt ensures its title job is queued again without writing or resetting', async t => {
  const gate = deferred()
  const started = deferred()
  let call = 0
  const env = await setupRoutes(t, {
    llm: {
      stream: () => {
        call += 1
        if (call === 1) {
          started.resolve()
          return gatedTextStream('First Title', gate)
        }
        return titleStream('Redispatched Title')
      },
    },
  })
  const created = await postJson(env, '/prompts', { sessionId: 's-dedupe-pending', block: { lang: 'prompt', code: 'Pending dedupe target' } })
  assert.equal(created.status, 201, created.text)
  assert.equal(created.json.savedAs, 'prompt')
  const id = created.json.prompt.id
  await started.promise

  // Simulate a pending record whose job is no longer queued (e.g. a missed schedule).
  env.titles.supersede(id)
  gate.resolve()
  await env.titles.whenIdle()
  const orphaned = await env.store.get(id)
  assert.equal(orphaned.titleState, 'pending')
  assert.equal(env.slot.record.resolves.length, 1)
  const fileBefore = await readFile(env.filePath, 'utf8')

  const deduped = await postJson(env, '/prompts', { sessionId: 's-dedupe-pending', block: { lang: 'prompt', code: 'Pending dedupe target' } })
  assert.equal(deduped.status, 200, deduped.text)
  assert.equal(deduped.json.deduped, true)
  assert.equal(deduped.json.created, false)
  assert.equal(deduped.json.savedAs, 'prompt')
  assert.equal(deduped.json.prompt.id, id)
  assert.equal(deduped.json.prompt.titleState, 'pending')

  const [settled] = await waitTitleState(env)
  assert.equal(settled.id, id)
  assert.equal(settled.titleState, 'ready', `settled=${JSON.stringify(settled)} prepares=${env.llm.record.prepares.length}`)
  assert.equal(settled.title, 'Redispatched Title')
  assert.equal(env.slot.record.resolves.length, 2, 'the pending prompt title job was re-ensured')
  assert.notEqual(await readFile(env.filePath, 'utf8'), fileBefore, 'the title settlement wrote the record')
})

test('single-fenced replies and explicit prompt fences amid prose extract prompt bodies with savedAs prompt', async t => {
  const events = [
    assistantEvent(1, 'msg-fence', [textBlock('```prompt\nHello prompt\n```')]),
    assistantEvent(2, 'msg-multi', [textBlock('Intro\n```prompt\nOne\n```\nOutro')]),
    assistantEvent(3, 'msg-tilde', [textBlock('\r\n~~~prompt\r\nTilde body\r\n~~~\r\n')]),
    assistantEvent(4, 'msg-prose-fences', [textBlock(
      'Here is the finished prompt:\n\n```prompt\nFenced prompt body\n```\n\n```js\nconsole.log(1)\n```\n\nThanks!',
    )]),
  ]
  const env = await setupRoutes(t, {
    env: { live: { 'session-fence': { id: 'session-fence', seq: events.length } }, logs: { 'session-fence': events } },
  })
  for (const [messageId, expected] of [
    ['msg-fence', 'Hello prompt'],
    ['msg-multi', 'One'],
    ['msg-tilde', 'Tilde body'],
    ['msg-prose-fences', 'Fenced prompt body'],
  ]) {
    const res = await postJson(env, '/prompts', { sessionId: 'session-fence', messageId })
    assert.equal(res.status, 201, res.text)
    assert.equal(res.json.prompt.body, expected, messageId)
    assert.equal(res.json.savedAs, 'prompt', messageId)
    assert.equal(Object.hasOwn(res.json.prompt, 'savedAs'), false, messageId)
  }
  await waitTitleState(env)
  await assertNoStoredSavedAs(env)
})

test('prompt-labelled sections in a message reply extract the prompt body deterministically', async t => {
  const events = [
    assistantEvent(1, 'msg-labeled-heading', [textBlock(
      'Here you go.\n\n## Prompt\nWrite a haiku about rain.\n\n## Notes\nThis stays out.',
    )]),
    assistantEvent(2, 'msg-labeled-bold', [textBlock(
      'Sure — try this:\n\n**Prompt:**\nDraft a release note for version two.',
    )]),
  ]
  const env = await setupRoutes(t, {
    env: { live: { 'session-label': { id: 'session-label', seq: events.length } }, logs: { 'session-label': events } },
  })
  for (const [messageId, expected] of [
    ['msg-labeled-heading', 'Write a haiku about rain.'],
    ['msg-labeled-bold', 'Draft a release note for version two.'],
  ]) {
    const res = await postJson(env, '/prompts', { sessionId: 'session-label', messageId })
    assert.equal(res.status, 201, res.text)
    assert.equal(res.json.prompt.body, expected, messageId)
    assert.equal(res.json.savedAs, 'prompt', messageId)
    assert.equal(Object.hasOwn(res.json.prompt, 'savedAs'), false, messageId)
  }
  await waitTitleState(env)
  await assertNoStoredSavedAs(env)
})

test('saving a bold Prompt reply with a fenced prompt and usage heading stores only the prompt without calling the selector', async t => {
  const prompt = 'You are an experienced project manager and editor. Turn the raw meeting notes below into a concise, accurate project update.'
  const reply = [
    '**Prompt**',
    '',
    '```text',
    prompt,
    '```',
    '',
    '**How to use it**',
    '',
    'Fill in the project name, period, audience, and word limit, then paste your notes inside the tags.',
  ].join('\r\n')
  const sessionId = 'session-bold-fence'
  const events = [assistantEvent(1, 'msg-bold-fence', [textBlock(reply)])]
  const env = await setupRoutes(t, {
    withSelector: true,
    llm: purposeStreams({ select: 'whole', title: 'Project Update Prompt' }),
    env: {
      live: { [sessionId]: { id: sessionId, seq: events.length } },
      logs: { [sessionId]: events },
    },
  })
  const res = await postJson(env, '/prompts', { sessionId, messageId: 'msg-bold-fence' })
  assert.equal(res.status, 201, res.text)
  assert.equal(res.json.created, true)
  assert.equal(res.json.savedAs, 'prompt')
  assert.equal(res.json.prompt.body, prompt)
  assert.equal(res.json.prompt.bodyHash, sha256(prompt))
  assert.ok(!res.json.prompt.body.includes('```'))
  assert.ok(!res.json.prompt.body.includes('How to use it'))
  assert.equal(env.selectorSlot.record.resolves.length, 0, 'deterministic section never invokes the prompt-extract selector')
  assert.equal(env.llm.record.streams.filter(stream => stream.options.purpose === 'prompt-extract').length, 0)

  const onDisk = JSON.parse(await readFile(env.filePath, 'utf8'))
  assert.equal(onDisk.prompts.length, 1)
  assert.equal(onDisk.prompts[0].body, prompt)

  const [settled] = await waitTitleState(env)
  assert.equal(settled.titleState, 'ready')
  assert.equal(settled.title, 'Project Update Prompt')
  assert.equal(settled.body, prompt)
  assert.equal(env.slot.record.resolves.length, 1, 'only the title job uses an auxiliary slot')
  assert.equal(env.selectorSlot.record.resolves.length, 0)
  assert.equal(env.llm.record.streams.filter(stream => stream.options.purpose === 'prompt-extract').length, 0)
  await assertNoStoredSavedAs(env)
})

test('ambiguous prompts call the selector and save the local candidate body for a matched id with savedAs prompt', async t => {
  const reply = ambiguousReply('First candidate body', 'Second candidate body')
  const env = await setupRoutes(t, {
    withSelector: true,
    llm: purposeStreams({ select: 'c2', title: 'Selected Candidate Title' }),
    env: {
      live: { 'session-select': { id: 'session-select', seq: 1 } },
      logs: { 'session-select': [assistantEvent(1, 'msg-select', [textBlock(reply)])] },
    },
  })
  const res = await postJson(env, '/prompts', { sessionId: 'session-select', messageId: 'msg-select' })
  assert.equal(res.status, 201, res.text)
  assert.equal(res.json.created, true)
  assert.equal(res.json.savedAs, 'prompt')
  assert.equal(res.json.prompt.body, 'Second candidate body')
  assert.equal(res.json.prompt.bodyHash, sha256('Second candidate body'))
  assert.equal(Object.hasOwn(res.json.prompt, 'savedAs'), false)
  assert.deepEqual(res.json.prompt.source, { kind: 'message', sessionId: 'session-select', messageId: 'msg-select' })

  // Selector call shape: its own slot, prompt-extract purpose, marker user text and limit.
  assert.equal(env.selectorSlot.record.resolves.length, 1)
  assert.equal(env.selectorSlot.record.resolves[0].primary, undefined)
  assert.equal(env.slot.record.resolves.length, 1, 'the title job uses the title slot only')
  assert.equal(env.llm.record.prepares[0].params.maxTokens, DEFAULT_LIMITS.selectorMaxTokens)
  const selectorStream = env.llm.record.streams.find(stream => stream.options.purpose === 'prompt-extract')
  assert.ok(selectorStream, 'selector stream ran')
  assert.equal(selectorStream.options.system, buildSelectionSystemPrompt())
  const selectorText = selectorStream.options.messages[0].content[0].text
  assert.ok(selectorText.startsWith('PROMPT_SELECTION_CANDIDATES\n\n'))
  assert.ok(selectorText.includes('[c1]\nFirst candidate body'))
  assert.ok(selectorText.includes('[c2]\nSecond candidate body'))

  const [settled] = await waitTitleState(env)
  assert.equal(settled.id, res.json.prompt.id)
  assert.equal(settled.titleState, 'ready')
  assert.equal(settled.title, 'Selected Candidate Title')
  assert.equal(settled.body, 'Second candidate body')
  await assertNoStoredSavedAs(env)
})

test('a selector whole decision saves the whole normalized reply with savedAs full-reply', async t => {
  const reply = ambiguousReply('First candidate body', 'Second candidate body').replace(/\n/g, '\r\n')
  const expected = normalizedText(reply)
  const env = await setupRoutes(t, {
    withSelector: true,
    llm: purposeStreams({ select: 'whole', title: 'Whole Reply Title' }),
    env: {
      live: { 'session-select-whole': { id: 'session-select-whole', seq: 1 } },
      logs: { 'session-select-whole': [assistantEvent(1, 'msg-select-whole', [textBlock(reply)])] },
    },
  })
  const res = await postJson(env, '/prompts', { sessionId: 'session-select-whole', messageId: 'msg-select-whole' })
  assert.equal(res.status, 201, res.text)
  assert.equal(res.json.savedAs, 'full-reply')
  assert.equal(res.json.prompt.body, expected)
  assert.equal(Object.hasOwn(res.json.prompt, 'savedAs'), false)
  assert.equal(env.selectorSlot.record.resolves.length, 1)
  assert.ok(env.llm.record.streams.some(stream => stream.options.purpose === 'prompt-extract'))
  const [settled] = await waitTitleState(env)
  assert.equal(settled.titleState, 'ready')
  assert.equal(settled.title, 'Whole Reply Title')
  assert.equal(settled.body, expected)
  await assertNoStoredSavedAs(env)
})

test('selector invalid ids, invalid outcomes, throws and missing results fall back to the whole reply', async t => {
  const outcomes = [
    { kind: 'whole', reason: 'model selected whole' },
    { kind: 'candidate', id: 'c99' },
    { kind: 'invalid', reason: 'not accepted' },
    undefined,
    new Error('selector sync throw'),
    { reject: 'selector async throw' },
  ]
  const calls = []
  const selector = {
    select(candidates) {
      calls.push(candidates.map(candidate => candidate.id))
      const outcome = outcomes[calls.length - 1]
      if (outcome instanceof Error) throw outcome
      if (outcome !== null && typeof outcome === 'object' && typeof outcome.reject === 'string') {
        return Promise.reject(new Error(outcome.reject))
      }
      return Promise.resolve(outcome)
    },
  }
  const replies = outcomes.map((_, index) => ambiguousReply(`Candidate ${index} alpha`, `Candidate ${index} beta`))
  const events = replies.map((reply, index) => assistantEvent(index + 1, `msg-fallback-${index}`, [textBlock(reply)]))
  const sessionId = 'session-fallback'
  const env = await setupRoutes(t, {
    selector,
    env: { live: { [sessionId]: { id: sessionId, seq: events.length } }, logs: { [sessionId]: events } },
  })
  for (let index = 0; index < replies.length; index += 1) {
    const res = await postJson(env, '/prompts', { sessionId, messageId: `msg-fallback-${index}` })
    assert.equal(res.status, 201, res.text)
    assert.equal(res.json.savedAs, 'full-reply', `outcome ${index}`)
    assert.equal(res.json.prompt.body, normalizedText(replies[index]), `outcome ${index}`)
    assert.equal(Object.hasOwn(res.json.prompt, 'savedAs'), false)
  }
  assert.deepEqual(calls, outcomes.map(() => ['c1', 'c2']), 'selector receives only local candidates c1/c2')
  assert.equal(env.slot.record.resolves.length, replies.length, 'each saved prompt still gets a title job')
  await waitTitleState(env)
  await assertNoStoredSavedAs(env)
})

test('selector candidate outcomes map the id to the local candidate body and ignore any model-supplied text', async t => {
  const reply = ambiguousReply('Local first body', 'Local second body')
  const selector = {
    async select() {
      return { kind: 'candidate', id: 'c1', body: 'MODEL WRITTEN PROMPT TEXT' }
    },
  }
  const env = await setupRoutes(t, {
    selector,
    env: {
      live: { 'session-select-local': { id: 'session-select-local', seq: 1 } },
      logs: { 'session-select-local': [assistantEvent(1, 'msg-select-local', [textBlock(reply)])] },
    },
  })
  const res = await postJson(env, '/prompts', { sessionId: 'session-select-local', messageId: 'msg-select-local' })
  assert.equal(res.status, 201, res.text)
  assert.equal(res.json.savedAs, 'prompt')
  assert.equal(res.json.prompt.body, 'Local first body')
  assert.ok(!res.json.prompt.body.includes('MODEL WRITTEN'))
  await waitTitleState(env)
  await assertNoStoredSavedAs(env)
})

test('ambiguous prompts without a selector save the whole normalized reply with savedAs full-reply', async t => {
  const reply = ambiguousReply('No selector first', 'No selector second').replace(/\n/g, '\r\n')
  const env = await setupRoutes(t, {
    env: {
      live: { 'session-no-selector': { id: 'session-no-selector', seq: 1 } },
      logs: { 'session-no-selector': [assistantEvent(1, 'msg-no-selector', [textBlock(reply)])] },
    },
  })
  const res = await postJson(env, '/prompts', { sessionId: 'session-no-selector', messageId: 'msg-no-selector' })
  assert.equal(res.status, 201, res.text)
  assert.equal(res.json.savedAs, 'full-reply')
  assert.equal(res.json.prompt.body, normalizedText(reply))
  assert.equal(env.selectorSlot.record.resolves.length, 0)
  assert.equal(env.llm.record.streams.filter(stream => stream.options.purpose === 'prompt-extract').length, 0)
  await waitTitleState(env)
  await assertNoStoredSavedAs(env)
})

test('a selector timeout falls back to the whole reply without failing the save', async t => {
  const gate = deferred()
  const reply = ambiguousReply('Timeout first', 'Timeout second')
  const env = await setupRoutes(t, {
    withSelector: true,
    limits: { selectorTimeoutMs: 30 },
    llm: {
      stream: ({ options }) => options.purpose === 'prompt-extract'
        ? gatedTextStream('', gate)
        : titleStream('Timeout Fallback Title'),
    },
    env: {
      live: { 'session-select-timeout': { id: 'session-select-timeout', seq: 1 } },
      logs: { 'session-select-timeout': [assistantEvent(1, 'msg-select-timeout', [textBlock(reply)])] },
    },
  })
  const res = await postJson(env, '/prompts', { sessionId: 'session-select-timeout', messageId: 'msg-select-timeout' })
  gate.resolve()
  assert.equal(res.status, 201, res.text)
  assert.equal(res.json.savedAs, 'full-reply')
  assert.equal(res.json.prompt.body, reply)
  assert.equal(env.llm.record.prepares[0].params.maxTokens, DEFAULT_LIMITS.selectorMaxTokens)
  assert.equal(env.llm.record.streams[0].options.purpose, 'prompt-extract')
  const [settled] = await waitTitleState(env)
  assert.equal(settled.titleState, 'ready')
  assert.equal(settled.title, 'Timeout Fallback Title')
  await assertNoStoredSavedAs(env)
})

test('POST /prompts {body} creates a manual prompt with source null, schedules its title and reports savedAs prompt', async t => {
  const gate = deferred()
  const env = await setupRoutes(t, {
    llm: { stream: () => gatedTextStream('Manual Prompt Title', gate) },
  })
  const res = await postJson(env, '/prompts', { body: 'Manual prompt body\r\nsecond line' })
  assert.equal(res.status, 201, res.text)
  assert.equal(res.json.ok, true)
  assert.equal(res.json.created, true)
  assert.equal(res.json.deduped, false)
  assert.equal(res.json.savedAs, 'prompt')
  const prompt = res.json.prompt
  assert.match(prompt.id, /^p_[0-9a-f-]{36}$/)
  assert.equal(prompt.body, 'Manual prompt body\nsecond line')
  assert.equal(prompt.bodyHash, sha256('Manual prompt body\nsecond line'))
  assert.equal(prompt.source, null)
  assert.equal(prompt.titleState, 'pending')
  assert.ok(typeof prompt.title === 'string' && prompt.title.trim().length > 0 && Array.from(prompt.title).length <= 60)
  assert.equal(Object.hasOwn(prompt, 'savedAs'), false)
  assert.deepEqual(findPathLeaks(res.json), [])

  const onDiskPending = JSON.parse(await readFile(env.filePath, 'utf8'))
  assert.equal(onDiskPending.prompts.length, 1)
  assert.equal(onDiskPending.prompts[0].source, null)
  assert.equal(onDiskPending.prompts[0].titleState, 'pending')
  assert.equal(Object.hasOwn(onDiskPending.prompts[0], 'savedAs'), false)

  gate.resolve()
  const [settled] = await waitTitleState(env)
  assert.equal(settled.id, prompt.id)
  assert.equal(settled.titleState, 'ready')
  assert.equal(settled.titleSource, 'auxiliary')
  assert.equal(settled.title, 'Manual Prompt Title')
  assert.equal(settled.source, null)
  assert.equal(env.slot.record.resolves.length, 1)
  assert.equal(env.llm.record.streams[0].options.purpose, 'prompt-title')
  await assertNoStoredSavedAs(env)
})

test('manual add duplicates return 409 duplicate with existingId and perform no write or title reset', async t => {
  const env = await setupRoutes(t, { llm: { title: 'Original Manual Title' } })
  const created = await postJson(env, '/prompts', { body: 'Existing manual\r\nbody' })
  assert.equal(created.status, 201, created.text)
  const id = created.json.prompt.id
  await waitTitleState(env)
  const ready = (await getJson(env, '/prompts')).json.prompts.find(prompt => prompt.id === id)
  assert.equal(ready.titleState, 'ready')
  const fileBefore = await readFile(env.filePath, 'utf8')
  const resolvesBefore = env.slot.record.resolves.length

  for (const dupBody of ['Existing manual\nbody', 'Existing manual\r\nbody']) {
    const dup = await postJson(env, '/prompts', { body: dupBody })
    assert.equal(dup.status, 409, dup.text)
    assert.deepEqual(dup.json, {
      ok: false,
      code: 'duplicate',
      error: 'That prompt already exists in the library.',
      existingId: id,
    })
  }
  assert.equal(await readFile(env.filePath, 'utf8'), fileBefore, 'duplicate manual add performs no write')
  assert.equal(env.slot.record.resolves.length, resolvesBefore, 'duplicate manual add does not reset or reschedule the title')
  const after = (await getJson(env, '/prompts')).json.prompts.find(prompt => prompt.id === id)
  assert.equal(after.titleState, 'ready')
  assert.equal(after.titledAt, ready.titledAt)
  assert.equal(after.updatedAt, ready.updatedAt)

  // Manual add dedupes against a prompt saved from a block as well.
  const block = await postJson(env, '/prompts', { sessionId: 'session-manual-dup', block: { lang: 'prompt', code: 'Block-origin body' } })
  assert.equal(block.status, 201, block.text)
  await waitTitleState(env)
  const blockId = block.json.prompt.id
  const fileAfterBlock = await readFile(env.filePath, 'utf8')
  const resolvesAfterBlock = env.slot.record.resolves.length
  const dupBlock = await postJson(env, '/prompts', { body: 'Block-origin body' })
  assert.equal(dupBlock.status, 409, dupBlock.text)
  assert.deepEqual(dupBlock.json, {
    ok: false,
    code: 'duplicate',
    error: 'That prompt already exists in the library.',
    existingId: blockId,
  })
  assert.equal(await readFile(env.filePath, 'utf8'), fileAfterBlock)
  assert.equal(env.slot.record.resolves.length, resolvesAfterBlock)
})

test('manual add enforces strict shape, empty-body, body-too-long, maxPrompts, content type and request size', async t => {
  const env = await setupRoutes(t, { limits: { maxBodyChars: 20, maxPrompts: 2 } })
  const invalidBodies = [
    {},
    { body: 12 },
    { body: null },
    { body: true },
    { body: ['x'] },
    { body: { text: 'x' } },
    { body: 'x', extra: 1 },
    { body: 'x', sessionId: 's1' },
    { body: 'x', block: { lang: 'prompt', code: 'y' } },
    { sessionId: 's1', messageId: 'm1', body: 'x' },
    { title: 'typed title' },
  ]
  for (const payload of invalidBodies) {
    const res = await postJson(env, '/prompts', payload)
    assertErrorShape(res, 'invalid-request', { status: 400 })
  }
  assert.equal(existsSync(env.filePath), false, 'rejected shapes write nothing')

  for (const blank of ['', ' \n\t ']) {
    const res = await postJson(env, '/prompts', { body: blank })
    assertErrorShape(res, 'empty-body', { status: 422, exactError: 'The prompt body cannot be empty.' })
  }
  assert.equal(existsSync(env.filePath), false, 'blank manual adds write nothing')

  const tooLong = await postJson(env, '/prompts', { body: 'x'.repeat(21) })
  assertErrorShape(tooLong, 'body-too-long', { status: 413, exactError: 'Prompt body exceeds 20 characters.' })
  assert.equal(existsSync(env.filePath), false, 'over-limit manual adds write nothing')

  const noType = await httpJson(env.base + '/prompts', { method: 'POST', raw: JSON.stringify({ body: 'Manual A' }) })
  assertErrorShape(noType, 'unsupported-media-type', { status: 415 })
  const tooBig = await httpJson(env.base + '/prompts', {
    method: 'POST',
    raw: JSON.stringify({ body: 'x'.repeat(DEFAULT_LIMITS.requestBodyBytes) }),
    headers: { 'Content-Type': 'application/json' },
  })
  assertErrorShape(tooBig, 'request-too-large', { status: 413 })
  assert.equal(existsSync(env.filePath), false, 'rejected transport requests write nothing')

  const first = await postJson(env, '/prompts', { body: 'Manual A' })
  assert.equal(first.status, 201, first.text)
  assert.equal(first.json.savedAs, 'prompt')
  const second = await postJson(env, '/prompts', { body: 'Manual B' })
  assert.equal(second.status, 201, second.text)
  const third = await postJson(env, '/prompts', { body: 'Manual C' })
  assertErrorShape(third, 'limit-reached', { status: 409, exactError: 'Prompt Library is full (2 prompts).' })
  const dupAtLimit = await postJson(env, '/prompts', { body: 'Manual A' })
  assertErrorShape(dupAtLimit, 'duplicate', { status: 409, exactError: 'That prompt already exists in the library.' })
  assert.equal(dupAtLimit.json.existingId, first.json.prompt.id)
  await waitTitleState(env)
  await assertNoStoredSavedAs(env)
})

test('POST /prompts reports missing, empty and malformed message saves with the contract statuses', async t => {
  const events = [
    assistantEvent(1, 'msg-empty', [textBlock('   \n\t ')]),
    assistantEvent(2, 'msg-reasoning-only', [{ type: 'reasoning', text: 'thinking' }]),
    assistantEvent(3, 'msg-fence-blank', [textBlock('```prompt\n   \n```')]),
    { type: 'user/message', seq: 4, data: { message: { id: 'user-as-assistant', content: [textBlock('nope')] } } },
  ]
  const env = await setupRoutes(t, { env: { live: { 'session-errors': { id: 'session-errors', seq: 4 } }, logs: { 'session-errors': events } } })

  const missingMessage = await postJson(env, '/prompts', { sessionId: 'session-errors', messageId: 'msg-nope' })
  assertErrorShape(missingMessage, 'message-not-found', { status: 404, exactError: 'That reply is no longer available to save.' })

  const missingSession = await postJson(env, '/prompts', { sessionId: 'session-nope', messageId: 'msg-nope' })
  assertErrorShape(missingSession, 'message-not-found', { status: 404 })

  const empty = await postJson(env, '/prompts', { sessionId: 'session-errors', messageId: 'msg-empty' })
  assertErrorShape(empty, 'empty-message', { status: 422, exactError: 'That reply has no text to save.' })

  const reasoningOnly = await postJson(env, '/prompts', { sessionId: 'session-errors', messageId: 'msg-reasoning-only' })
  assertErrorShape(reasoningOnly, 'empty-message', { status: 422 })

  const blankExtraction = await postJson(env, '/prompts', { sessionId: 'session-errors', messageId: 'msg-fence-blank' })
  assertErrorShape(blankExtraction, 'empty-body', { status: 422, exactError: 'The prompt body cannot be empty.' })

  const userEvent = await postJson(env, '/prompts', { sessionId: 'session-errors', messageId: 'user-as-assistant' })
  assertErrorShape(userEvent, 'message-not-found', { status: 404 })

  assert.equal(existsSync(env.filePath), false, 'failed saves must not create a state file')
})

test('POST /prompts enforces id shapes, strict keys, JSON validity, content type and body size', async t => {
  const env = await setupRoutes(t)
  const valid = { sessionId: 'session-1', messageId: 'message-1' }

  const badId = await postJson(env, '/prompts', { sessionId: 'bad id', messageId: 'message-1' })
  assertErrorShape(badId, 'invalid-request', { status: 400 })
  const longId = await postJson(env, '/prompts', { sessionId: 's'.repeat(201), messageId: 'message-1' })
  assertErrorShape(longId, 'invalid-request', { status: 400 })
  const unknownKey = await postJson(env, '/prompts', { ...valid, extra: 1 })
  assertErrorShape(unknownKey, 'invalid-request', { status: 400 })
  const bothShapes = await postJson(env, '/prompts', { ...valid, block: { lang: 'prompt', code: 'x' } })
  assertErrorShape(bothShapes, 'invalid-request', { status: 400 })
  const neitherReply = await postJson(env, '/prompts', { sessionId: 'session-1' })
  assertErrorShape(neitherReply, 'invalid-request', { status: 400 })

  // malformed / non-object JSON bodies
  for (const raw of ['{"sessionId":', '[]', '"text"', '42', 'null', 'true']) {
    const res = await httpJson(env.base + '/prompts', { method: 'POST', raw, headers: { 'Content-Type': 'application/json' } })
    assertErrorShape(res, 'invalid-request', { status: 400 })
  }

  // content type required on POST
  const noType = await httpJson(env.base + '/prompts', { method: 'POST', raw: JSON.stringify(valid) })
  assertErrorShape(noType, 'unsupported-media-type', { status: 415 })
  const wrongType = await httpJson(env.base + '/prompts', { method: 'POST', raw: JSON.stringify(valid), headers: { 'Content-Type': 'text/plain' } })
  assertErrorShape(wrongType, 'unsupported-media-type', { status: 415 })

  // application/json with parameters is accepted (reaches message lookup -> 404)
  const withCharset = await httpJson(env.base + '/prompts', { method: 'POST', raw: JSON.stringify(valid), headers: { 'Content-Type': 'application/json; charset=utf-8' } })
  assertErrorShape(withCharset, 'message-not-found', { status: 404 })

  // body size limit at exact boundary: 131072 accepted (reaches key validation), 131073 rejected.
  const envelope = payload => JSON.stringify({ pad: payload })
  const atLimitPayload = 'x'.repeat(DEFAULT_LIMITS.requestBodyBytes - envelope('').length)
  assert.equal(Buffer.byteLength(envelope(atLimitPayload)), DEFAULT_LIMITS.requestBodyBytes)
  const atLimit = await httpJson(env.base + '/prompts', { method: 'POST', raw: envelope(atLimitPayload), headers: { 'Content-Type': 'application/json' } })
  assertErrorShape(atLimit, 'invalid-request', { status: 400 })
  const overPayload = 'x'.repeat(DEFAULT_LIMITS.requestBodyBytes - envelope('').length + 1)
  const over = await httpJson(env.base + '/prompts', { method: 'POST', raw: envelope(overPayload), headers: { 'Content-Type': 'application/json' } })
  assertErrorShape(over, 'request-too-large', { status: 413 })
})

test('same-origin policy rejects cross-origin and cross-site requests and accepts same-origin or forwarded-host matches', async t => {
  const env = await setupRoutes(t)
  const evil = await getJson(env, '/prompts', { Origin: 'http://evil.example' })
  assertErrorShape(evil, 'forbidden', { status: 403, exactError: 'cross-origin request refused' })
  assert.equal(evil.headers.get('cache-control'), 'no-store')
  assert.equal(evil.headers.get('cross-origin-resource-policy'), 'same-origin')

  const crossSite = await getJson(env, '/prompts', { 'Sec-Fetch-Site': 'cross-site' })
  assertErrorShape(crossSite, 'forbidden', { status: 403, exactError: 'cross-origin request refused' })

  const crossPort = await getJson(env, '/prompts', { Origin: 'http://127.0.0.1:1' })
  assertErrorShape(crossPort, 'forbidden', { status: 403 })

  const crossSitePost = await postJson(env, '/prompts', { sessionId: 'session-1', messageId: 'message-1' }, { Origin: 'http://evil.example' })
  assertErrorShape(crossSitePost, 'forbidden', { status: 403 })

  const sameOrigin = await getJson(env, '/prompts', { Origin: env.server.base, 'Sec-Fetch-Site': 'same-origin' })
  assert.equal(sameOrigin.status, 200)

  const forwarded = await getJson(env, '/prompts', { Origin: 'http://lib.example', 'X-Forwarded-Host': 'lib.example' })
  assert.equal(forwarded.status, 200)

  const forwardedMismatch = await getJson(env, '/prompts', { Origin: 'http://evil.example', 'X-Forwarded-Host': 'lib.example' })
  assertErrorShape(forwardedMismatch, 'forbidden', { status: 403 })
})

test('PATCH /prompts/:id edits body, requeues titles, no-ops on identical body and rejects duplicates', async t => {
  const llmOptions = { title: 'First Title' }
  const env = await setupRoutes(t, { llm: llmOptions, limits: { maxBodyChars: 40 } })
  const created = await postJson(env, '/prompts', { sessionId: 's-patch', block: { lang: 'prompt', code: 'Original prompt body' } })
  assert.equal(created.status, 201)
  const id = created.json.prompt.id
  await waitTitleState(env)
  const ready = (await getJson(env, '/prompts')).json.prompts.find(p => p.id === id)
  assert.equal(ready.titleState, 'ready')
  assert.equal(ready.title, 'First Title')
  const readyTitledAt = ready.titledAt
  const readyUpdatedAt = ready.updatedAt

  // identical normalized body is a no-op
  const fileBefore = await readFile(env.filePath, 'utf8')
  const noop = await patchJson(env, `/prompts/${id}`, { body: 'Original prompt body' })
  assert.equal(noop.status, 200, noop.text)
  assert.equal(noop.json.ok, true)
  assert.equal(noop.json.prompt.titleState, 'ready')
  assert.equal(noop.json.prompt.titledAt, readyTitledAt)
  assert.equal(noop.json.prompt.updatedAt, readyUpdatedAt)
  assert.equal(await readFile(env.filePath, 'utf8'), fileBefore, 'no-op edit performs no disk write')
  assert.equal(env.slot.record.resolves.length, 1)

  llmOptions.title = 'Updated Title'
  const patched = await patchJson(env, `/prompts/${id}`, { body: 'Updated prompt body' })
  assert.equal(patched.status, 200, patched.text)
  assert.equal(patched.json.ok, true)
  const pending = patched.json.prompt
  assert.equal(pending.id, id)
  assert.equal(pending.body, 'Updated prompt body')
  assert.equal(pending.bodyHash, sha256('Updated prompt body'))
  assert.equal(pending.titleState, 'pending')
  assert.equal(pending.title, 'First Title', 'previous title is retained temporarily while pending')
  assert.equal(pending.titleSource, undefined)
  assert.equal(pending.titledAt, undefined)
  assert.equal(pending.titleError, undefined)
  assert.equal(pending.createdAt, ready.createdAt)
  assert.ok(pending.updatedAt >= ready.updatedAt)
  assert.equal(pending.source.kind, 'block')

  const settled = (await waitTitleState(env)).find(p => p.id === id)
  assert.equal(settled.titleState, 'ready')
  assert.equal(settled.title, 'Updated Title')
  assert.equal(settled.titleSource, 'auxiliary')
  assert.equal(env.slot.record.resolves.length, 2)

  // duplicate of another prompt's body is rejected with existingId
  const second = await postJson(env, '/prompts', { sessionId: 's-patch', block: { lang: 'prompt', code: 'Second prompt body' } })
  assert.equal(second.status, 201)
  const secondId = second.json.prompt.id
  const dup = await patchJson(env, `/prompts/${secondId}`, { body: 'Updated prompt body' })
  assertErrorShape(dup, 'duplicate', { status: 409, exactError: 'That prompt already exists in the library.' })
  assert.equal(dup.json.existingId, id)

  // invalid edits
  const blank = await patchJson(env, `/prompts/${secondId}`, { body: ' \n\t ' })
  assertErrorShape(blank, 'empty-body', { status: 422 })
  const tooLong = await patchJson(env, `/prompts/${secondId}`, { body: 'y'.repeat(41) })
  assertErrorShape(tooLong, 'body-too-long', { status: 413, exactError: 'Prompt body exceeds 40 characters.' })
  const extraField = await patchJson(env, `/prompts/${secondId}`, { body: 'ok body', title: 'typed title', mood: 'happy' })
  assertErrorShape(extraField, 'invalid-request', { status: 400 })
  const missingBody = await patchJson(env, `/prompts/${secondId}`, {})
  assertErrorShape(missingBody, 'invalid-request', { status: 400 })
  const numberBody = await patchJson(env, `/prompts/${secondId}`, { body: 12 })
  assertErrorShape(numberBody, 'invalid-request', { status: 400 })
  const numberTitle = await patchJson(env, `/prompts/${secondId}`, { title: 12 })
  assertErrorShape(numberTitle, 'invalid-request', { status: 400 })
  const wrongType = await httpJson(env.base + `/prompts/${secondId}`, { method: 'PATCH', raw: JSON.stringify({ body: 'x' }), headers: { 'Content-Type': 'text/plain' } })
  assertErrorShape(wrongType, 'unsupported-media-type', { status: 415 })

  const unknownId = 'p_00000000-0000-4000-8000-000000000000'
  const unknown = await patchJson(env, `/prompts/${unknownId}`, { body: 'whatever' })
  assertErrorShape(unknown, 'prompt-not-found', { status: 404 })
  const invalidId = await patchJson(env, '/prompts/not-a-prompt-id', { body: 'whatever' })
  assertErrorShape(invalidId, 'prompt-not-found', { status: 404 })
  await waitTitleState(env)
})

test('PATCH /prompts/:id saves a custom title, preserves it on body edits, and Regenerate replaces it', async t => {
  const llmOptions = { title: 'Automatic title' }
  const env = await setupRoutes(t, { llm: llmOptions, limits: { maxTitleChars: 24 } })
  const created = await postJson(env, '/prompts', { sessionId: 's-custom-title', block: { lang: 'prompt', code: 'Original custom-title body' } })
  assert.equal(created.status, 201, created.text)
  const id = created.json.prompt.id
  await waitTitleState(env)
  const automatic = (await getJson(env, '/prompts')).json.prompts.find(p => p.id === id)
  assert.equal(automatic.title, 'Automatic title')
  assert.equal(automatic.titleSource, 'auxiliary')
  assert.equal(env.slot.record.resolves.length, 1)

  const renamed = await patchJson(env, `/prompts/${id}`, { title: '  Harbor   status\r\nbrief  ' })
  assert.equal(renamed.status, 200, renamed.text)
  assert.equal(renamed.json.ok, true)
  assert.equal(renamed.json.prompt.title, 'Harbor status brief')
  assert.equal(renamed.json.prompt.titleState, 'ready')
  assert.equal(renamed.json.prompt.titleSource, 'user')
  assert.equal(renamed.json.prompt.body, 'Original custom-title body')
  assert.equal(renamed.json.prompt.bodyHash, automatic.bodyHash)
  assert.ok(renamed.json.prompt.titledAt >= automatic.titledAt)
  assert.equal(renamed.json.prompt.titleError, undefined)
  await env.titles.whenIdle()
  assert.equal(env.slot.record.resolves.length, 1, 'a manual title schedules no automatic naming call')
  const disk = JSON.parse(await readFile(env.filePath, 'utf8'))
  assert.equal(disk.prompts.find(p => p.id === id).titleSource, 'user')
  assert.equal(disk.prompts.find(p => p.id === id).title, 'Harbor status brief')

  // Submitting the already-saved user title is a true no-op.
  const beforeNoop = await readFile(env.filePath, 'utf8')
  const noop = await patchJson(env, `/prompts/${id}`, { title: 'Harbor status brief' })
  assert.equal(noop.status, 200, noop.text)
  assert.equal(noop.json.prompt.updatedAt, renamed.json.prompt.updatedAt)
  assert.equal(await readFile(env.filePath, 'utf8'), beforeNoop)

  // Editing only the body keeps the user's title and schedules nothing.
  const bodyOnly = await patchJson(env, `/prompts/${id}`, { body: 'Edited around a custom title' })
  assert.equal(bodyOnly.status, 200, bodyOnly.text)
  assert.equal(bodyOnly.json.prompt.body, 'Edited around a custom title')
  assert.equal(bodyOnly.json.prompt.title, 'Harbor status brief')
  assert.equal(bodyOnly.json.prompt.titleState, 'ready')
  assert.equal(bodyOnly.json.prompt.titleSource, 'user')
  await env.titles.whenIdle()
  assert.equal(env.slot.record.resolves.length, 1)

  // Both fields can change atomically in one request.
  const both = await patchJson(env, `/prompts/${id}`, { title: 'Combined title', body: 'Combined body' })
  assert.equal(both.status, 200, both.text)
  assert.equal(both.json.prompt.title, 'Combined title')
  assert.equal(both.json.prompt.body, 'Combined body')
  assert.equal(both.json.prompt.titleSource, 'user')
  assert.equal(both.json.prompt.bodyHash, sha256('Combined body'))

  // Validation failures leave the combined edit untouched on disk.
  const beforeInvalid = await readFile(env.filePath, 'utf8')
  assertErrorShape(await patchJson(env, `/prompts/${id}`, { title: ' \n\t ' }), 'empty-title', { status: 422 })
  assertErrorShape(
    await patchJson(env, `/prompts/${id}`, { title: 'x'.repeat(25) }),
    'title-too-long',
    { status: 413, exactError: 'Prompt title exceeds 24 characters.' },
  )
  assertErrorShape(await patchJson(env, `/prompts/${id}`, { body: 'ok', title: 'ok', extra: true }), 'invalid-request', { status: 400 })
  assert.equal(await readFile(env.filePath, 'utf8'), beforeInvalid)

  // Regenerate remains the explicit way to replace a custom title with a
  // fresh auxiliary-model title.
  llmOptions.title = 'Fresh automatic title'
  const regen = await postJson(env, `/prompts/${id}/title`, {})
  assert.equal(regen.status, 200, regen.text)
  assert.equal(regen.json.prompt.titleState, 'pending')
  assert.equal(regen.json.prompt.title, 'Combined title', 'previous custom title is retained while regenerating')
  assert.equal(regen.json.prompt.titleSource, undefined)
  assert.equal(regen.json.prompt.titledAt, undefined)
  const settled = (await waitTitleState(env)).find(p => p.id === id)
  assert.equal(settled.titleState, 'ready')
  assert.equal(settled.title, 'Fresh automatic title')
  assert.equal(settled.titleSource, 'auxiliary')
  assert.equal(env.slot.record.resolves.length, 2)
})

test('PATCH /prompts/:id with a title supersedes in-flight automatic naming and wins the race', async t => {
  const gate = deferred()
  let calls = 0
  const env = await setupRoutes(t, {
    llm: {
      stream: () => {
        calls += 1
        if (calls === 1) return gatedTextStream('Stale generated title', gate)
        return titleStream('A second job should not start')
      },
    },
  })
  const created = await postJson(env, '/prompts', { sessionId: 's-title-race', block: { lang: 'prompt', code: 'Name me manually while pending' } })
  assert.equal(created.status, 201, created.text)
  const id = created.json.prompt.id
  await waitFor(() => env.llm.record.streamOpened.length === 1, { label: 'automatic naming starts' })

  const manual = await patchJson(env, `/prompts/${id}`, { title: 'My title wins' })
  assert.equal(manual.status, 200, manual.text)
  assert.equal(manual.json.prompt.title, 'My title wins')
  assert.equal(manual.json.prompt.titleState, 'ready')
  assert.equal(manual.json.prompt.titleSource, 'user')

  gate.resolve()
  await env.titles.whenIdle()
  await new Promise(resolve => setTimeout(resolve, 30))
  const record = await env.store.get(id)
  assert.equal(record.title, 'My title wins', 'the late automatic result cannot overwrite the manual title')
  assert.equal(record.titleSource, 'user')
  assert.equal(record.titleState, 'ready')
  assert.equal(calls, 1, 'manual naming starts no replacement automatic job')
  const disk = JSON.parse(await readFile(env.filePath, 'utf8'))
  assert.equal(disk.prompts.find(p => p.id === id).title, 'My title wins')
  assert.equal(disk.prompts.find(p => p.id === id).titleSource, 'user')
})

test('DELETE /prompts/:id removes the record, aborts its pending job, and 404s on repeat or invalid ids', async t => {
  const gate = deferred()
  let streamCount = 0
  const env = await setupRoutes(t, {
    llm: {
      stream: () => {
        streamCount += 1
        return streamCount === 1 ? gatedTextStream('Late ', gate) : gatedTextStream('', gate)
      },
    },
  })
  const created = await postJson(env, '/prompts', { sessionId: 's-del', block: { lang: 'prompt', code: 'Delete me while pending' } })
  assert.equal(created.status, 201)
  const id = created.json.prompt.id
  // Let the title stream start (first text emitted, finish gated).
  await waitFor(() => env.llm.record.streamOpened.length === 1, { label: 'title stream opened' })

  const deleted = await deleteJson(env, `/prompts/${id}`)
  assert.equal(deleted.status, 200, deleted.text)
  assert.deepEqual(deleted.json, { ok: true, id })
  gate.resolve()
  await new Promise(resolve => setTimeout(resolve, 40))
  const list = await getJson(env, '/prompts')
  assert.equal(list.json.prompts.length, 0)
  assert.equal(list.json.count, 0)
  const disk = JSON.parse(await readFile(env.filePath, 'utf8'))
  assert.deepEqual(disk.prompts, [], 'a late title settlement must not resurrect a deleted prompt')

  const repeat = await deleteJson(env, `/prompts/${id}`)
  assertErrorShape(repeat, 'prompt-not-found', { status: 404 })
  const invalid = await deleteJson(env, '/prompts/p_invalid')
  assertErrorShape(invalid, 'prompt-not-found', { status: 404 })
})

test('POST /prompts/:id/title regenerates through the auxiliary task and accepts only {} or no body', async t => {
  const llmOptions = { title: 'First Title' }
  const env = await setupRoutes(t, { llm: llmOptions })
  const created = await postJson(env, '/prompts', { sessionId: 's-regen', block: { lang: 'prompt', code: 'Regenerate my title' } })
  const id = created.json.prompt.id
  await waitTitleState(env)
  const ready = (await getJson(env, '/prompts')).json.prompts.find(p => p.id === id)
  assert.equal(ready.title, 'First Title')

  llmOptions.title = 'Second Title'
  const regen = await postJson(env, `/prompts/${id}/title`, {})
  assert.equal(regen.status, 200, regen.text)
  assert.equal(regen.json.ok, true)
  assert.equal(regen.json.prompt.id, id)
  assert.equal(regen.json.prompt.titleState, 'pending')
  assert.equal(regen.json.prompt.title, 'First Title', 'previous title retained while pending')
  assert.equal(regen.json.prompt.titleSource, undefined)
  assert.equal(regen.json.prompt.titledAt, undefined)

  const settled = (await waitTitleState(env)).find(p => p.id === id)
  assert.equal(settled.titleState, 'ready')
  assert.equal(settled.title, 'Second Title')
  assert.equal(env.slot.record.resolves.length, 2)

  const extra = await postJson(env, `/prompts/${id}/title`, { title: 'typed' })
  assertErrorShape(extra, 'invalid-request', { status: 400 })
  const badJson = await httpJson(env.base + `/prompts/${id}/title`, { method: 'POST', raw: '{', headers: { 'Content-Type': 'application/json' } })
  assertErrorShape(badJson, 'invalid-request', { status: 400 })
  const unknown = await postJson(env, '/prompts/p_00000000-0000-4000-8000-000000000000/title', {})
  assertErrorShape(unknown, 'prompt-not-found', { status: 404 })
  const invalid = await postJson(env, '/prompts/xyz/title', {})
  assertErrorShape(invalid, 'prompt-not-found', { status: 404 })
  await waitTitleState(env)
})

test('maxPrompts returns 409 limit-reached while dedupe still succeeds at the limit', async t => {
  const env = await setupRoutes(t, { limits: { maxPrompts: 2 } })
  const a = await postJson(env, '/prompts', { sessionId: 's-limit', block: { lang: 'prompt', code: 'Prompt A' } })
  const b = await postJson(env, '/prompts', { sessionId: 's-limit', block: { lang: 'prompt', code: 'Prompt B' } })
  assert.equal(a.status, 201)
  assert.equal(b.status, 201)
  await waitTitleState(env)

  const c = await postJson(env, '/prompts', { sessionId: 's-limit', block: { lang: 'prompt', code: 'Prompt C' } })
  assertErrorShape(c, 'limit-reached', { status: 409, exactError: 'Prompt Library is full (2 prompts).' })

  const dedupe = await postJson(env, '/prompts', { sessionId: 's-limit', block: { lang: 'prompt', code: 'Prompt A' } })
  assert.equal(dedupe.status, 200, dedupe.text)
  assert.equal(dedupe.json.deduped, true)

  const removed = await deleteJson(env, `/prompts/${b.json.prompt.id}`)
  assert.equal(removed.status, 200)
  const retry = await postJson(env, '/prompts', { sessionId: 's-limit', block: { lang: 'prompt', code: 'Prompt C' } })
  assert.equal(retry.status, 201, retry.text)
  await waitTitleState(env)
})

test('maxBodyChars is enforced in Unicode code points and reports the configured limit', async t => {
  const env = await setupRoutes(t, { limits: { maxBodyChars: 5 } })
  const five = '😀'.repeat(5) // 5 code points, 10 UTF-16 code units
  const ok = await postJson(env, '/prompts', { sessionId: 's-cp', block: { lang: 'prompt', code: five } })
  assert.equal(ok.status, 201, ok.text)
  assert.equal(ok.json.prompt.body, five)
  const six = '😀'.repeat(6)
  const tooLong = await postJson(env, '/prompts', { sessionId: 's-cp', block: { lang: 'prompt', code: six } })
  assertErrorShape(tooLong, 'body-too-long', { status: 413, exactError: 'Prompt body exceeds 5 characters.' })
  const patchTooLong = await patchJson(env, `/prompts/${ok.json.prompt.id}`, { body: six })
  assertErrorShape(patchTooLong, 'body-too-long', { status: 413, exactError: 'Prompt body exceeds 5 characters.' })
  await waitTitleState(env)
})

test('a corrupt store is refused with 409 store-corrupt from every data route, never overwritten, and reported by health', async t => {
  const corrupt = '{ this is not valid json '
  const env = await setupRoutes(t, { fileContent: corrupt })
  const validId = 'p_00000000-0000-4000-8000-000000000000'

  const health = await getJson(env, '/health')
  assert.equal(health.status, 200)
  assert.equal(health.json.ok, true)
  assert.equal(health.json.storage, 'corrupt')
  assert.equal(typeof health.json.storageError, 'string')
  assert.ok(health.json.storageError.length > 0 && health.json.storageError.length <= 300)
  assert.deepEqual(findPathLeaks(health.json), [])

  for (const [res, label] of [
    [await getJson(env, '/prompts'), 'GET /prompts'],
    [await postJson(env, '/prompts', { sessionId: 's1', block: { lang: 'prompt', code: 'x' } }), 'POST /prompts'],
    [await postJson(env, '/prompts', { body: 'Manual prompt against a corrupt store' }), 'POST /prompts manual'],
    [await postJson(env, '/prompts', { body: '   ' }), 'POST /prompts manual blank after load'],
    [await patchJson(env, `/prompts/${validId}`, { body: 'new body' }), 'PATCH'],
    [await deleteJson(env, `/prompts/${validId}`), 'DELETE'],
    [await postJson(env, `/prompts/${validId}/title`, {}), 'title regenerate'],
  ]) {
    assertErrorShape(res, 'store-corrupt', { status: 409 })
    assert.ok(res.json.error.startsWith('Prompt Library storage is damaged and was not modified: '), `${label}: ${res.json.error}`)
  }

  // Validation order: shape errors still win before the corrupt-store refusal.
  const badType = await httpJson(env.base + '/prompts', { method: 'POST', raw: '{}', headers: { 'Content-Type': 'text/plain' } })
  assertErrorShape(badType, 'unsupported-media-type', { status: 415 })
  const badShape = await postJson(env, '/prompts', { sessionId: '../bad', messageId: 'm' })
  assertErrorShape(badShape, 'invalid-request', { status: 400 })
  const badManualType = await postJson(env, '/prompts', { body: 12 })
  assertErrorShape(badManualType, 'invalid-request', { status: 400 })
  const badManualExtra = await postJson(env, '/prompts', { body: 'x', extra: true })
  assertErrorShape(badManualExtra, 'invalid-request', { status: 400 })

  assert.equal(await readFile(env.filePath, 'utf8'), corrupt, 'corrupt bytes must never be overwritten or repaired automatically')
})

test('schema and hash corruption in the state file also surface as 409 store-corrupt without modification', async t => {
  const badHash = makeRecord({ body: 'Original body', bodyHash: '0'.repeat(64) })
  const payload = JSON.stringify({ version: 1, updatedAt: 1798626176772, prompts: [badHash] })
  const env = await setupRoutes(t, { fileContent: payload })
  const res = await getJson(env, '/prompts')
  assertErrorShape(res, 'store-corrupt', { status: 409 })
  assert.equal(await readFile(env.filePath, 'utf8'), payload)
})

test('HEAD, unknown paths and wrong methods follow the HTTP contract', async t => {
  const env = await setupRoutes(t, { env: { stats: {} } })
  const headHealth = await httpJson(env.base + '/health', { method: 'HEAD' })
  assert.equal(headHealth.status, 200)
  assert.equal(headHealth.text, '')
  assert.equal(headHealth.headers.get('content-type'), 'application/json; charset=utf-8')
  assert.equal(headHealth.headers.get('cache-control'), 'no-store')
  const headPrompts = await httpJson(env.base + '/prompts', { method: 'HEAD' })
  assert.equal(headPrompts.status, 200)
  assert.equal(headPrompts.text, '')
  assert.equal(headPrompts.headers.get('cache-control'), 'no-store')

  const unknown = await getJson(env, '/not-a-route')
  assertErrorShape(unknown, 'not-found', { status: 404 })
  const unknownPost = await postJson(env, '/not-a-route', {})
  assertErrorShape(unknownPost, 'not-found', { status: 404 })

  const putPrompts = await httpJson(env.base + '/prompts', { method: 'PUT', body: {} })
  assertErrorShape(putPrompts, 'method-not-allowed', { status: 405 })
  const postHealth = await postJson(env, '/health', {})
  assertErrorShape(postHealth, 'method-not-allowed', { status: 405 })
  const deletePrompts = await deleteJson(env, '/prompts')
  assertErrorShape(deletePrompts, 'method-not-allowed', { status: 405 })
  const getPrompt = await getJson(env, '/prompts/p_00000000-0000-4000-8000-000000000000')
  assertErrorShape(getPrompt, 'method-not-allowed', { status: 405 })
  assert.equal(getPrompt.headers.get('allow'), 'PATCH, DELETE')
  const postTitleGet = await getJson(env, '/prompts/p_00000000-0000-4000-8000-000000000000/title')
  assertErrorShape(postTitleGet, 'method-not-allowed', { status: 405 })
})

test('a persistence failure whose message embeds a host path never reaches the response', async t => {
  const failing = await setupRoutes(t, {
    env: { live: { 'session-path': { id: 'session-path', seq: 1 } }, logs: { 'session-path': [] } },
  })
  failing.env.persistence.open = async () => {
    const error = new Error("EACCES: permission denied, open 'C:\\Users\\secret-user\\sessions\\session-path\\log.jsonl'")
    error.code = 'EACCES'
    throw error
  }
  const failed = await postJson(failing, '/prompts', { sessionId: 'session-path', messageId: 'm-path' })
  assertErrorShape(failed, 'internal-error', { status: 500 })
  assert.ok(!/secret-user|C:\\|sessions\\|log\.jsonl/i.test(failed.text), `host path leaked: ${failed.text}`)
  assert.equal(existsSync(failing.filePath), false)
})
