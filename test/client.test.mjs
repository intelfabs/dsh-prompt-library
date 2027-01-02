import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { loadClientModule } from './helpers/client-loader.mjs'
import { deferred } from './helpers/fakes.mjs'
import { FIXED_NOW } from './helpers/fixtures.mjs'
import { settle } from './helpers/mini-react.mjs'

const { api, definition, code: clientSource } = await loadClientModule()
const I = api.__internals

/** Helper for the settle() imported in this file: fakes.settle only flushes microtasks. */
const flush = async () => { await settle(); await settle() }

const prompt = (id, overrides = {}) => ({
  id,
  body: `Body for ${id}`,
  bodyHash: 'a'.repeat(64),
  title: `Title ${id}`,
  titleState: 'ready',
  titleSource: 'auxiliary',
  createdAt: FIXED_NOW,
  updatedAt: FIXED_NOW,
  titledAt: FIXED_NOW,
  source: { kind: 'message', sessionId: 'session-a', messageId: `msg-${id}` },
  ...overrides,
})

function jsonResponse(status, payload) {
  return { ok: status >= 200 && status < 300, status, json: async () => payload }
}

test('the module-loader bundle registers the scoped package id and returns the documented api surface', () => {
  assert.equal(definition.id, '@intelfabs/dsh-prompt-library')
  assert.equal(typeof definition.factory, 'function')
  assert.deepEqual(Object.keys(api).sort(), ['__internals', 'apply', 'inject'].sort())
  assert.deepEqual(api.inject, ['slots', 'locale', 'sidebarRightTabs', 'sidebarRight', 'sessions', 'conversation'])
  assert.equal(I.ID, 'dsh-prompt-library')
  assert.equal(I.KIND, 'prompt-library')
  assert.equal(I.NS, 'dsh-prompt-library')
  assert.equal(I.ROUTE, '/plugins/dsh-prompt-library')
  assert.equal(I.SLOT_ACTION, 'conversation.chat.assistant-actions')
  assert.equal(I.SLOT_FENCE, 'conversation.chat.markdown.fence')
  assert.equal(I.SLOT_TAB, 'sidebar.right.pane.tab')
  assert.equal(I.SLOT_LAUNCHER, 'conversation.input.right')
  const required = [
    'CSS', 'en', 'zh', 'EN', 'ZH', 'appRoot', 'apiUrl', 'createApi', 'createPromptStore',
    'getSharedStore', 'disposeSharedStore', 'useStoreState', 'filterPrompts', 'matchesQuery',
    'findSavedMessage', 'findSavedBlock', 'insertPrompt', 'buildTabDefinition', 'injectCss',
    'SavePromptAction', 'PromptFenceLayer', 'PromptLibraryTab',
    'PromptLibraryPanel', 'PromptLibraryDialog', 'PromptLibraryLauncher',
  ]
  for (const name of required) assert.notEqual(I[name], undefined, `internals.${name}`)
})

test('en/zh dictionaries are flat, non-empty, and key-identical to the locale JSON files', async () => {
  const read = async lang => JSON.parse(await readFile(new URL(`../locale/${lang}.json`, import.meta.url), 'utf8'))
  const flatten = (value, prefix = '', out = {}) => {
    for (const [key, child] of Object.entries(value)) {
      if (child !== null && typeof child === 'object') flatten(child, `${prefix}${key}.`, out)
      else out[`${prefix}${key}`] = child
    }
    return out
  }
  for (const [lang, dict] of [['en', I.en], ['zh', I.zh]]) {
    const json = flatten((await read(lang)).strings)
    assert.deepEqual(Object.keys(dict).sort(), Object.keys(I[lang === 'en' ? 'EN' : 'ZH']).sort())
    assert.deepEqual(Object.keys(dict).sort(), Object.keys(json).sort(), `${lang} bundled and JSON key sets match`)
    for (const [key, value] of Object.entries(dict)) {
      assert.equal(typeof value, 'string', `${lang} ${key}`)
      assert.ok(value.trim() !== '', `${lang} ${key} nonblank`)
      assert.equal(dict[key], json[key], `${lang} ${key} matches locale/${lang}.json`)
    }
  }
  assert.deepEqual(Object.keys(I.en).sort(), Object.keys(I.zh).sort())
  assert.equal(I.en['tab.title'], 'Prompt Library')
  assert.equal(I.en['save.tooltip'], 'Save to Prompt Library')
  assert.equal(I.en['save.saved'], 'Saved to Prompt Library')
  assert.equal(I.en['save.savedPromptToast'], 'Saved prompt to Prompt Library')
  assert.equal(I.en['save.savedFullReplyToast'], 'Saved full reply to Prompt Library')
  assert.equal(I.en['tabUi.searchLabel'], 'Search prompts')
  assert.equal(I.en['tabUi.search'], 'Search titles and prompts')
  assert.equal(I.en['tabUi.addPrompt'], 'Add prompt')
  assert.equal(I.en['launcher.label'], 'Prompts')
  assert.equal(I.en['dialog.close'], 'Close Prompt Library')
  assert.equal(I.zh['tab.title'], '提示词库')
  assert.equal(I.zh['launcher.label'], '提示词')
  assert.equal(I.zh['save.savedPromptToast'], '已保存提示词到提示词库')
})

test('url helpers build same-origin plugin paths from document.baseURI-style bases', () => {
  assert.equal(I.appRoot('http://127.0.0.1:3797/'), '/')
  assert.equal(I.appRoot('http://host/app/'), '/app/')
  assert.equal(I.appRoot('http://host/app/index.html'), '/app/')
  assert.equal(I.appRoot('http://host/app'), '/')
  assert.equal(I.appRoot('not a url'), '/')
  assert.equal(I.apiUrl('prompts', 'http://host/'), '/plugins/dsh-prompt-library/prompts')
  assert.equal(I.apiUrl('/health', 'http://host/app/'), '/app/plugins/dsh-prompt-library/health')
  assert.equal(I.apiUrl('prompts/p_1/title', 'http://host/'), '/plugins/dsh-prompt-library/prompts/p_1/title')
})

test('createApi sends same-origin JSON requests with no-store credentials and maps errors', async () => {
  const calls = []
  let nextResponse = { status: 200, payload: { ok: true } }
  const fetchImpl = async (url, init) => {
    calls.push({ url, init })
    return jsonResponse(nextResponse.status, nextResponse.payload)
  }
  const client = I.createApi({ fetchImpl, baseURI: 'http://host/app/' })
  assert.deepEqual(await client.list(), { ok: true })
  const call0 = calls[0]
  assert.equal(call0.url, '/app/plugins/dsh-prompt-library/prompts')
  assert.equal(call0.init.method, 'GET')
  assert.equal(call0.init.credentials, 'same-origin')
  assert.equal(call0.init.cache, 'no-store')
  assert.equal(call0.init.body, undefined)
  assert.equal(call0.init.headers['Content-Type'], undefined)

  await client.createMessage({ sessionId: 's1', messageId: 'm1' })
  const post = calls.at(-1)
  assert.equal(post.init.method, 'POST')
  assert.equal(post.url, '/app/plugins/dsh-prompt-library/prompts')
  assert.equal(post.init.headers['Content-Type'], 'application/json')
  assert.deepEqual(JSON.parse(post.init.body), { sessionId: 's1', messageId: 'm1' })

  await client.createBlock({ sessionId: 's1', lang: 'prompt', code: 'Code' })
  assert.deepEqual(JSON.parse(calls.at(-1).init.body), { sessionId: 's1', block: { lang: 'prompt', code: 'Code' } })

  await client.add('Manual prompt body')
  const addCall = calls.at(-1)
  assert.equal(addCall.init.method, 'POST')
  assert.equal(addCall.url, '/app/plugins/dsh-prompt-library/prompts')
  assert.equal(addCall.init.credentials, 'same-origin')
  assert.equal(addCall.init.cache, 'no-store')
  assert.deepEqual(JSON.parse(addCall.init.body), { body: 'Manual prompt body' })

  await client.update('p_1', 'New body')
  const patch = calls.at(-1)
  assert.equal(patch.init.method, 'PATCH')
  assert.equal(patch.url, '/app/plugins/dsh-prompt-library/prompts/p_1')
  assert.deepEqual(JSON.parse(patch.init.body), { body: 'New body' })

  await client.update('p_1', { title: 'My title' })
  assert.deepEqual(JSON.parse(calls.at(-1).init.body), { title: 'My title' })
  await client.update('p_1', { title: 'Both changed', body: 'Both body' })
  assert.deepEqual(JSON.parse(calls.at(-1).init.body), { title: 'Both changed', body: 'Both body' })

  await client.regenerate('p_1')
  assert.equal(calls.at(-1).init.method, 'POST')
  assert.equal(calls.at(-1).url, '/app/plugins/dsh-prompt-library/prompts/p_1/title')
  assert.deepEqual(JSON.parse(calls.at(-1).init.body), {})

  await client.remove('p_1')
  const del = calls.at(-1)
  assert.equal(del.init.method, 'DELETE')
  assert.equal(del.url, '/app/plugins/dsh-prompt-library/prompts/p_1')
  assert.equal(del.init.body, undefined)

  // ids are URL-encoded
  await client.update('p_a/b', 'x')
  assert.equal(calls.at(-1).url, '/app/plugins/dsh-prompt-library/prompts/p_a%2Fb')

  // structured error payload -> Error with status/code/existingId/message
  nextResponse = { status: 409, payload: { ok: false, code: 'duplicate', error: 'That prompt already exists in the library.', existingId: 'p_9' } }
  await assert.rejects(() => client.update('p_1', 'dup'), error => {
    assert.equal(error.name, 'PromptLibraryError')
    assert.equal(error.message, 'That prompt already exists in the library.')
    assert.equal(error.status, 409)
    assert.equal(error.code, 'duplicate')
    assert.equal(error.existingId, 'p_9')
    return true
  })

  // non-JSON error -> HTTP <status>
  const rawError = I.createApi({ fetchImpl: async () => ({ ok: false, status: 502, json: async () => { throw new Error('no json') } }), baseURI: 'http://host/' })
  await assert.rejects(() => rawError.list(), error => error.status === 502 && error.message === 'HTTP 502' && error.code === undefined)

  // network failure -> code network, status 0
  const offline = I.createApi({ fetchImpl: async () => { throw new Error('socket hang up') }, baseURI: 'http://host/' })
  await assert.rejects(() => offline.list(), error => error.code === 'network' && error.status === 0 && /socket hang up/.test(error.message))

  // ok:true but non-object payload -> bad-response
  const weird = I.createApi({ fetchImpl: async () => jsonResponse(200, 'not-an-object'), baseURI: 'http://host/' })
  await assert.rejects(() => weird.list(), error => error.code === 'bad-response')
})

test('pure helpers: text, snippet, ids, timestamps, sorting, upsert/remove and saved lookups', () => {
  assert.equal(I.normalizeNewlines('a\r\nb\rc'), 'a\nb\nc')
  assert.equal(I.countChars('😀😀'), 2)
  assert.equal(I.makeSnippet('  Hello   world\n again  '), 'Hello world again')
  const long = I.makeSnippet('x'.repeat(300))
  assert.equal(I.countChars(long), 160)
  assert.ok(long.endsWith('…'))
  assert.equal(I.makeSnippet('short', 10), 'short')

  assert.equal(I.shortSessionId('session-abcdef123456'), 'abcdef12')
  assert.equal(I.shortSessionId('session-abc'), 'abc')
  assert.equal(I.shortSessionId('plain-id-longer-than-eight'), 'plain-id')
  assert.equal(I.shortSessionId(''), '?')
  assert.equal(I.isoTime(0), '1970-01-01T00:00:00.000Z')
  assert.equal(typeof I.formatTimestamp(FIXED_NOW), 'string')
  assert.ok(I.formatTimestamp(FIXED_NOW).length > 0)

  const older = prompt('p_old', { createdAt: FIXED_NOW - 10 })
  const newer = prompt('p_new', { createdAt: FIXED_NOW + 10 })
  const tieB = prompt('p_bbb', { createdAt: FIXED_NOW })
  const tieA = prompt('p_aaa', { createdAt: FIXED_NOW })
  assert.deepEqual(I.sortPrompts([older, tieB, newer, tieA, null, { id: 1 }]).map(p => p.id), ['p_new', 'p_aaa', 'p_bbb', 'p_old'])

  const added = I.upsertPrompt([older], newer)
  assert.deepEqual(added.map(p => p.id), ['p_new', 'p_old'])
  const replaced = I.upsertPrompt(added, { ...older, title: 'Changed' })
  assert.equal(replaced.length, 2)
  assert.equal(replaced.find(p => p.id === 'p_old').title, 'Changed')
  assert.deepEqual(I.removePrompt(replaced, 'p_old').map(p => p.id), ['p_new'])

  const msgPrompt = prompt('p_msg', { source: { kind: 'message', sessionId: 'sess-1', messageId: 'msg-1' } })
  const blockPrompt = prompt('p_blk', { body: 'Line1\nLine2', source: { kind: 'block', sessionId: 'sess-2', lang: 'prompt' } })
  assert.equal(I.findSavedMessage([msgPrompt, blockPrompt], 'sess-1', 'msg-1').id, 'p_msg')
  assert.equal(I.findSavedMessage([msgPrompt], 'sess-1', 'msg-other'), null)
  assert.equal(I.hasSavedMessage([msgPrompt], 'sess-1', 'msg-1'), true)
  assert.equal(I.findSavedBlock([msgPrompt, blockPrompt], 'sess-2', 'Line1\r\nLine2').id, 'p_blk')
  assert.equal(I.findSavedBlock([msgPrompt, blockPrompt], 'other-session', 'Line1\nLine2'), null)
  assert.equal(I.findSavedBlock([msgPrompt, blockPrompt], 'sess-2', 'Line1'), null)
})

test('search matches title, body, source session id and message id case-insensitively', () => {
  const a = prompt('p_a', { title: 'Harbor Lights', body: 'Draft a status update', source: { kind: 'message', sessionId: 'session-Alpha', messageId: 'MSG-77' } })
  const b = prompt('p_b', { title: 'Tide log', body: 'Summarize the tide', source: { kind: 'block', sessionId: 'session-beta', lang: 'prompt' } })
  const list = [a, b]
  assert.equal(I.matchesQuery(a, '  HARBOR '), true)
  assert.equal(I.matchesQuery(a, 'status'), true)
  assert.equal(I.matchesQuery(a, 'session-alpha'), true)
  assert.equal(I.matchesQuery(a, 'msg-77'), true)
  assert.equal(I.matchesQuery(b, 'session-beta'), true)
  assert.equal(I.matchesQuery(b, 'harbor'), false)
  assert.equal(I.matchesQuery(b, ''), true)
  assert.deepEqual(I.filterPrompts(list, 'tide').map(p => p.id), ['p_b'])
  assert.deepEqual(I.filterPrompts(list, '   ').map(p => p.id), ['p_a', 'p_b'])
  assert.deepEqual(I.filterPrompts(list, 'zzz'), [])
  assert.deepEqual(I.filterPrompts(null, 'x'), [])
})

test('translation, tab definition and error-text mapping use the bundled dictionaries', () => {
  const tEn = I.makeT('en')
  const tZh = I.makeT('zh')
  assert.equal(tEn('tab.title'), 'Prompt Library')
  assert.equal(tZh('tab.title'), '提示词库')
  assert.equal(I.makeT('zh-CN')('save.tooltip'), '保存到提示词库')
  assert.equal(I.interpolate('{count} / {max}', { count: 3, max: 5 }), '3 / 5')
  assert.equal(I.interpolate('{missing} stays', {}), '{missing} stays')
  assert.equal(I.translateDict(I.en, 'nope.key'), 'nope.key')
  assert.equal(tEn('tabUi.insertLabel', { title: 'X' }), 'Use prompt: X')
  assert.equal(tEn('launcher.ariaLabel', { count: 3 }), 'Prompts (3 saved)')
  assert.equal(tZh('launcher.ariaLabel', { count: 3 }), '提示词（已保存 3 条）')
  assert.equal(tEn('save.savedPromptToast'), 'Saved prompt to Prompt Library')
  assert.equal(tEn('save.savedFullReplyToast'), 'Saved full reply to Prompt Library')

  const enDef = I.buildTabDefinition(tEn)
  assert.equal(enDef.id, 'dsh-prompt-library')
  assert.equal(enDef.kind, 'prompt-library')
  assert.equal(enDef.priority, 'extension')
  assert.equal(enDef.title(), 'Prompt Library')
  assert.equal(enDef.guide.length, 1)
  assert.equal(enDef.guide[0].id, 'prompt-library')
  assert.equal(enDef.guide[0].order, 40)
  assert.equal(enDef.guide[0].title(), 'Prompt Library')
  assert.equal(enDef.guide[0].description(), 'Saved prompts, ready to search and reuse in any chat.')
  const zhDef = I.buildTabDefinition(tZh)
  assert.equal(zhDef.title(), '提示词库')
  assert.equal(zhDef.guide[0].title(), '提示词库')

  assert.equal(I.saveErrorText({ code: 'message-not-found' }, tEn), 'That reply is no longer available to save.')
  assert.equal(I.saveErrorText({ code: 'limit-reached' }, tEn), 'Prompt Library is full. Delete a prompt before saving another.')
  assert.equal(I.saveErrorText({ code: 'store-corrupt' }, tEn), I.en['save.corrupt'])
  assert.equal(I.saveErrorText({ code: 'network' }, tEn), I.en['save.offline'])
  assert.equal(I.saveErrorText({ code: 'unknown' }, tEn), I.en['save.failed'])
  assert.equal(I.actionErrorText({ code: 'duplicate' }, tEn, 'tabUi.saveFailed'), I.en['tabUi.duplicate'])
  assert.equal(I.actionErrorText({ code: 'body-too-long' }, tEn, 'tabUi.saveFailed', { count: 90, max: 50 }), 'This prompt is too long (90 / 50).')
  assert.equal(I.actionErrorText({ code: 'prompt-not-found' }, tEn, 'tabUi.deleteFailed'), I.en['tabUi.notFound'])
  assert.equal(I.actionErrorText({ code: 'store-corrupt' }, tEn, 'tabUi.deleteFailed'), I.en['tabUi.corruptBody'])
  assert.equal(I.actionErrorText({}, tEn, 'tabUi.regenerateFailed'), I.en['tabUi.regenerateFailed'])
})

test('apply() registers locale, sidebar tab type/body, action/fence and composer launcher slots with the contract ids', async () => {
  const effects = []
  const locales = []
  const tabs = []
  const slots = []
  const injected = []
  const ctx = {
    effect(fn, label) {
      const dispose = fn()
      effects.push({ dispose, label })
      return dispose
    },
    locale: {
      register(ns, dicts) { locales.push({ ns, dicts }); return () => { locales.registered = false } },
      bind(ns) { return (key, params) => I.translateDict(I.en, key, params) },
    },
    sidebarRightTabs: { register(def) { tabs.push(def); return () => { tabs.disposed = true } } },
    slots: {
      inject(name, fn) { injected.push(name); return fn() },
      register(def, component) { slots.push({ def, component }); return () => { def.disposed = true } },
    },
    sessions: {}, conversation: {},
  }
  api.apply(ctx)
  try {
    assert.deepEqual(locales.map(item => item.ns), ['dsh-prompt-library'])
    assert.equal(locales[0].dicts.en, I.en)
    assert.equal(locales[0].dicts.zh, I.zh)
    assert.equal(tabs.length, 1)
    assert.equal(tabs[0].id, 'dsh-prompt-library')
    assert.equal(tabs[0].kind, 'prompt-library')
    assert.equal(tabs[0].priority, 'extension')
    assert.equal(tabs[0].title(), 'Prompt Library')
    assert.equal(tabs[0].guide[0].title(), 'Prompt Library')
    assert.match(tabs[0].guide[0].description(), /Saved prompts/)

    assert.deepEqual(injected, [
      'conversation.chat.assistant-actions',
      'conversation.chat.markdown.fence',
      'sidebar.right.pane.tab',
      'conversation.input.right',
    ])
    assert.equal(slots.length, 4)
    const [action, fence, tab, launcher] = slots
    assert.equal(action.def.name, 'conversation.chat.assistant-actions')
    assert.equal(action.def.id, 'save-prompt')
    assert.equal(action.def.order, 30)
    assert.equal(action.def.locale, 'dsh-prompt-library')
    assert.equal(action.component, I.SavePromptAction)
    assert.equal(fence.def.name, 'conversation.chat.markdown.fence')
    assert.equal(fence.def.key, 'prompt')
    assert.equal(fence.def.id, 'dsh-prompt-library/fence')
    assert.equal(fence.def.order, 10)
    assert.equal(fence.def.locale, 'dsh-prompt-library')
    assert.equal(fence.component, I.PromptFenceLayer)
    assert.equal(tab.def.name, 'sidebar.right.pane.tab')
    assert.equal(tab.def.key, 'dsh-prompt-library')
    assert.equal(tab.def.locale, 'dsh-prompt-library')
    assert.equal(tab.component, I.PromptLibraryTab)
    assert.equal(launcher.def.name, 'conversation.input.right')
    assert.equal(launcher.def.order, 900)
    assert.equal(launcher.def.locale, 'dsh-prompt-library')
    assert.equal(typeof launcher.def.inject, 'function')
    assert.deepEqual(launcher.def.inject('session-launch'), { plSessionId: 'session-launch' })
    assert.equal(launcher.component, I.PromptLibraryLauncher)

    // CSS injection in a DOM-less environment is a safe no-op; injected styles are tagged in source.
    for (const effect of effects) {
      if (typeof effect.dispose === 'function') effect.dispose()
    }
  } finally {
    for (const effect of effects) {
      if (typeof effect.dispose === 'function') {
        try { effect.dispose() } catch { /* already disposed */ }
      }
    }
  }
})

function makeFetchStoreClient(initialPrompts = []) {
  const calls = { list: 0, createMessage: [], createBlock: [], add: [], update: [], remove: [], regenerate: [] }
  const handlers = {
    list: async () => ({ ok: true, version: 1, prompts: initialPrompts, count: initialPrompts.length, limits: { maxPrompts: 50, maxBodyChars: 500, maxTitleChars: 60 } }),
    createMessage: async () => { throw new Error('not configured') },
    createBlock: async () => { throw new Error('not configured') },
    add: async () => { throw new Error('not configured') },
    update: async () => { throw new Error('not configured') },
    remove: async () => { throw new Error('not configured') },
    regenerate: async () => { throw new Error('not configured') },
  }
  const listImpl = { current: handlers.list }
  const fakeApi = {
    list() { calls.list += 1; return listImpl.current() },
    createMessage(ids) { calls.createMessage.push(ids); return handlers.createMessage(ids) },
    createBlock(input) { calls.createBlock.push(input); return handlers.createBlock(input) },
    add(body) { calls.add.push(body); return handlers.add(body) },
    update(id, changes) { calls.update.push({ id, changes }); return handlers.update(id, changes) },
    remove(id) { calls.remove.push(id); return handlers.remove(id) },
    regenerate(id) { calls.regenerate.push(id); return handlers.regenerate(id) },
  }
  return { calls, handlers, fakeApi, listImpl }
}

function makeFakeTimers() {
  let nextId = 1
  const pending = new Map()
  return {
    pending,
    setTimeoutImpl(fn, ms) { const id = nextId++; pending.set(id, { fn, ms }); return id },
    clearTimeoutImpl(id) { pending.delete(id) },
    runAll() { const items = [...pending.values()]; pending.clear(); for (const item of items) item.fn() },
  }
}

test('client store: first subscribe triggers one load; state carries sorted prompts, limits and count', async () => {
  const older = prompt('p_old', { createdAt: FIXED_NOW - 5 })
  const newer = prompt('p_new', { createdAt: FIXED_NOW + 5 })
  const { fakeApi, calls } = makeFetchStoreClient([older, newer])
  const timers = makeFakeTimers()
  const store = I.createPromptStore({ api: fakeApi, setTimeoutImpl: timers.setTimeoutImpl, clearTimeoutImpl: timers.clearTimeoutImpl })
  assert.equal(store.getState().status, 'idle')
  assert.equal(store.isStarted(), false)
  let notifications = 0
  const off1 = store.subscribe(() => { notifications += 1 })
  assert.equal(store.isStarted(), true)
  assert.equal(store.getState().status, 'loading')
  const off2 = store.subscribe(() => { notifications += 1 })
  await flush()
  assert.equal(calls.list, 1, 'two subscribers share the single initial load')
  const state = store.getState()
  assert.equal(state.status, 'ready')
  assert.deepEqual(state.prompts.map(p => p.id), ['p_new', 'p_old'])
  assert.equal(state.count, 2)
  assert.equal(state.error, null)
  assert.equal(state.corrupt, false)
  assert.deepEqual(state.limits, { maxPrompts: 50, maxBodyChars: 500, maxTitleChars: 60 })
  assert.ok(notifications >= 2)
  off1(); off2()
  store.dispose()
})

test('client store: saveMessage dedupes in flight, short-circuits already-saved replies and upserts on success', async () => {
  const { fakeApi, calls, handlers } = makeFetchStoreClient()
  const timers = makeFakeTimers()
  const store = I.createPromptStore({ api: fakeApi, setTimeoutImpl: timers.setTimeoutImpl, clearTimeoutImpl: timers.clearTimeoutImpl })
  const unsub = store.subscribe(() => {})
  await flush()
  const firstGate = deferred()
  handlers.createMessage = () => firstGate.promise
  const p1 = store.saveMessage('session-1', 'message-1')
  assert.equal(store.getState().pendingKeys['m:session-1:message-1'], true)
  const p2 = store.saveMessage('session-1', 'message-1')
  assert.equal(calls.createMessage.length, 1, 'second click while in flight shares the first request')
  assert.equal(p1, p2)
  const savedPrompt = prompt('p_saved', { titleState: 'pending', source: { kind: 'message', sessionId: 'session-1', messageId: 'message-1' } })
  firstGate.resolve({ ok: true, created: true, deduped: false, savedAs: 'prompt', prompt: savedPrompt })
  const [r1, r2] = await Promise.all([p1, p2])
  assert.deepEqual(r1, { ok: true, prompt: savedPrompt, created: true, deduped: false, savedAs: 'prompt' })
  assert.equal(r2, r1)
  assert.equal(Object.prototype.hasOwnProperty.call(store.getState().prompts[0], 'savedAs'), false, 'savedAs is never persisted in a record')
  assert.equal(store.getState().prompts.length, 1)
  assert.equal(store.getState().pendingKeys['m:session-1:message-1'], undefined)
  assert.equal(store.getState().count, 1)

  const third = await store.saveMessage('session-1', 'message-1')
  assert.equal(calls.createMessage.length, 1, 'already-saved reply never re-posts')
  assert.equal(third.alreadySaved, true)
  assert.equal(third.deduped, true)
  assert.equal(third.created, false)
  assert.equal(third.prompt.id, 'p_saved')
  assert.equal(third.savedAs, 'full-reply')

  // deduped server response is still treated as success and upserts the existing record
  handlers.createMessage = async () => ({ ok: true, created: false, deduped: true, savedAs: 'prompt', prompt: prompt('p_other', { body: 'Dup', source: { kind: 'message', sessionId: 's2', messageId: 'm2' } }) })
  const deduped = await store.saveMessage('s2', 'm2')
  assert.equal(deduped.deduped, true)
  assert.equal(deduped.created, false)
  assert.equal(deduped.savedAs, 'prompt')
  assert.equal(store.getState().prompts.some(p => p.id === 'p_other'), true)

  // a legacy host response without savedAs defaults to full-reply; savedAs never leaks into the stored record
  handlers.createMessage = async () => ({
    ok: true,
    created: true,
    deduped: false,
    prompt: { ...prompt('p_legacy', { source: { kind: 'message', sessionId: 's-legacy', messageId: 'm-legacy' } }), savedAs: 'prompt' },
  })
  const legacy = await store.saveMessage('s-legacy', 'm-legacy')
  assert.equal(legacy.savedAs, 'full-reply')
  assert.equal(Object.prototype.hasOwnProperty.call(legacy.prompt, 'savedAs'), false)
  assert.equal(Object.prototype.hasOwnProperty.call(store.getState().prompts.find(p => p.id === 'p_legacy'), 'savedAs'), false)

  // failure clears the in-flight marker and leaves existing prompts intact
  handlers.createMessage = async () => { const error = new Error('Prompt Library is full (50 prompts).'); error.code = 'limit-reached'; error.status = 409; throw error }
  await assert.rejects(() => store.saveMessage('s3', 'm3'), error => error.code === 'limit-reached' && error.status === 409)
  assert.equal(store.getState().pendingKeys['m:s3:m3'], undefined)
  assert.equal(store.getState().prompts.some(p => p.id === 'p_other'), true)
  unsub(); store.dispose()
})

test('client store: saveBlock dedupes on normalized code and upserts block prompts', async () => {
  const { fakeApi, calls, handlers } = makeFetchStoreClient()
  const timers = makeFakeTimers()
  const store = I.createPromptStore({ api: fakeApi, setTimeoutImpl: timers.setTimeoutImpl, clearTimeoutImpl: timers.clearTimeoutImpl })
  store.subscribe(() => {})
  await flush()
  const gate = deferred()
  handlers.createBlock = () => gate.promise
  const p1 = store.saveBlock('session-b', 'prompt', 'Line1\r\nLine2')
  assert.equal(store.getState().pendingKeys['b:session-b:Line1\nLine2'], true)
  const p2 = store.saveBlock('session-b', 'prompt', 'Line1\nLine2')
  assert.equal(p1, p2)
  assert.equal(calls.createBlock.length, 1)
  assert.equal(calls.createBlock[0].sessionId, 'session-b')
  assert.equal(calls.createBlock[0].lang, 'prompt')
  const blockPrompt = prompt('p_block', { body: 'Line1\nLine2', source: { kind: 'block', sessionId: 'session-b', lang: 'prompt' } })
  gate.resolve({ ok: true, created: true, deduped: false, savedAs: 'prompt', prompt: blockPrompt })
  const result = await p1
  assert.equal(result.prompt.id, 'p_block')
  assert.equal(result.savedAs, 'prompt')
  assert.equal(store.getState().prompts.some(p => p.id === 'p_block'), true)
  const again = await store.saveBlock('session-b', 'prompt', 'Line1\r\nLine2')
  assert.equal(again.alreadySaved, true)
  assert.equal(again.savedAs, 'prompt')
  assert.equal(calls.createBlock.length, 1)

  // legacy block response without savedAs still reports prompt
  handlers.createBlock = async () => ({ ok: true, created: true, deduped: false, prompt: blockPrompt })
  // fresh store so the existing block lookup does not short-circuit
  const second = I.createPromptStore({ api: fakeApi, setTimeoutImpl: timers.setTimeoutImpl, clearTimeoutImpl: timers.clearTimeoutImpl })
  second.subscribe(() => {})
  await flush()
  const legacy = await second.saveBlock('session-b', 'prompt', 'Other block')
  assert.equal(legacy.savedAs, 'prompt')
  second.dispose()
  store.dispose()
})

test('client store: addPrompt dedupes in flight by normalized body, upserts source-null prompts, polls titles and propagates errors', async () => {
  const { fakeApi, calls, handlers, listImpl } = makeFetchStoreClient()
  const timers = makeFakeTimers()
  const store = I.createPromptStore({ api: fakeApi, setTimeoutImpl: timers.setTimeoutImpl, clearTimeoutImpl: timers.clearTimeoutImpl, pollIntervalMs: 25 })
  store.subscribe(() => {})
  await flush()
  const gate = deferred()
  handlers.add = () => gate.promise
  const p1 = store.addPrompt('Line1\r\nLine2')
  assert.equal(store.getState().pendingKeys['add:Line1\nLine2'], true)
  const p2 = store.addPrompt('Line1\nLine2')
  assert.equal(p1, p2, 'same normalized body shares the in-flight promise')
  assert.equal(calls.add.length, 1)
  assert.equal(calls.add[0], 'Line1\r\nLine2', 'the typed draft is sent as the body')
  const manual = prompt('p_manual', { body: 'Line1\nLine2', titleState: 'pending', titleSource: undefined, titledAt: undefined, source: null })
  gate.resolve({ ok: true, created: true, deduped: false, savedAs: 'prompt', prompt: { ...manual, savedAs: 'full-reply' } })
  const [r1, r2] = await Promise.all([p1, p2])
  assert.equal(r1, r2)
  assert.equal(r1.savedAs, 'prompt')
  assert.equal(r1.created, true)
  assert.equal(r1.deduped, false)
  assert.equal(Object.prototype.hasOwnProperty.call(r1.prompt, 'savedAs'), false)
  assert.equal(r1.prompt.source, null)
  assert.equal(store.getState().pendingKeys['add:Line1\nLine2'], undefined)
  assert.equal(store.getState().count, 1)
  assert.equal(Object.prototype.hasOwnProperty.call(store.getState().prompts[0], 'savedAs'), false)
  assert.equal(timers.pending.size, 1, 'a pending manual prompt schedules title polling')
  assert.equal([...timers.pending.values()][0].ms, 25)
  listImpl.current = async () => ({ ok: true, prompts: [{ ...manual, titleState: 'ready', title: 'Manual title' }], limits: store.getState().limits })
  timers.runAll()
  await flush()
  assert.equal(store.getState().prompts[0].title, 'Manual title')
  assert.equal(timers.pending.size, 0)

  // duplicate is propagated with its code/existingId and leaves the pending key clean
  handlers.add = async () => {
    const error = new Error('That prompt already exists in the library.')
    error.code = 'duplicate'
    error.status = 409
    error.existingId = 'p_existing'
    throw error
  }
  await assert.rejects(() => store.addPrompt('Duplicate body'), error => (
    error.code === 'duplicate' && error.status === 409 && error.existingId === 'p_existing'
  ))
  assert.equal(store.getState().pendingKeys['add:Duplicate body'], undefined)
  assert.equal(store.getState().prompts.length, 1, 'a rejected duplicate does not alter the list')

  // corrupt store error propagates and flips corrupt state
  handlers.add = async () => {
    const error = new Error('Prompt Library storage is damaged and was not modified: invalid JSON')
    error.code = 'store-corrupt'
    error.status = 409
    throw error
  }
  await assert.rejects(() => store.addPrompt('Another body'), error => error.code === 'store-corrupt')
  assert.equal(store.getState().corrupt, true)
  assert.equal(store.getState().pendingKeys['add:Another body'], undefined)
  store.dispose()
})

test('client store: edit/regenerate/delete track pending keys, upsert results and reject cleanly', async () => {
  const p1 = prompt('p_1', { titleState: 'pending', titleSource: undefined, titledAt: undefined, createdAt: FIXED_NOW - 1 })
  const p2 = prompt('p_2')
  const { fakeApi, calls, handlers, listImpl } = makeFetchStoreClient([p1, p2])
  const timers = makeFakeTimers()
  const store = I.createPromptStore({ api: fakeApi, setTimeoutImpl: timers.setTimeoutImpl, clearTimeoutImpl: timers.clearTimeoutImpl, pollIntervalMs: 25 })
  store.subscribe(() => {})
  await flush()

  const editGate = deferred()
  handlers.update = () => editGate.promise
  const editing = store.editPrompt('p_2', 'New body')
  assert.equal(store.getState().pendingKeys['edit:p_2'], true)
  const edited = { ...p2, body: 'New body', titleState: 'pending', titleSource: undefined, titledAt: undefined }
  editGate.resolve({ ok: true, prompt: edited })
  assert.equal(await editing, edited)
  assert.equal(store.getState().pendingKeys['edit:p_2'], undefined)
  assert.equal(store.getState().prompts.find(p => p.id === 'p_2').body, 'New body')
  assert.equal(store.getState().prompts.find(p => p.id === 'p_2').titleState, 'pending')
  assert.deepEqual(calls.update.at(-1), { id: 'p_2', changes: { body: 'New body' } }, 'string edits stay body-only')

  // Object edits carry title changes and/or a body change to the same PATCH operation.
  const titleGate = deferred()
  handlers.update = () => titleGate.promise
  const titleEditing = store.editPrompt('p_2', { title: 'My title' })
  assert.equal(store.getState().pendingKeys['edit:p_2'], true)
  titleGate.resolve({ ok: true, prompt: { ...p2, title: 'My title', titleSource: 'user', titledAt: FIXED_NOW + 1 } })
  const titleEdited = await titleEditing
  assert.equal(titleEdited.title, 'My title')
  assert.equal(titleEdited.titleSource, 'user')
  assert.equal(store.getState().prompts.find(p => p.id === 'p_2').title, 'My title')
  assert.equal(store.getState().pendingKeys['edit:p_2'], undefined)
  assert.deepEqual(calls.update.at(-1), { id: 'p_2', changes: { title: 'My title' } })

  // failure path keeps state and clears pending key
  handlers.update = async () => { const error = new Error('That prompt already exists in the library.'); error.code = 'duplicate'; error.existingId = 'p_1'; throw error }
  await assert.rejects(() => store.editPrompt('p_2', 'Dup'), error => error.code === 'duplicate' && error.existingId === 'p_1')
  assert.equal(store.getState().pendingKeys['edit:p_2'], undefined)

  const regenGate = deferred()
  handlers.regenerate = () => regenGate.promise
  const regen = store.regenerateTitle('p_2')
  assert.equal(store.getState().pendingKeys['title:p_2'], true)
  const regenPrompt = { ...p2, titleState: 'pending', titleSource: undefined, titledAt: undefined, updatedAt: FIXED_NOW + 100 }
  regenGate.resolve({ ok: true, prompt: regenPrompt })
  assert.equal((await regen).titleState, 'pending')
  assert.equal(store.getState().pendingKeys['title:p_2'], undefined)
  assert.equal(timers.pending.size, 1, 'pending prompt schedules polling')
  assert.equal([...timers.pending.values()][0].ms, 25)
  // stop the poll chain for this test (both prompts come back ready)
  listImpl.current = async () => ({
    ok: true,
    prompts: [
      { ...p1, titleState: 'ready', titleSource: 'auxiliary', titledAt: FIXED_NOW, title: 'Named P1' },
      { ...p2, titleState: 'ready', title: 'Named' },
    ],
    limits: store.getState().limits,
  })
  timers.runAll()
  await flush()
  assert.equal(timers.pending.size, 0)

  const deleteGate = deferred()
  handlers.remove = () => deleteGate.promise
  const removing = store.deletePrompt('p_2')
  assert.equal(store.getState().pendingKeys['delete:p_2'], true)
  deleteGate.resolve({ ok: true, id: 'p_2' })
  assert.deepEqual(await removing, { ok: true, id: 'p_2' })
  assert.equal(store.getState().prompts.some(p => p.id === 'p_2'), false)
  assert.equal(store.getState().count, 1)

  handlers.remove = async () => { const error = new Error('nope'); error.code = 'network'; throw error }
  await assert.rejects(() => store.deletePrompt('p_1'))
  assert.equal(store.getState().prompts.some(p => p.id === 'p_1'), true, 'failed delete keeps the card')
  store.dispose()
})

test('client store: polls only while prompts are pending and stops on corrupt/ready/dispose', async () => {
  const pending = prompt('p_pending', { titleState: 'pending', titleSource: undefined, titledAt: undefined })
  const { fakeApi, calls, listImpl } = makeFetchStoreClient([pending])
  const timers = makeFakeTimers()
  const store = I.createPromptStore({ api: fakeApi, setTimeoutImpl: timers.setTimeoutImpl, clearTimeoutImpl: timers.clearTimeoutImpl, pollIntervalMs: 30 })
  store.subscribe(() => {})
  await flush()
  assert.equal(timers.pending.size, 1, 'load with a pending prompt schedules one poll')
  assert.equal([...timers.pending.values()][0].ms, 30)

  timers.runAll()
  await flush()
  assert.equal(calls.list, 2, 'poll re-fetches the list')
  assert.equal(timers.pending.size, 1, 'still pending -> another poll is scheduled')

  listImpl.current = async () => ({ ok: true, prompts: [{ ...pending, titleState: 'ready', titleSource: 'auxiliary', titledAt: FIXED_NOW, title: 'Named' }], limits: store.getState().limits })
  timers.runAll()
  await flush()
  assert.equal(calls.list, 3)
  assert.equal(timers.pending.size, 0, 'no pending prompts -> polling stops')
  assert.equal(store.getState().prompts[0].titleState, 'ready')
  assert.equal(store.getState().prompts[0].title, 'Named')

  // corrupt poll response stops polling and flips corrupt
  store.dispose()
  const second = I.createPromptStore({ api: fakeApi, setTimeoutImpl: timers.setTimeoutImpl, clearTimeoutImpl: timers.clearTimeoutImpl, pollIntervalMs: 30 })
  const corrupt = new Error('Prompt Library storage is damaged and was not modified: invalid JSON')
  corrupt.code = 'store-corrupt'
  corrupt.status = 409
  listImpl.current = async () => ({ ok: true, prompts: [pending], limits: { maxPrompts: 50, maxBodyChars: 500, maxTitleChars: 60 } })
  second.subscribe(() => {})
  await flush()
  assert.equal(timers.pending.size, 1)
  listImpl.current = async () => { throw corrupt }
  timers.runAll()
  await flush()
  assert.equal(second.getState().corrupt, true)
  assert.equal(second.getState().status, 'error')
  assert.equal(second.getState().code, 'store-corrupt')
  assert.equal(timers.pending.size, 0, 'corrupt store stops polling')

  // dispose clears a scheduled poll
  listImpl.current = async () => ({ ok: true, prompts: [pending], limits: { maxPrompts: 50, maxBodyChars: 500, maxTitleChars: 60 } })
  const third = I.createPromptStore({ api: fakeApi, setTimeoutImpl: timers.setTimeoutImpl, clearTimeoutImpl: timers.clearTimeoutImpl, pollIntervalMs: 30 })
  third.subscribe(() => {})
  await flush()
  assert.equal(timers.pending.size, 1)
  third.dispose()
  assert.equal(timers.pending.size, 0)
})

test('client store: load errors, corrupt-store state and silent refresh semantics', async () => {
  const { fakeApi, calls, listImpl } = makeFetchStoreClient()
  const timers = makeFakeTimers()
  listImpl.current = async () => { throw Object.assign(new Error('server hiccup'), { code: 'bad-response', status: 500 }) }
  const store = I.createPromptStore({ api: fakeApi, setTimeoutImpl: timers.setTimeoutImpl, clearTimeoutImpl: timers.clearTimeoutImpl })
  store.subscribe(() => {})
  await flush()
  assert.equal(store.getState().status, 'error')
  assert.equal(store.getState().error, 'server hiccup')
  assert.equal(store.getState().code, 'bad-response')
  assert.equal(store.getState().corrupt, false)

  // retry through refresh succeeds and clears error
  listImpl.current = async () => ({ ok: true, prompts: [prompt('p_1')], limits: { maxPrompts: 5, maxBodyChars: 100, maxTitleChars: 30 } })
  await store.refresh()
  assert.equal(store.getState().status, 'ready')
  assert.equal(store.getState().error, null)
  assert.equal(store.getState().count, 1)
  assert.deepEqual(store.getState().limits, { maxPrompts: 5, maxBodyChars: 100, maxTitleChars: 30 })

  // silent refresh failure keeps the current list
  listImpl.current = async () => { throw new Error('temporary outage') }
  await store.refresh({ silent: true })
  assert.equal(store.getState().status, 'ready')
  assert.deepEqual(store.getState().prompts.map(p => p.id), ['p_1'])
  assert.equal(store.getState().error, null)
  assert.equal(store.getState().refreshing, false)
  assert.ok(calls.list >= 3)

  // corrupt on a fresh store
  const corrupt = Object.assign(new Error('Prompt Library storage is damaged and was not modified: invalid JSON'), { code: 'store-corrupt', status: 409 })
  listImpl.current = async () => { throw corrupt }
  const second = I.createPromptStore({ api: fakeApi, setTimeoutImpl: timers.setTimeoutImpl, clearTimeoutImpl: timers.clearTimeoutImpl })
  second.subscribe(() => {})
  await flush()
  assert.equal(second.getState().corrupt, true)
  assert.equal(second.getState().code, 'store-corrupt')
  assert.match(second.getState().error, /storage is damaged/)
  store.dispose(); second.dispose()
})

test('insertPrompt uses captureInsertion/insertText without submit and focuses the composer', async () => {
  const calls = { scope: [], capture: 0, insert: [], focus: 0, bail: [], clipboard: [], submit: 0 }
  const span = { start: 3, end: 5, draftRev: 9 }
  const scope = { bail(name, request) { calls.bail.push({ name, request }); return false } }
  const input = {
    actions: {
      captureInsertion() { calls.capture += 1; return span },
      insertText(text, capturedSpan) { calls.insert.push({ text, span: capturedSpan }); return true },
      submit() { calls.submit += 1 },
    },
    focus() { calls.focus += 1 },
  }
  const ctx = {
    sessions: { scope(id) { calls.scope.push(id); return scope } },
    conversation: { input: { for(scopeArg) { assert.equal(scopeArg, scope); return input } } },
  }
  const clipboard = { writeText: async text => { calls.clipboard.push(text) } }
  const result = await I.insertPrompt(ctx, 'session-x', 'Inserted body', { clipboard })
  assert.deepEqual(result, { ok: true, method: 'composer' })
  assert.deepEqual(calls.scope, ['session-x'])
  assert.equal(calls.capture, 1)
  assert.deepEqual(calls.insert, [{ text: 'Inserted body', span }])
  assert.equal(calls.focus, 1)
  assert.equal(calls.submit, 0, 'submit is never called')
  assert.equal(calls.bail.length, 0)
  assert.equal(calls.clipboard.length, 0)
})

test('insertPrompt falls back to scope.bail, then clipboard, and reports clipboard failure', async () => {
  const body = 'Fallback body'
  const makeScope = () => {
    const calls = { bail: [] }
    return {
      calls,
      scope: { bail(name, request) { calls.bail.push({ name, request }); return calls.bailResult === true } },
    }
  }
  const snapshotInput = { state: { getSnapshot: () => ({ draft: 'hello', draftRev: 4 }) }, actions: { captureInsertion: () => null, insertText: () => false, submit() { throw new Error('must not submit') } }, focus() {} }

  // insertText returns false -> scope.bail with the snapshot-derived span succeeds
  {
    const s = makeScope(); s.calls.bailResult = true
    const ctx = { sessions: { scope: () => s.scope }, conversation: { input: { for: () => snapshotInput } } }
    const result = await I.insertPrompt(ctx, 'sess', body, { clipboard: { writeText: async () => {} } })
    assert.deepEqual(result, { ok: true, method: 'command' })
    assert.equal(s.calls.bail.length, 1)
    assert.equal(s.calls.bail[0].name, 'slash/input-insert-text')
    assert.deepEqual(s.calls.bail[0].request, { text: body, span: { start: 5, end: 5, draftRev: 4 } })
  }
  // bail returns false -> clipboard fallback works
  {
    const s = makeScope()
    const copied = []
    const ctx = { sessions: { scope: () => s.scope }, conversation: { input: { for: () => snapshotInput } } }
    const result = await I.insertPrompt(ctx, 'sess', body, { clipboard: { writeText: async text => { copied.push(text) } } })
    assert.deepEqual(result, { ok: true, method: 'clipboard' })
    assert.deepEqual(copied, [body])
    assert.equal(s.calls.bail.length, 1)
  }
  // bail throws -> clipboard fallback
  {
    const scope = { bail() { throw new Error('scope gone') } }
    const ctx = { sessions: { scope: () => scope }, conversation: { input: { for: () => ({ actions: {} }) } } }
    const result = await I.insertPrompt(ctx, 'sess', body, { clipboard: { writeText: async () => {} } })
    assert.deepEqual(result, { ok: true, method: 'clipboard' })
  }
  // no ctx at all -> clipboard; missing clipboard or failing clipboard -> error result (never throws)
  const copied = []
  assert.deepEqual(await I.insertPrompt(null, 'sess', body, { clipboard: { writeText: async text => { copied.push(text) } } }), { ok: true, method: 'clipboard' })
  assert.deepEqual(copied, [body])
  assert.deepEqual(await I.insertPrompt(null, 'sess', body, { clipboard: null }), { ok: false, method: null, error: 'clipboard' })
  assert.deepEqual(await I.insertPrompt(null, 'sess', body, { clipboard: { writeText: async () => { throw new Error('denied') } } }), { ok: false, method: null, error: 'clipboard' })
})

test('static client source guards: editable title hooks, required data-pl hooks, reduced motion and theme tokens', async () => {
  // Every contract hook id placed as a literal in the client source.
  const requiredHooks = [
    'data-pl-save-button', 'data-pl-saved', 'data-pl-saved-as', 'data-pl-busy', 'data-pl-message-id', 'data-pl-toast',
    'data-pl-fence', 'data-pl-fence-save', 'data-pl-fence-saved', 'data-pl-fence-busy',
    'data-pl-tab', 'data-pl-search', 'data-pl-count', 'data-pl-card', 'data-pl-id', 'data-pl-title',
    'data-pl-title-pending', 'data-pl-title-fallback', 'data-pl-insert', 'data-pl-regenerate', 'data-pl-edit',
    'data-pl-delete', 'data-pl-confirm', 'data-pl-confirm-delete', 'data-pl-cancel-delete', 'data-pl-editor',
    'data-pl-edit-title', 'data-pl-title-char-count',
    'data-pl-save-edit', 'data-pl-cancel-edit', 'data-pl-tab-status', 'data-pl-corrupt', 'data-pl-empty',
    'data-pl-add', 'data-pl-add-empty', 'data-pl-add-form', 'data-pl-add-body', 'data-pl-add-save',
    'data-pl-add-cancel', 'data-pl-add-error', 'data-pl-add-count',
    'data-pl-launcher', 'data-pl-launcher-count', 'data-pl-dialog-backdrop', 'data-pl-dialog',
    'data-pl-dialog-close', 'data-pl-saved-as',
  ]
  for (const hook of requiredHooks) assert.ok(clientSource.includes(hook), `client.js must contain ${hook}`)
  // Titles are edited through one labelled text input inside the existing card editor.
  assert.match(clientSource, /'data-pl-edit-title': '1'[\s\S]*?'aria-label': t\('tabUi\.editingTitle'\)/)
  assert.doesNotMatch(clientSource, /<input\b/i)
  assert.deepEqual(I.en['tabUi.editingTitle'], 'Edit prompt title')
  assert.deepEqual(I.zh['tabUi.editingTitle'], '编辑提示词标题')
  // Search + title editor inputs; body editor + add textareas.
  assert.equal((clientSource.match(/h\('input'/g) ?? []).length, 2, 'search and title inputs only')
  assert.equal((clientSource.match(/h\('textarea'/g) ?? []).length, 2, 'body edit and add are the only textareas')
  assert.match(clientSource, /h\('textarea', \{\s*className: 'pl-textarea pl-add-textarea',\s*'data-pl-add-body': '1'/, 'the add textarea is body-only')
  assert.match(clientSource, /type: 'text',\s*className: 'pl-title-input',\s*'data-pl-edit-title': '1'/)
  assert.match(clientSource, /const ReactDOM = require\('react-dom'\)/)
  assert.match(clientSource, /ReactDOM\.createPortal\(backdrop, document\.body\)/)
  assert.match(clientSource, /role: 'dialog'/)
  assert.match(clientSource, /'aria-modal': 'true'/)
  // No modal/dialog or window.prompt usage.
  assert.doesNotMatch(clientSource, /window\.prompt\s*\(/)
  assert.doesNotMatch(clientSource, /showModal\s*\(|<dialog\b/)

  // Reduced motion + theme tokens + style tag keyed by plugin id.
  const css = I.CSS
  assert.match(css, /@media \(prefers-reduced-motion:\s*reduce\)/)
  assert.match(css, /animation:none!important/)
  assert.match(css, /transition:none!important/)
  assert.match(css, /--dsw-alias-label-tertiary/)
  assert.match(css, /--dsw-alias-interactive-bg-hover/)
  assert.match(css, /--dsw-alias-label-accent/)
  assert.match(css, /--dsw-alias-state-error-primary/)
  assert.match(css, /--dsh-content-font-delta/)
  assert.match(css, /\.pl-launcher\{/)
  assert.match(css, /\.pl-dialog-backdrop\{position:fixed;inset:0;/)
  assert.match(css, /\.pl-dialog\{/)
  assert.match(css, /\.pl-add-form\{/)
  assert.match(css, /\.pl-title-input\{/)
  assert.match(css, /\.pl-field-label\{/)
  assert.match(css, /--dsw-alias-bg-layer-1/)
  assert.match(css, /--dsw-alias-label-on-color/)
  assert.match(css, /@media \(max-width:640px\)/)
  assert.match(css, /\.pl-dialog-backdrop\{padding:0;align-items:flex-end\}/)
  assert.match(css, /\.pl-root \*,\.pl-action-wrap \*,\.pl-launcher-wrap \*,\.pl-dialog-backdrop,\.pl-dialog,\.pl-dialog \*/)
  assert.match(css, /@media \(prefers-reduced-motion:reduce\)/)
  assert.match(clientSource, /style\[data-dsh-plugin="\' \+ ID \+ \'"\]|data-dsh-plugin/)
  assert.match(clientSource, /document\.querySelector\(selector\)/)

  // Stylesheet is injected once through a style[data-dsh-plugin] tag and removed on dispose.
  const appended = []
  const fakeDocument = {
    head: { appendChild(tag) { appended.push(tag) } },
    querySelector: () => null,
    createElement(tag) { return { tag, attrs: {}, setAttribute(k, v) { this.attrs[k] = v }, remove() { this.removed = true } } },
  }
  const previousDocument = globalThis.document
  globalThis.document = fakeDocument
  try {
    const dispose = I.injectCss()
    assert.equal(appended.length, 1)
    assert.equal(appended[0].tag, 'style')
    assert.equal(appended[0].attrs['data-dsh-plugin'], 'dsh-prompt-library')
    assert.equal(appended[0].textContent, css)
    dispose()
    assert.equal(appended[0].removed, true)
  } finally {
    if (previousDocument === undefined) delete globalThis.document
    else globalThis.document = previousDocument
  }

  // The client never calls the session insert-text API with submit, and never sends reply text for message saves.
  assert.doesNotMatch(clientSource, /actions\.submit\b/)
  assert.match(clientSource, /captureInsertion\(\)/)
  assert.match(clientSource, /insertText\(/)
})

test('brand mark uses the supplied bookmark-sparkle artwork, fits its real bounds, and stays orange across surfaces', () => {
  assert.equal(
    I.BOOKMARK_PATH,
    'M20 12L20 20.9983C20 21.7895 19.1248 22.2673 18.4592 21.8395L12.8111 18.8514C12.317 18.5338 11.683 18.5338 11.1889 18.8514L5.5408 21.8395C4.8752 22.2673 4 21.7895 4 20.9983L4 5C4 3.3431 5.3431 2 7 2L10 2',
  )
  assert.equal(
    I.BOOKMARK_SPARKLES_PATH,
    'M17.5492 1.3739L18.1373 2.8648C18.3173 3.3213 18.6787 3.6827 19.1352 3.8627L20.6261 4.4508C20.8518 4.5397 21 4.7576 21 5C21 5.2424 20.8518 5.4603 20.6261 5.5492L19.1352 6.1373C18.6787 6.3173 18.3173 6.6787 18.1373 7.1352L17.5492 8.6261C17.4603 8.8518 17.2424 9 17 9C16.7576 9 16.5397 8.8518 16.4508 8.6261L15.8627 7.1352C15.6827 6.6787 15.3213 6.3173 14.8648 6.1373L13.3739 5.5492C13.1482 5.4603 13 5.2424 13 5C13 4.7576 13.1482 4.5397 13.3739 4.4508L14.8648 3.8627C15.3213 3.6827 15.6827 3.3213 15.8627 2.8648L16.4508 1.3739C16.5397 1.1482 16.7576 1 17 1C17.2424 1 17.4603 1.1482 17.5492 1.3739ZM10.3433 8.7337L10.7108 9.6655C10.8233 9.9508 11.0492 10.1767 11.3345 10.2892L12.2663 10.6567C12.4074 10.7123 12.5 10.8485 12.5 11C12.5 11.1515 12.4074 11.2877 12.2663 11.3433L11.3345 11.7108C11.0492 11.8233 10.8233 12.0492 10.7108 12.3345L10.3433 13.2663C10.2877 13.4074 10.1515 13.5 10 13.5C9.8485 13.5 9.7123 13.4074 9.6567 13.2663L9.2892 12.3345C9.1767 12.0492 8.9508 11.8233 8.6655 11.7108L7.7337 11.3433C7.5926 11.2877 7.5 11.1515 7.5 11C7.5 10.8485 7.5926 10.7123 7.7337 10.6567L8.6655 10.2892C8.9508 10.1767 9.1767 9.9508 9.2892 9.6655L9.6567 8.7337C9.7123 8.5926 9.8485 8.5 10 8.5C10.1515 8.5 10.2877 8.5926 10.3433 8.7337Z',
  )
  // Stroke-expanded artwork bounds x 3..21, y 1..23, centred in a square 23-unit canvas.
  assert.equal(I.BOOKMARK_VIEW_BOX, '0.5 0.5 23 23')

  const normal = I.BookmarkSparkleIcon({ size: 16 })
  assert.equal(normal.type, 'svg')
  assert.equal(normal.props.viewBox, '0.5 0.5 23 23')
  assert.equal(normal.props.width, 16)
  assert.equal(normal.props.height, 16)
  assert.match(normal.props.className, /pl-brand-mark/)
  const normalPaths = normal.props.children
  assert.equal(normalPaths.length, 2)
  assert.equal(normalPaths[0].props.d, I.BOOKMARK_PATH)
  assert.equal(normalPaths[0].props.fill, 'none')
  assert.equal(normalPaths[0].props.stroke, 'currentColor')
  assert.equal(normalPaths[0].props.strokeWidth, 2)
  assert.equal(normalPaths[0].props.strokeLinecap, 'round')
  assert.equal(normalPaths[0].props.strokeLinejoin, 'round')
  assert.equal(normalPaths[1].props.d, I.BOOKMARK_SPARKLES_PATH)
  assert.equal(normalPaths[1].props.fill, 'currentColor')
  assert.equal(normalPaths[1].props.stroke, 'none')

  // Saved and busy states keep the exact same artwork and only add state classes.
  const saved = I.BookmarkSparkleIcon({ saved: true, size: 16 })
  const busy = I.BookmarkSparkleIcon({ busy: true, size: 16 })
  assert.match(saved.props.className, /is-saved/)
  assert.match(busy.props.className, /is-busy/)
  for (const state of [saved, busy]) {
    assert.equal(state.props.viewBox, normal.props.viewBox)
    assert.deepEqual(state.props.children.map(path => path.props.d), normalPaths.map(path => path.props.d))
  }

  // One component backs the conversation action, fence pill, naming status,
  // sidebar/popup header, footer launcher, and empty-library artwork.
  assert.equal((clientSource.match(/h\(BookmarkSparkleIcon/g) ?? []).length, 6)
  assert.doesNotMatch(clientSource, /SparkleGlyph|pl-sparkle-glyph|pl-brand-sparkle/)
  assert.match(clientSource, /h\(BookmarkSparkleIcon, \{ className: 'pl-brand-logo', size: 18 \}\)/)
  assert.match(clientSource, /h\(BookmarkSparkleIcon, \{ className: 'pl-launcher-glyph', size: 15 \}\)/)
  assert.match(I.CSS, /\.pl-brand-mark\{color:#ea580c\}/)
  assert.match(I.CSS, /body\[data-ds-dark-theme\] \.pl-brand-mark\{color:#ff9a52\}/)
  assert.match(I.CSS, /\.pl-icon\.is-saved \.pl-bookmark-outline\{fill:currentColor;fill-opacity:\.2\}/)
  assert.match(I.CSS, /\.pl-launcher-glyph\{display:block;flex:none\}/)
  assert.doesNotMatch(I.CSS, /\.pl-launcher-glyph\{[^}]*color:/)
  assert.doesNotMatch(I.CSS, /\.pl-empty-art\{[^}]*--dsw-alias-label-accent/)
})
