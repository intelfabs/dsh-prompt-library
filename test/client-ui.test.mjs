import assert from 'node:assert/strict'
import test from 'node:test'
import { loadClientModule } from './helpers/client-loader.mjs'
import { deferred } from './helpers/fakes.mjs'
import { FIXED_NOW } from './helpers/fixtures.mjs'
import { findAll, find, makeEvent, serialize, settle, textOf } from './helpers/mini-react.mjs'

const { api, mount, emitWindow, code: clientSource, ReactDOM } = await loadClientModule()
const I = api.__internals
const tEn = I.defaultT

const pl = (id, overrides = {}) => ({
  id,
  body: `Body of ${id}`,
  bodyHash: 'a'.repeat(64),
  title: `Title ${id}`,
  titleState: 'ready',
  titleSource: 'auxiliary',
  createdAt: FIXED_NOW,
  updatedAt: FIXED_NOW,
  titledAt: FIXED_NOW,
  source: { kind: 'message', sessionId: 'session-1', messageId: `msg-${id}` },
  ...overrides,
})

function makeManualStore(initialState = {}, handlers = {}) {
  const initialPrompts = Array.isArray(initialState.prompts) ? initialState.prompts : []
  let state = {
    status: 'ready',
    prompts: [],
    limits: { maxPrompts: 500, maxBodyChars: 50000, maxTitleChars: 60 },
    count: initialPrompts.length,
    error: null,
    code: null,
    corrupt: false,
    refreshing: false,
    pendingKeys: {},
    ...initialState,
  }
  const listeners = new Set()
  const calls = { saveMessage: [], saveBlock: [], addPrompt: [], editPrompt: [], regenerateTitle: [], deletePrompt: [], refresh: [], subscribe: 0 }
  const store = {
    calls,
    getState: () => state,
    subscribe(fn) { calls.subscribe += 1; listeners.add(fn); return () => listeners.delete(fn) },
    setState(patch) {
      const next = typeof patch === 'function' ? patch(state) : patch
      state = { ...state, ...next }
      if (!('count' in next) && Array.isArray(state.prompts)) state.count = state.prompts.length
      for (const fn of [...listeners]) fn()
    },
    refresh(options) { calls.refresh.push({ silent: Boolean(options && options.silent) }); return Promise.resolve(state) },
    saveMessage(sessionId, messageId) {
      calls.saveMessage.push({ sessionId, messageId })
      if (!handlers.saveMessage) return Promise.reject(new Error('no saveMessage handler'))
      return handlers.saveMessage(sessionId, messageId, store)
    },
    saveBlock(sessionId, lang, code) {
      calls.saveBlock.push({ sessionId, lang, code })
      if (!handlers.saveBlock) return Promise.reject(new Error('no saveBlock handler'))
      return handlers.saveBlock(sessionId, lang, code, store)
    },
    addPrompt(body) {
      calls.addPrompt.push(body)
      if (!handlers.addPrompt) return Promise.reject(new Error('no addPrompt handler'))
      return handlers.addPrompt(body, store)
    },
    editPrompt(id, changes) {
      const patch = typeof changes === 'string' ? { body: changes } : (changes || {})
      calls.editPrompt.push({ id, ...patch })
      if (!handlers.editPrompt) return Promise.reject(new Error('no editPrompt handler'))
      return handlers.editPrompt(id, patch, store)
    },
    regenerateTitle(id) {
      calls.regenerateTitle.push(id)
      if (!handlers.regenerateTitle) return Promise.reject(new Error('no regenerateTitle handler'))
      return handlers.regenerateTitle(id, store)
    },
    deletePrompt(id) {
      calls.deletePrompt.push(id)
      if (!handlers.deletePrompt) return Promise.reject(new Error('no deletePrompt handler'))
      return handlers.deletePrompt(id, store)
    },
  }
  return store
}

const el = (tree, attr, value = '1') => find(tree, n => n.props && n.props[attr] === value)
const allEl = (tree, attr, value = '1') => findAll(tree, n => n.props && n.props[attr] === value)
const cardById = (tree, id) => find(tree, n => n.type === 'li' && n.props && n.props['data-pl-card'] === '1' && n.props['data-pl-id'] === id)
const cardIds = tree => allEl(tree, 'data-pl-card').map(n => n.props['data-pl-id'])

async function click(vnode, extra = {}) {
  const { event, calls } = makeEvent(extra)
  await vnode.props.onClick(event)
  await settle()
  return calls
}

async function change(vnode, value) {
  vnode.props.onChange({ target: { value } })
  await settle()
}

function installFakeDocument() {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'document')
  const body = { tagName: 'BODY', children: [] }
  const doc = {
    body,
    activeElement: null,
    addEventListener() {},
    removeEventListener() {},
    querySelector() { return null },
  }
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    writable: true,
    value: doc,
  })
  return {
    doc,
    body,
    restore() {
      if (previous === undefined) delete globalThis.document
      else Object.defineProperty(globalThis, 'document', previous)
    },
  }
}

/* ------------------------------------------------------------- save action -- */

test('SavePromptAction: one click saves immediately, shows saving/saved states, toast and no form', async () => {
  const gate = deferred()
  const saved = pl('p_00000001-0000-4000-8000-000000000001', {
    titleState: 'pending', titleSource: undefined, titledAt: undefined,
    source: { kind: 'message', sessionId: 'session-1', messageId: 'message-1' },
  })
  const store = makeManualStore({ prompts: [] }, {
    saveMessage: async (sessionId, messageId, s) => {
      const result = await gate.promise
      s.setState({ prompts: [result.prompt] })
      return result
    },
  })
  const inst = mount(I.SavePromptAction, { sessionId: 'session-1', messageId: 'message-1', store, t: tEn })
  try {
    let button = el(inst.tree, 'data-pl-save-button')
    assert.ok(button, 'save button exists')
    assert.equal(button.props.type, 'button')
    assert.equal(button.props['data-pl-saved'], '0')
    assert.equal(button.props['data-pl-busy'], '0')
    assert.equal(button.props['data-pl-message-id'], 'message-1')
    assert.equal(button.props['data-pl-saved-as'], undefined, 'no savedAs before a save happens')
    assert.equal(button.props['aria-label'], 'Save to Prompt Library')
    assert.equal(button.props.title, 'Save to Prompt Library')
    assert.equal(button.props['aria-busy'], undefined)
    assert.equal(button.props['aria-disabled'], undefined)
    assert.ok(find(inst.tree, n => n.type === 'svg'), 'bookmark/sparkle glyph is rendered')
    assert.doesNotMatch(serialize(inst.tree), /<input|<textarea|<form|<dialog/, 'no modal/form/title field')

    const clickCalls = await click(button)
    assert.equal(clickCalls.stopPropagation, 1)
    assert.equal(store.calls.saveMessage.length, 1)
    assert.deepEqual(store.calls.saveMessage[0], { sessionId: 'session-1', messageId: 'message-1' })

    button = el(inst.tree, 'data-pl-save-button')
    assert.equal(button.props['data-pl-busy'], '1')
    assert.equal(button.props['aria-busy'], 'true')
    assert.equal(button.props['aria-label'], 'Saving…')
    await click(button)
    assert.equal(store.calls.saveMessage.length, 1, 'clicks while busy are ignored')

    gate.resolve({ ok: true, created: true, deduped: false, savedAs: 'prompt', prompt: saved })
    await settle(); await settle()
    button = el(inst.tree, 'data-pl-save-button')
    assert.equal(button.props['data-pl-saved'], '1')
    assert.equal(button.props['data-pl-busy'], '0')
    assert.equal(button.props['data-pl-saved-as'], 'prompt')
    assert.equal(button.props['aria-label'], 'Saved to Prompt Library')
    assert.equal(button.props['aria-disabled'], 'true')
    assert.equal(button.props['aria-busy'], undefined)
    const toast = el(inst.tree, 'data-pl-toast')
    assert.ok(toast, 'success toast is rendered')
    assert.equal(toast.props.role, 'status')
    assert.equal(toast.props['data-pl-saved-as'], 'prompt')
    assert.equal(textOf(toast), 'Saved prompt to Prompt Library')
    await click(button)
    assert.equal(store.calls.saveMessage.length, 1, 'saved button is a no-op')
    assert.doesNotMatch(serialize(inst.tree), /<input|<textarea/, 'still no inputs after saving')
  } finally {
    inst.unmount()
  }
})

test('SavePromptAction: saved state survives reload from the shared list and deduped saves count as success', async () => {
  const existing = pl('p_00000002-0000-4000-8000-000000000002', { source: { kind: 'message', sessionId: 's1', messageId: 'm1' } })
  const store = makeManualStore({ prompts: [existing] })
  const inst = mount(I.SavePromptAction, { sessionId: 's1', messageId: 'm1', store, t: tEn })
  let button = el(inst.tree, 'data-pl-save-button')
  assert.equal(button.props['data-pl-saved'], '1')
  assert.equal(button.props['data-pl-saved-as'], undefined, 'reloaded saved state does not invent a savedAs value')
  assert.equal(button.props['aria-label'], 'Saved to Prompt Library')
  assert.equal(button.props['aria-disabled'], 'true')
  await click(button)
  assert.equal(store.calls.saveMessage.length, 0, 'already-saved reply does not POST again')
  inst.unmount()

  // deduped server response still transitions to saved with the success toast
  const saved = pl('p_00000003-0000-4000-8000-000000000003', { source: { kind: 'message', sessionId: 's2', messageId: 'm2' } })
  const store2 = makeManualStore({ prompts: [] }, {
    saveMessage: async (sessionId, messageId, s) => {
      s.setState({ prompts: [saved] })
      return { ok: true, created: false, deduped: true, prompt: saved }
    },
  })
  const inst2 = mount(I.SavePromptAction, { sessionId: 's2', messageId: 'm2', store: store2, t: tEn })
  await click(el(inst2.tree, 'data-pl-save-button'))
  await settle()
  button = el(inst2.tree, 'data-pl-save-button')
  assert.equal(button.props['data-pl-saved'], '1')
  assert.equal(button.props['data-pl-saved-as'], 'full-reply', 'legacy response without savedAs defaults to full-reply')
  const toast2 = el(inst2.tree, 'data-pl-toast')
  assert.equal(toast2.props['data-pl-saved-as'], 'full-reply')
  assert.equal(textOf(toast2), 'Saved full reply to Prompt Library')
  inst2.unmount()
})

test('SavePromptAction: savedAs prompt and full-reply produce distinct honest toast/status copy', async () => {
  for (const [savedAs, expected] of [
    ['prompt', 'Saved prompt to Prompt Library'],
    ['full-reply', 'Saved full reply to Prompt Library'],
  ]) {
    const saved = pl(`p_saved_as_${savedAs}`, { source: { kind: 'message', sessionId: 's-a', messageId: 'm-a' } })
    const store = makeManualStore({ prompts: [] }, {
      saveMessage: async (sessionId, messageId, s) => {
        s.setState({ prompts: [saved] })
        return { ok: true, created: true, deduped: false, savedAs, prompt: saved }
      },
    })
    const inst = mount(I.SavePromptAction, { sessionId: 's-a', messageId: 'm-a', store, t: tEn })
    await click(el(inst.tree, 'data-pl-save-button'))
    await settle()
    const button = el(inst.tree, 'data-pl-save-button')
    const toast = el(inst.tree, 'data-pl-toast')
    assert.equal(button.props['data-pl-saved-as'], savedAs)
    assert.equal(toast.props['data-pl-saved-as'], savedAs)
    assert.equal(textOf(toast), expected)
    assert.notEqual(textOf(toast), 'Saved to Prompt Library')
    assert.equal(button.props['aria-label'], 'Saved to Prompt Library')
    inst.unmount()
  }
})

test('SavePromptAction: errors restore the button with a short diagnostic; corrupt stores and missing ids never POST', async () => {
  const failing = makeManualStore({ prompts: [] }, {
    saveMessage: async () => { throw Object.assign(new Error('Prompt Library is full (500 prompts).'), { code: 'limit-reached', status: 409 }) },
  })
  const inst = mount(I.SavePromptAction, { sessionId: 's1', messageId: 'm1', store: failing, t: tEn })
  await click(el(inst.tree, 'data-pl-save-button'))
  await settle()
  let button = el(inst.tree, 'data-pl-save-button')
  let toast = el(inst.tree, 'data-pl-toast')
  assert.equal(button.props['data-pl-saved'], '0')
  assert.equal(button.props['data-pl-busy'], '0')
  assert.equal(button.props['aria-label'], 'Save to Prompt Library')
  assert.ok(toast)
  assert.equal(toast.props.role, 'status')
  assert.equal(toast.props['data-pl-toast-kind'], 'error')
  assert.equal(textOf(toast), 'Prompt Library is full. Delete a prompt before saving another.')
  inst.unmount()

  const corruptStore = makeManualStore({ status: 'error', corrupt: true, code: 'store-corrupt', error: 'damaged', prompts: [] })
  const corruptInst = mount(I.SavePromptAction, { sessionId: 's1', messageId: 'm1', store: corruptStore, t: tEn })
  button = el(corruptInst.tree, 'data-pl-save-button')
  assert.equal(button.props['aria-disabled'], 'true')
  await click(button)
  assert.equal(corruptStore.calls.saveMessage.length, 0)
  assert.equal(textOf(el(corruptInst.tree, 'data-pl-toast')), I.en['save.corrupt'])
  corruptInst.unmount()

  const missingStore = makeManualStore({ prompts: [] })
  const missingInst = mount(I.SavePromptAction, { sessionId: '', messageId: 'm1', store: missingStore, t: tEn })
  await click(el(missingInst.tree, 'data-pl-save-button'))
  assert.equal(missingStore.calls.saveMessage.length, 0)
  const missingToast = el(missingInst.tree, 'data-pl-toast')
  assert.equal(textOf(missingToast), 'Could not save this prompt')
  assert.equal(missingToast.props['data-pl-toast-kind'], 'error')
  missingInst.unmount()
})

/* ------------------------------------------------------------- fence layer -- */

test('PromptFenceLayer: streaming and blank code render children unchanged', () => {
  const store = makeManualStore({ prompts: [] })
  const child = { type: 'pre', props: { children: '```prompt code```' } }
  const streaming = mount(I.PromptFenceLayer, { sessionId: 's1', lang: 'prompt', code: 'hello', streaming: true, children: child, store, t: tEn })
  assert.equal(streaming.tree, child)
  assert.equal(el(streaming.tree, 'data-pl-fence'), undefined)
  assert.equal(store.calls.saveBlock.length, 0)
  streaming.unmount()

  const blank = mount(I.PromptFenceLayer, { sessionId: 's1', lang: 'prompt', code: '  \n\t ', streaming: false, children: child, store, t: tEn })
  assert.equal(blank.tree, child)
  blank.unmount()
})

test('PromptFenceLayer: prompt pill saves the block once, shows busy/saved, toast and matches saved blocks by normalized code', async () => {
  const gate = deferred()
  const code = 'Line one\r\nLine two'
  const saved = pl('p_00000010-0000-4000-8000-000000000010', {
    body: 'Line one\nLine two',
    source: { kind: 'block', sessionId: 'session-1', lang: 'prompt' },
  })
  const store = makeManualStore({ prompts: [] }, {
    saveBlock: async (sessionId, lang, blockCode, s) => {
      const result = await gate.promise
      s.setState({ prompts: [result.prompt] })
      return result
    },
  })
  const child = { type: 'pre', props: { children: 'code block' } }
  const inst = mount(I.PromptFenceLayer, { sessionId: 'session-1', lang: 'prompt', code, streaming: false, children: child, store, t: tEn })
  assert.ok(el(inst.tree, 'data-pl-fence', 'prompt'), 'fence wrapper')
  assert.ok(find(inst.tree, n => n.type === 'pre'), 'children remain in the wrapper')
  let pill = el(inst.tree, 'data-pl-fence-save')
  assert.equal(pill.props['data-pl-fence-saved'], '0')
  assert.equal(pill.props['data-pl-fence-busy'], '0')
  assert.equal(pill.props['aria-label'], 'Save this prompt to Prompt Library')
  assert.ok(
    ['Save this prompt to Prompt Library', 'Save to Prompt Library'].includes(pill.props.title),
    `tooltip carries a save label (got ${JSON.stringify(pill.props.title)})`,
  )
  assert.match(textOf(pill), /Save to Prompt Library/)

  await click(pill)
  assert.equal(store.calls.saveBlock.length, 1)
  assert.deepEqual(store.calls.saveBlock[0], { sessionId: 'session-1', lang: 'prompt', code })
  pill = el(inst.tree, 'data-pl-fence-save')
  assert.equal(pill.props['data-pl-fence-busy'], '1')
  assert.equal(pill.props['aria-busy'], 'true')
  await click(pill)
  assert.equal(store.calls.saveBlock.length, 1, 'clicks while busy are ignored')

  gate.resolve({ ok: true, created: true, deduped: false, prompt: saved })
  await settle(); await settle()
  pill = el(inst.tree, 'data-pl-fence-save')
  assert.equal(pill.props['data-pl-fence-saved'], '1')
  assert.equal(pill.props['aria-label'], 'Saved to Prompt Library')
  assert.equal(pill.props['aria-disabled'], 'true')
  const toast = el(inst.tree, 'data-pl-toast')
  assert.equal(textOf(toast), 'Saved to Prompt Library')
  assert.equal(toast.props.role, 'status')
  await click(pill)
  assert.equal(store.calls.saveBlock.length, 1, 'saved pill is a no-op')
  assert.doesNotMatch(serialize(inst.tree), /<input|<textarea/, 'no form in the fence pill')
  inst.unmount()

  // pre-saved block from the shared list matches with CRLF/LF normalization
  const pre = pl('p_00000011-0000-4000-8000-000000000011', { body: 'Line one\nLine two', source: { kind: 'block', sessionId: 'session-b', lang: 'prompt' } })
  const store2 = makeManualStore({ prompts: [pre] })
  const inst2 = mount(I.PromptFenceLayer, { sessionId: 'session-b', lang: 'prompt', code: 'Line one\r\nLine two', streaming: false, children: child, store: store2, t: tEn })
  const savedPill = el(inst2.tree, 'data-pl-fence-save')
  assert.equal(savedPill.props['data-pl-fence-saved'], '1')
  assert.equal(savedPill.props['data-pl-fence-saved'], '1')
  inst2.unmount()
})

test('PromptFenceLayer: errors and corrupt stores show a short diagnostic and never call saveBlock', async () => {
  const child = { type: 'pre', props: { children: 'code' } }
  const failing = makeManualStore({ prompts: [] }, {
    saveBlock: async () => { throw Object.assign(new Error('too big'), { code: 'body-too-long' }) },
  })
  const inst = mount(I.PromptFenceLayer, { sessionId: 's1', lang: 'prompt', code: 'x', streaming: false, children: child, store: failing, t: tEn })
  await click(el(inst.tree, 'data-pl-fence-save'))
  await settle()
  let toast = el(inst.tree, 'data-pl-toast')
  assert.equal(textOf(toast), I.en['save.tooLong'])
  assert.equal(toast.props['data-pl-toast-kind'], 'error')
  assert.equal(el(inst.tree, 'data-pl-fence-save').props['data-pl-fence-busy'], '0')
  inst.unmount()

  const corrupt = makeManualStore({ status: 'error', corrupt: true, code: 'store-corrupt', prompts: [] })
  const inst2 = mount(I.PromptFenceLayer, { sessionId: 's1', lang: 'prompt', code: 'x', streaming: false, children: child, store: corrupt, t: tEn })
  await click(el(inst2.tree, 'data-pl-fence-save'))
  assert.equal(corrupt.calls.saveBlock.length, 0)
  assert.equal(textOf(el(inst2.tree, 'data-pl-toast')), I.en['save.corrupt'])
  assert.equal(el(inst2.tree, 'data-pl-fence-save').props['aria-disabled'], 'true')
  inst2.unmount()
})

/* -------------------------------------------------------------------- tab -- */

test('PromptLibraryTab: loading, empty, error/retry and corrupt states render the contract hooks', async () => {
  const loadingStore = makeManualStore({ status: 'loading', prompts: [] })
  const inst = mount(I.PromptLibraryTab, { sessionId: 'session-1', store: loadingStore, t: tEn })
  try {
    assert.ok(el(inst.tree, 'data-pl-tab'), 'tab root')
    assert.ok(el(inst.tree, 'data-pl-loading'))
    assert.match(textOf(inst.tree), /Loading prompts…/)
    const search = el(inst.tree, 'data-pl-search')
    assert.equal(search.type, 'input')
    assert.equal(search.props.type, 'search')
    assert.equal(search.props['aria-label'], 'Search prompts')
    assert.equal(search.props.placeholder, 'Search titles and prompts')
    assert.equal(search.props.value, '')
    assert.equal(allEl(inst.tree, 'data-pl-search').length, 1)
    assert.equal(findAll(inst.tree, n => n.type === 'input').length, 1, 'search is the only input')
    assert.equal(findAll(inst.tree, n => n.type === 'textarea').length, 0)
    assert.equal(textOf(el(inst.tree, 'data-pl-count')), '0')
    assert.equal(textOf(el(inst.tree, 'data-pl-tab-status')), '')
    assert.equal(el(inst.tree, 'data-pl-tab-status').props.role, 'status')
    assert.deepEqual(loadingStore.calls.refresh, [{ silent: true }], 'opening the visible tab quietly refreshes')
    loadingStore.setState({ status: 'ready', prompts: [] })
    await settle()
    assert.ok(el(inst.tree, 'data-pl-empty'), 'empty state')
    assert.match(textOf(el(inst.tree, 'data-pl-empty')), /Your Prompt Library is waiting for a spark/)
    assert.equal(allEl(inst.tree, 'data-pl-card').length, 0)
  } finally {
    inst.unmount()
  }

  const errorStore = makeManualStore({ status: 'error', error: 'boom', code: 'bad-response', prompts: [] })
  const errorInst = mount(I.PromptLibraryTab, { sessionId: 's', store: errorStore, t: tEn })
  try {
    assert.ok(el(errorInst.tree, 'data-pl-error'))
    assert.match(textOf(el(errorInst.tree, 'data-pl-error')), /Could not load the Prompt Library\./)
    await click(el(errorInst.tree, 'data-pl-retry'))
    assert.equal(errorStore.calls.refresh.length, 2)
    assert.deepEqual(errorStore.calls.refresh[1], { silent: false })
  } finally {
    errorInst.unmount()
  }

  const corruptStore = makeManualStore({
    status: 'error', corrupt: true, code: 'store-corrupt', prompts: [],
    error: 'Prompt Library storage is damaged and was not modified: invalid JSON',
  })
  const corruptInst = mount(I.PromptLibraryTab, { sessionId: 's', store: corruptStore, t: tEn })
  try {
    const banner = el(corruptInst.tree, 'data-pl-corrupt')
    assert.ok(banner, 'corrupt banner')
    assert.equal(banner.props.role, 'alert')
    assert.match(textOf(banner), /Prompt Library storage needs attention/)
    assert.match(textOf(banner), /nothing was changed/)
    assert.equal(el(corruptInst.tree, 'data-pl-error'), undefined, 'corrupt uses the banner, not the generic error state')
    assert.equal(findAll(corruptInst.tree, n => n.type === 'input').length, 1)
  } finally {
    corruptInst.unmount()
  }
})

test('PromptLibraryTab: cards render pending, fallback and ready titles with meta, actions and no title input', () => {
  const pending = pl('p_00000020-0000-4000-8000-000000000020', { createdAt: FIXED_NOW + 3000, titleState: 'pending', titleSource: undefined, titledAt: undefined, title: 'Naming…' })
  const fallback = pl('p_00000021-0000-4000-8000-000000000021', { createdAt: FIXED_NOW + 2000, titleState: 'fallback', titleSource: 'fallback', titleError: 'timeout after 15000ms', title: 'Fallback title' })
  const longBody = 'A long prompt body that should be clipped into a two-line snippet. ' + 'word '.repeat(60)
  const ready = pl('p_00000022-0000-4000-8000-000000000022', {
    createdAt: FIXED_NOW + 1000,
    title: 'Harbor status update',
    body: longBody,
    source: { kind: 'message', sessionId: 'session-abcdef123456', messageId: 'msg-42' },
  })
  const store = makeManualStore({ prompts: [pending, fallback, ready] })
  const inst = mount(I.PromptLibraryTab, { sessionId: 'session-1', store, t: tEn })
  try {
    assert.deepEqual(cardIds(inst.tree), [pending.id, fallback.id, ready.id], 'newest first')
    assert.equal(textOf(el(inst.tree, 'data-pl-count')), '3')
    assert.equal(allEl(inst.tree, 'data-pl-card').length, 3)

    const pendingCard = cardById(inst.tree, pending.id)
    assert.ok(el(pendingCard, 'data-pl-title-pending'), 'pending title marker')
    assert.equal(el(pendingCard, 'data-pl-title-fallback'), undefined)
    assert.match(textOf(el(pendingCard, 'data-pl-title')), /Naming…/)
    assert.match(textOf(pendingCard), /Naming this prompt…/, 'visually hidden naming label')
    const pendingInsert = el(pendingCard, 'data-pl-insert')
    assert.equal(pendingInsert.props['aria-label'], 'Use prompt: Naming…')
    const pendingRegen = el(pendingCard, 'data-pl-regenerate')
    assert.equal(pendingRegen.props['aria-label'], 'Regenerate title')
    assert.equal(pendingRegen.props.disabled, true, 'regenerate disabled while pending')
    assert.equal(pendingRegen.props['aria-busy'], 'true')
    assert.equal(el(pendingCard, 'data-pl-edit').props.disabled, false)
    assert.equal(el(pendingCard, 'data-pl-delete').props.disabled, false)

    const fallbackCard = cardById(inst.tree, fallback.id)
    assert.ok(el(fallbackCard, 'data-pl-title-fallback'), 'fallback marker')
    assert.equal(el(fallbackCard, 'data-pl-title-pending'), undefined)
    assert.equal(textOf(el(fallbackCard, 'data-pl-title')), 'Fallback title')
    const badge = find(fallbackCard, n => n.props && n.props.className === 'pl-badge')
    assert.ok(badge)
    assert.equal(badge.props.title, 'Automatic naming failed. Use Regenerate title to retry.')
    assert.match(textOf(badge), /Fallback/)
    assert.equal(el(fallbackCard, 'data-pl-regenerate').props.disabled, false)

    const readyCard = cardById(inst.tree, ready.id)
    const titleEl = el(readyCard, 'data-pl-title')
    assert.equal(textOf(titleEl), 'Harbor status update')
    assert.equal(titleEl.props['data-pl-title-pending'], undefined)
    assert.equal(titleEl.props['data-pl-title-fallback'], undefined)
    assert.equal(el(readyCard, 'data-pl-title-pending'), undefined)
    const readyInsert = el(readyCard, 'data-pl-insert')
    assert.equal(readyInsert.props['aria-label'], 'Use prompt: Harbor status update')
    assert.equal(readyInsert.props.type, 'button')
    const snippet = find(readyCard, n => n.props && n.props.className === 'pl-snippet')
    assert.ok(snippet, 'snippet present')
    assert.ok(I.countChars(textOf(snippet)) <= 160, 'snippet bounded')
    const time = find(readyCard, n => n.type === 'time')
    assert.ok(time, 'timestamp element')
    assert.match(time.props.dateTime, /^\d{4}-\d{2}-\d{2}T/)
    assert.match(textOf(find(readyCard, n => n.props && n.props.className === 'pl-source')), /From session abcdef12/)
    assert.equal(find(readyCard, n => n.props && n.props.className === 'pl-source').props.title, 'session-abcdef123456 · msg-42')

    // Required controls per card + no title editing surface anywhere.
    for (const card of [pendingCard, fallbackCard, readyCard]) {
      for (const hook of ['data-pl-insert', 'data-pl-edit', 'data-pl-regenerate', 'data-pl-delete']) {
        assert.ok(el(card, hook), `card ${card.props['data-pl-id']} has ${hook}`)
      }
    }
    const html = serialize(inst.tree)
    assert.equal(findAll(inst.tree, n => n.type === 'input').length, 1, 'only the search input')
    assert.equal(findAll(inst.tree, n => n.type === 'textarea').length, 0)
    assert.doesNotMatch(html, /<input(?![^>]*data-pl-search)/, 'no non-search inputs')
    assert.ok(!new RegExp(`value="[^"]*${ready.title}`).test(html), 'no input pre-filled with a title')
  } finally {
    inst.unmount()
  }
})

test('PromptLibraryTab: search filters case-insensitively across title/body/session/message, clears on Escape and via button', async () => {
  const a = pl('p_00000030-0000-4000-8000-000000000030', { createdAt: FIXED_NOW + 3, title: 'Harbor lights', body: 'Draft a status update', source: { kind: 'message', sessionId: 'session-alpha', messageId: 'MSG-ALPHA-1' } })
  const b = pl('p_00000031-0000-4000-8000-000000000031', { createdAt: FIXED_NOW + 2, title: 'Tide log', body: 'Summarize the tide table', source: { kind: 'block', sessionId: 'session-zed', lang: 'prompt' } })
  const c = pl('p_00000032-0000-4000-8000-000000000032', { createdAt: FIXED_NOW + 1, title: 'Dock notes', body: 'Ferry crew notes', source: { kind: 'message', sessionId: 'session-beta', messageId: 'msg-77' } })
  const store = makeManualStore({ prompts: [a, b, c] })
  const inst = mount(I.PromptLibraryTab, { sessionId: 'session-1', store, t: tEn })
  try {
    const search = () => el(inst.tree, 'data-pl-search')
    await change(search(), 'HARBOR')
    assert.equal(search().props.value, 'HARBOR')
    assert.deepEqual(cardIds(inst.tree), [a.id])
    assert.equal(textOf(el(inst.tree, 'data-pl-count')), '1 / 3')

    await change(search(), 'tide table')
    assert.deepEqual(cardIds(inst.tree), [b.id], 'matches body text')
    await change(search(), 'session-zed')
    assert.deepEqual(cardIds(inst.tree), [b.id], 'matches source session id')
    await change(search(), 'msg-77')
    assert.deepEqual(cardIds(inst.tree), [c.id], 'matches source message id')
    await change(search(), 'dock notes')
    assert.deepEqual(cardIds(inst.tree), [c.id], 'matches title')

    await change(search(), 'zzzz')
    assert.equal(allEl(inst.tree, 'data-pl-card').length, 0)
    assert.ok(el(inst.tree, 'data-pl-noresults'), 'no-results state')
    assert.match(textOf(el(inst.tree, 'data-pl-noresults')), /No prompts match “zzzz”\./)
    assert.equal(textOf(el(inst.tree, 'data-pl-count')), '0 / 3')
    await click(el(inst.tree, 'data-pl-clear-search'))
    assert.equal(search().props.value, '')
    assert.deepEqual(cardIds(inst.tree), [a.id, b.id, c.id])

    await change(search(), 'harbor')
    let blurred = 0
    const esc = makeEvent({ key: 'Escape', currentTarget: { blur() { blurred += 1 } } })
    search().props.onKeyDown(esc.event)
    await settle()
    assert.equal(esc.calls.preventDefault, 1)
    assert.equal(esc.calls.stopPropagation, 1)
    assert.equal(search().props.value, '', 'Escape clears the search')
    assert.equal(blurred, 1, 'Escape blurs the search box')
    assert.deepEqual(cardIds(inst.tree), [a.id, b.id, c.id])
  } finally {
    inst.unmount()
  }
})

function applyPlugin(options = {}) {
  const effects = []
  const registered = { slots: [], tabs: [], locales: [] }
  const ctx = {
    effect(fn) {
      const dispose = fn()
      if (typeof dispose === 'function') effects.push(dispose)
      return dispose
    },
    locale: {
      register(ns, dicts) { registered.locales.push({ ns, dicts }); return () => {} },
      bind() { return tEn },
    },
    sidebarRightTabs: { register(def) { registered.tabs.push(def); return () => {} } },
    slots: {
      inject(name, fn) { return fn() },
      register(def, component) { registered.slots.push({ def, component }); return () => {} },
    },
    sessions: options.sessions ?? { scope: () => ({ bail: () => false }) },
    conversation: options.conversation ?? { input: { for: () => null } },
  }
  api.apply(ctx)
  return { ctx, dispose() { for (const fn of effects.reverse()) { try { fn() } catch { /* ignore */ } } }, registered }
}

test('PromptLibraryTab: clicking a card inserts at the composer caret without submitting and shows status', async () => {
  const log = { scope: [], capture: 0, insert: [], focus: 0, submit: 0 }
  const span = { start: 2, end: 4, draftRev: 7 }
  const input = {
    actions: {
      captureInsertion() { log.capture += 1; return span },
      insertText(text, capturedSpan) { log.insert.push({ text, span: capturedSpan }); return true },
      submit() { log.submit += 1 },
    },
    focus() { log.focus += 1 },
  }
  const plugin = applyPlugin({
    sessions: { scope(id) { log.scope.push(id); return { bail() { return false } } } },
    conversation: { input: { for: () => input } },
  })
  const prompt = pl('p_00000040-0000-4000-8000-000000000040', { body: 'Insert this prompt body' })
  const store = makeManualStore({ prompts: [prompt] })
  const inst = mount(I.PromptLibraryTab, { sessionId: 'session-insert', store, t: tEn })
  try {
    await click(el(cardById(inst.tree, prompt.id), 'data-pl-insert'))
    await settle()
    assert.deepEqual(log.scope, ['session-insert'])
    assert.equal(log.capture, 1)
    assert.deepEqual(log.insert, [{ text: 'Insert this prompt body', span }])
    assert.equal(log.focus, 1)
    assert.equal(log.submit, 0, 'inserting never submits the composer')
    assert.equal(textOf(el(inst.tree, 'data-pl-tab-status')), 'Inserted into the composer')
  } finally {
    inst.unmount()
    plugin.dispose()
  }
})

test('PromptLibraryTab: clipboard fallback reports Copied or an error without touching the code', async () => {
  const copied = []
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'navigator')
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: { clipboard: { writeText: async text => { copied.push(text) } } },
  })
  const plugin = applyPlugin({
    sessions: { scope: () => ({ bail: () => false }) },
    conversation: { input: { for: () => null } },
  })
  const prompt = pl('p_00000041-0000-4000-8000-000000000041', { body: 'Copy me to the clipboard' })
  const store = makeManualStore({ prompts: [prompt] })
  const inst = mount(I.PromptLibraryTab, { sessionId: 'session-copy', store, t: tEn })
  try {
    await click(el(cardById(inst.tree, prompt.id), 'data-pl-insert'))
    await settle()
    assert.deepEqual(copied, ['Copy me to the clipboard'])
    assert.equal(textOf(el(inst.tree, 'data-pl-tab-status')), 'Copied prompt to clipboard')
  } finally {
    inst.unmount()
    plugin.dispose()
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: { clipboard: { writeText: async () => { throw new Error('clipboard denied') } } },
    })
    const plugin2 = applyPlugin({
      sessions: { scope: () => ({ bail: () => false }) },
      conversation: { input: { for: () => null } },
    })
    const inst2 = mount(I.PromptLibraryTab, { sessionId: 'session-copy', store, t: tEn })
    try {
      await click(el(cardById(inst2.tree, prompt.id), 'data-pl-insert'))
      await settle()
      assert.equal(textOf(el(inst2.tree, 'data-pl-tab-status')), 'Could not reach the composer or clipboard')
      assert.ok(el(inst2.tree, 'data-pl-card'), 'prompt card is never modified or removed by a failed copy')
    } finally {
      inst2.unmount()
      plugin2.dispose()
      if (descriptor === undefined) delete globalThis.navigator
      else Object.defineProperty(globalThis, 'navigator', descriptor)
    }
  }
})

test('PromptLibraryTab: Edit exposes title and body fields, validates drafts, saves via PATCH and supports Ctrl+Enter/Escape/Cancel', async () => {
  const prompt = pl('p_00000050-0000-4000-8000-000000000050', { body: 'Original body', title: 'Original title' })
  const store = makeManualStore({ prompts: [prompt], limits: { maxPrompts: 500, maxBodyChars: 30, maxTitleChars: 60 } }, {
    editPrompt: async (id, patch, s) => {
      const updated = {
        ...s.getState().prompts.find(p => p.id === id),
        ...patch,
        titleState: 'pending', titleSource: undefined, titledAt: undefined, titleError: undefined,
      }
      s.setState({ prompts: [updated] })
      return updated
    },
  })
  const inst = mount(I.PromptLibraryTab, { sessionId: 'session-1', store, t: tEn })
  try {
    await click(el(cardById(inst.tree, prompt.id), 'data-pl-edit'))
    let card = cardById(inst.tree, prompt.id)
    const editor = el(card, 'data-pl-editor')
    assert.ok(editor)
    const titleInput = el(card, 'data-pl-edit-title')
    assert.equal(titleInput.type, 'input')
    assert.equal(titleInput.props.type, 'text')
    assert.equal(titleInput.props['aria-label'], 'Edit prompt title')
    assert.equal(titleInput.props.value, 'Original title')
    assert.equal(titleInput.props.placeholder, 'Name this prompt')
    assert.equal(textOf(el(card, 'data-pl-title-char-count')), '14 / 60')
    let textarea = el(card, 'data-pl-edit-body')
    assert.equal(textarea.type, 'textarea')
    assert.equal(textarea.props['aria-label'], 'Edit prompt body')
    assert.equal(textarea.props.value, 'Original body')
    assert.equal(el(card, 'data-pl-insert'), undefined, 'the insert button is replaced by the editor')
    assert.equal(textOf(el(card, 'data-pl-char-count')), '13 / 30')
    assert.ok(el(card, 'data-pl-save-edit'))
    assert.ok(el(card, 'data-pl-cancel-edit'))
    assert.equal(findAll(card, n => n.type === 'input').length, 1, 'the editor adds exactly one title input')
    assert.equal(findAll(card, n => n.type === 'textarea').length, 1)

    // blank draft: inline error, no PATCH
    await change(el(card, 'data-pl-edit-body'), '   ')
    await click(el(cardById(inst.tree, prompt.id), 'data-pl-save-edit'))
    card = cardById(inst.tree, prompt.id)
    assert.equal(store.calls.editPrompt.length, 0)
    let editError = el(card, 'data-pl-edit-error')
    assert.ok(editError)
    assert.equal(editError.props.role, 'alert')
    assert.equal(textOf(editError), 'A prompt cannot be blank.')

    // too long draft: inline error and char count; no PATCH
    await change(el(card, 'data-pl-edit-body'), 'x'.repeat(31))
    card = cardById(inst.tree, prompt.id)
    assert.equal(textOf(el(card, 'data-pl-char-count')), '31 / 30')
    await click(el(card, 'data-pl-save-edit'))
    assert.equal(store.calls.editPrompt.length, 0)
    assert.equal(textOf(el(cardById(inst.tree, prompt.id), 'data-pl-edit-error')), 'This prompt is too long (31 / 30).')

    // cancel discards the draft
    await click(el(cardById(inst.tree, prompt.id), 'data-pl-cancel-edit'))
    card = cardById(inst.tree, prompt.id)
    assert.equal(el(card, 'data-pl-editor'), undefined)
    assert.ok(el(card, 'data-pl-insert'))
    await click(el(card, 'data-pl-edit'))
    assert.equal(el(cardById(inst.tree, prompt.id), 'data-pl-edit-body').props.value, 'Original body', 'cancel discarded the draft')

    // Escape cancels editing
    await change(el(cardById(inst.tree, prompt.id), 'data-pl-edit-body'), 'Draft to discard')
    const esc = makeEvent({ key: 'Escape' })
    el(cardById(inst.tree, prompt.id), 'data-pl-edit-body').props.onKeyDown(esc.event)
    await settle()
    card = cardById(inst.tree, prompt.id)
    assert.equal(el(card, 'data-pl-editor'), undefined)
    assert.equal(textOf(el(card, 'data-pl-title')), 'Original title', 'title stays when edit is cancelled')

    // Ctrl+Enter saves the edited body and the card re-enters pending naming
    await click(el(card, 'data-pl-edit'))
    await change(el(cardById(inst.tree, prompt.id), 'data-pl-edit-body'), 'Edited body')
    const enter = makeEvent({ key: 'Enter', ctrlKey: true })
    el(cardById(inst.tree, prompt.id), 'data-pl-edit-body').props.onKeyDown(enter.event)
    await settle(); await settle()
    assert.equal(enter.calls.preventDefault, 1)
    assert.deepEqual(store.calls.editPrompt, [{ id: prompt.id, body: 'Edited body' }])
    card = cardById(inst.tree, prompt.id)
    assert.equal(el(card, 'data-pl-editor'), undefined, 'editor closes after a successful save')
    assert.equal(textOf(el(card, 'data-pl-title')), 'Naming…Naming this prompt…')
    assert.ok(el(card, 'data-pl-title-pending'))
    assert.equal(textOf(el(inst.tree, 'data-pl-tab-status')), 'Prompt updated — naming it again')
  } finally {
    inst.unmount()
  }
})

test('PromptLibraryTab: a generated title can be edited, unchanged edits are free, and Regenerate still runs', async () => {
  const prompt = pl('p_00000052-0000-4000-8000-000000000052', {
    title: 'Generated title', titleSource: 'auxiliary', body: 'Stable body',
  })
  const store = makeManualStore({ prompts: [prompt] }, {
    editPrompt: async (id, patch, s) => {
      const updated = { ...s.getState().prompts.find(p => p.id === id), ...patch, titleState: 'ready', titleSource: 'user', titledAt: FIXED_NOW + 10 }
      s.setState({ prompts: [updated] })
      return updated
    },
    regenerateTitle: async (id, s) => {
      const updated = { ...s.getState().prompts.find(p => p.id === id), titleState: 'pending', titleSource: undefined, titledAt: undefined, titleError: undefined }
      s.setState({ prompts: [updated] })
      return updated
    },
  })
  const inst = mount(I.PromptLibraryTab, { sessionId: 'session-1', store, t: tEn })
  try {
    await click(el(cardById(inst.tree, prompt.id), 'data-pl-edit'))
    await change(el(cardById(inst.tree, prompt.id), 'data-pl-edit-title'), 'My own title')
    assert.equal(textOf(el(cardById(inst.tree, prompt.id), 'data-pl-title-char-count')), '12 / 60')
    await click(el(cardById(inst.tree, prompt.id), 'data-pl-save-edit'))
    await settle()

    assert.deepEqual(store.calls.editPrompt, [{ id: prompt.id, title: 'My own title' }])
    let card = cardById(inst.tree, prompt.id)
    assert.equal(el(card, 'data-pl-editor'), undefined, 'editor closes after saving the title')
    assert.equal(textOf(el(card, 'data-pl-title')), 'My own title')
    assert.equal(el(card, 'data-pl-title-pending'), undefined)
    assert.equal(textOf(el(inst.tree, 'data-pl-tab-status')), 'Prompt updated — title saved')
    assert.equal(el(card, 'data-pl-regenerate').props.disabled, false, 'Regenerate remains available')
    assert.equal(store.getState().prompts[0].body, 'Stable body')

    // Normalization-equivalent title text is a no-op: no PATCH and the editor closes.
    await click(el(cardById(inst.tree, prompt.id), 'data-pl-edit'))
    await change(el(cardById(inst.tree, prompt.id), 'data-pl-edit-title'), '  My own title  ')
    await click(el(cardById(inst.tree, prompt.id), 'data-pl-save-edit'))
    assert.equal(store.calls.editPrompt.length, 1, 'whitespace-only differences do not issue a PATCH')
    assert.equal(el(cardById(inst.tree, prompt.id), 'data-pl-editor'), undefined)
    assert.equal(textOf(el(inst.tree, 'data-pl-tab-status')), 'No changes — title kept')

    // Regenerate is still the explicit way to replace the custom title.
    await click(el(cardById(inst.tree, prompt.id), 'data-pl-regenerate'))
    await settle()
    assert.deepEqual(store.calls.regenerateTitle, [prompt.id])
    card = cardById(inst.tree, prompt.id)
    assert.ok(el(card, 'data-pl-title-pending'))
    assert.equal(el(card, 'data-pl-regenerate').props.disabled, true)
    assert.equal(textOf(el(inst.tree, 'data-pl-tab-status')), 'Naming it again…')
  } finally {
    inst.unmount()
  }
})

test('PromptLibraryTab: title validation rejects blank/overlong titles and Ctrl+Enter saves title and body together', async () => {
  const prompt = pl('p_00000053-0000-4000-8000-000000000053', {
    title: 'Generated title', titleSource: 'auxiliary', body: 'Original body',
  })
  const store = makeManualStore({
    prompts: [prompt],
    limits: { maxPrompts: 500, maxBodyChars: 50, maxTitleChars: 30 },
  }, {
    editPrompt: async (id, patch, s) => {
      const updated = { ...s.getState().prompts.find(p => p.id === id), ...patch, titleState: 'ready', titleSource: 'user', titledAt: FIXED_NOW + 10 }
      s.setState({ prompts: [updated] })
      return updated
    },
  })
  const inst = mount(I.PromptLibraryTab, { sessionId: 'session-1', store, t: tEn })
  try {
    await click(el(cardById(inst.tree, prompt.id), 'data-pl-edit'))
    await change(el(cardById(inst.tree, prompt.id), 'data-pl-edit-title'), ' \t ')
    await click(el(cardById(inst.tree, prompt.id), 'data-pl-save-edit'))
    let card = cardById(inst.tree, prompt.id)
    assert.equal(store.calls.editPrompt.length, 0)
    assert.equal(textOf(el(card, 'data-pl-edit-error')), 'A title cannot be blank.')
    assert.equal(el(card, 'data-pl-edit-title').props.value, ' \t ', 'invalid title draft remains visible')

    await change(el(cardById(inst.tree, prompt.id), 'data-pl-edit-title'), 'x'.repeat(31))
    card = cardById(inst.tree, prompt.id)
    assert.equal(el(card, 'data-pl-edit-title').props['aria-invalid'], 'true')
    assert.equal(textOf(el(card, 'data-pl-title-char-count')), '31 / 30')
    assert.equal(textOf(el(card, 'data-pl-edit-error')), 'This title is too long (31 / 30).')
    await click(el(cardById(inst.tree, prompt.id), 'data-pl-save-edit'))
    assert.equal(store.calls.editPrompt.length, 0)

    await change(el(cardById(inst.tree, prompt.id), 'data-pl-edit-title'), '  Custom\t name  ')
    await change(el(cardById(inst.tree, prompt.id), 'data-pl-edit-body'), 'Edited body')
    const enter = makeEvent({ key: 'Enter', ctrlKey: true })
    el(cardById(inst.tree, prompt.id), 'data-pl-edit-title').props.onKeyDown(enter.event)
    await settle(); await settle()
    assert.equal(enter.calls.preventDefault, 1)
    assert.deepEqual(store.calls.editPrompt, [{ id: prompt.id, title: 'Custom name', body: 'Edited body' }])
    card = cardById(inst.tree, prompt.id)
    assert.equal(el(card, 'data-pl-editor'), undefined)
    assert.equal(textOf(el(card, 'data-pl-title')), 'Custom name')
    assert.equal(textOf(el(inst.tree, 'data-pl-tab-status')), 'Prompt updated — title saved')
  } finally {
    inst.unmount()
  }
})

test('PromptLibraryTab: a duplicate on edit shows an inline error and keeps the editor open', async () => {
  const prompt = pl('p_00000051-0000-4000-8000-000000000051', { body: 'Body' })
  const store = makeManualStore({ prompts: [prompt] }, {
    editPrompt: async () => { throw Object.assign(new Error('That prompt already exists in the library.'), { code: 'duplicate', status: 409, existingId: 'p_other' }) },
  })
  const inst = mount(I.PromptLibraryTab, { sessionId: 's1', store, t: tEn })
  try {
    await click(el(cardById(inst.tree, prompt.id), 'data-pl-edit'))
    await change(el(cardById(inst.tree, prompt.id), 'data-pl-edit-body'), 'Duplicate body')
    await click(el(cardById(inst.tree, prompt.id), 'data-pl-save-edit'))
    await settle()
    const card = cardById(inst.tree, prompt.id)
    assert.ok(el(card, 'data-pl-editor'), 'editor remains open after a failed save')
    assert.equal(textOf(el(card, 'data-pl-edit-error')), 'That prompt already exists in the library.')
    assert.equal(el(card, 'data-pl-edit-body').props.value, 'Duplicate body', 'draft is preserved')
  } finally {
    inst.unmount()
  }
})

test('PromptLibraryTab: regenerate renames through the store, delete needs inline confirmation, and errors keep the card', async () => {
  const prompt = pl('p_00000060-0000-4000-8000-000000000060', { title: 'Old title' })
  let rejectDelete = false
  const store = makeManualStore({ prompts: [prompt] }, {
    regenerateTitle: async (id, s) => {
      const pending = { ...s.getState().prompts.find(p => p.id === id), titleState: 'pending', titleSource: undefined, titledAt: undefined }
      s.setState({ prompts: [pending] })
      return pending
    },
    deletePrompt: async (id, s) => {
      if (rejectDelete) throw Object.assign(new Error('offline'), { code: 'network' })
      s.setState({ prompts: s.getState().prompts.filter(p => p.id !== id) })
      return { ok: true, id }
    },
  })
  const inst = mount(I.PromptLibraryTab, { sessionId: 's1', store, t: tEn })
  try {
    await click(el(cardById(inst.tree, prompt.id), 'data-pl-regenerate'))
    await settle()
    assert.deepEqual(store.calls.regenerateTitle, [prompt.id])
    let card = cardById(inst.tree, prompt.id)
    assert.ok(el(card, 'data-pl-title-pending'), 'card switches to pending naming')
    assert.equal(textOf(el(card, 'data-pl-title')), 'Naming…Naming this prompt…')
    assert.equal(el(card, 'data-pl-regenerate').props.disabled, true)
    assert.equal(textOf(el(inst.tree, 'data-pl-tab-status')), 'Naming it again…')

    // restore to ready so delete controls are exercised on a normal card
    store.setState({ prompts: [prompt] })

    await click(el(cardById(inst.tree, prompt.id), 'data-pl-delete'))
    card = cardById(inst.tree, prompt.id)
    assert.equal(store.calls.deletePrompt.length, 0, 'first click only asks for confirmation')
    let confirm = el(card, 'data-pl-confirm')
    assert.ok(confirm)
    assert.match(textOf(confirm), /Delete this prompt\?/)
    assert.ok(el(confirm, 'data-pl-confirm-delete'))
    assert.ok(el(confirm, 'data-pl-cancel-delete'))
    await click(el(confirm, 'data-pl-cancel-delete'))
    card = cardById(inst.tree, prompt.id)
    assert.equal(el(card, 'data-pl-confirm'), undefined, 'cancel closes the confirmation')
    assert.equal(store.calls.deletePrompt.length, 0)

    // Escape cancels the confirmation
    await click(el(card, 'data-pl-delete'))
    assert.ok(el(cardById(inst.tree, prompt.id), 'data-pl-confirm'))
    const root = el(inst.tree, 'data-pl-tab')
    const esc = makeEvent({ key: 'Escape' })
    root.props.onKeyDown(esc.event)
    await settle()
    assert.equal(el(cardById(inst.tree, prompt.id), 'data-pl-confirm'), undefined)
    assert.equal(store.calls.deletePrompt.length, 0)

    // delete failure keeps the card and reports an error
    rejectDelete = true
    await click(el(cardById(inst.tree, prompt.id), 'data-pl-delete'))
    await click(el(cardById(inst.tree, prompt.id), 'data-pl-confirm-delete'))
    await settle()
    assert.equal(store.calls.deletePrompt.length, 1)
    assert.ok(cardById(inst.tree, prompt.id), 'failed delete keeps the card')
    assert.equal(textOf(el(inst.tree, 'data-pl-tab-status')), 'Could not reach the Prompt Library.')

    // confirmed delete removes the card and shows a toast/status
    rejectDelete = false
    await click(el(cardById(inst.tree, prompt.id), 'data-pl-confirm-delete'))
    await settle(); await settle()
    assert.equal(store.calls.deletePrompt.length, 2)
    assert.equal(cardById(inst.tree, prompt.id), undefined)
    assert.ok(el(inst.tree, 'data-pl-empty'), 'empty state returns after the last prompt is deleted')
    assert.equal(textOf(el(inst.tree, 'data-pl-tab-status')), 'Prompt deleted')
  } finally {
    inst.unmount()
  }
})

test('PromptLibraryTab: corrupt store disables insert/edit/regenerate/delete and shows the warning banner with prompts present', async () => {
  const prompt = pl('p_00000070-0000-4000-8000-000000000070')
  const store = makeManualStore({
    status: 'error', corrupt: true, code: 'store-corrupt', prompts: [prompt],
    error: 'Prompt Library storage is damaged and was not modified: invalid JSON',
  })
  const plugin = applyPlugin()
  const inst = mount(I.PromptLibraryTab, { sessionId: 's1', store, t: tEn })
  try {
    assert.ok(el(inst.tree, 'data-pl-corrupt'))
    const card = cardById(inst.tree, prompt.id)
    assert.equal(el(card, 'data-pl-edit').props.disabled, true)
    assert.equal(el(card, 'data-pl-regenerate').props.disabled, true)
    assert.equal(el(card, 'data-pl-delete').props.disabled, true)
    assert.equal(el(card, 'data-pl-insert').props['aria-disabled'], 'true')
    await click(el(card, 'data-pl-insert'))
    await click(el(card, 'data-pl-edit'))
    await click(el(card, 'data-pl-delete'))
    await settle()
    assert.equal(el(cardById(inst.tree, prompt.id), 'data-pl-editor'), undefined, 'edit is blocked while corrupt')
    assert.equal(el(cardById(inst.tree, prompt.id), 'data-pl-confirm'), undefined, 'delete is blocked while corrupt')
    assert.equal(textOf(el(inst.tree, 'data-pl-tab-status')), '', 'blocked actions do not report a false success')
    assert.equal(store.calls.editPrompt.length + store.calls.deletePrompt.length, 0)
  } finally {
    inst.unmount()
    plugin.dispose()
  }
})

test('PromptLibraryTab: poll updates titles in place without resetting search or edit state; hidden tabs do not refresh', async () => {
  const pending = pl('p_00000080-0000-4000-8000-000000000080', { createdAt: FIXED_NOW + 2, title: 'Harbor draft', titleState: 'pending', titleSource: undefined, titledAt: undefined })
  const other = pl('p_00000081-0000-4000-8000-000000000081', { createdAt: FIXED_NOW + 1, title: 'Other prompt' })
  const store = makeManualStore({ prompts: [pending, other] })
  const inst = mount(I.PromptLibraryTab, { sessionId: 's1', store, t: tEn })
  try {
    await change(el(inst.tree, 'data-pl-search'), 'Harbor')
    assert.deepEqual(cardIds(inst.tree), [pending.id])
    await click(el(cardById(inst.tree, pending.id), 'data-pl-edit'))
    assert.ok(el(cardById(inst.tree, pending.id), 'data-pl-editor'))

    // poll result: the same card becomes ready with a new title
    store.setState({ prompts: [{ ...pending, titleState: 'ready', titleSource: 'auxiliary', titledAt: FIXED_NOW + 50, title: 'Harbor final' }, other] })
    await settle()
    assert.equal(el(inst.tree, 'data-pl-search').props.value, 'Harbor', 'search text is preserved across polling')
    const card = cardById(inst.tree, pending.id)
    assert.ok(el(card, 'data-pl-editor'), 'edit state survives a poll while the card still matches')
    assert.equal(el(card, 'data-pl-title-pending'), undefined)
    assert.equal(textOf(el(card, 'data-pl-title')), 'Harbor final')
    assert.equal(el(card, 'data-pl-edit-body').props.value, pending.body, 'the draft textarea stays intact')
  } finally {
    inst.unmount()
  }

  // hidden tabs do not refresh on mount
  const hiddenStore = makeManualStore({ prompts: [] })
  const hidden = mount(I.PromptLibraryTab, { sessionId: 's1', store: hiddenStore, t: tEn, useTabInfo: () => ({ tab: { visible: false } }) })
  assert.deepEqual(hiddenStore.calls.refresh, [])
  hidden.unmount()
})

test('PromptLibraryTab: "/" focuses and selects the search box while visible, ignoring editable targets', async () => {
  const store = makeManualStore({ prompts: [] })
  const inst = mount(I.PromptLibraryTab, { sessionId: 's1', store, t: tEn })
  try {
    const search = el(inst.tree, 'data-pl-search')
    const ref = search.props.ref
    assert.ok(ref && ref.current, 'the input ref is attached')
    // trigger the window keydown listener registered by the shortcut effect
    let prevented = 0
    emitWindow('keydown', {
      key: '/', defaultPrevented: false, ctrlKey: false, metaKey: false, altKey: false,
      target: { tagName: 'DIV' },
      preventDefault() { prevented += 1 },
    })
    assert.equal(prevented, 1)
    assert.ok(ref.current.focusCalls >= 1, 'the search box is focused')
    assert.ok(ref.current.selectCalls >= 1, 'existing text is selected')
    const focusedBefore = ref.current.focusCalls
    emitWindow('keydown', {
      key: '/', defaultPrevented: false, ctrlKey: false, metaKey: false, altKey: false,
      target: { tagName: 'INPUT' },
      preventDefault() {},
    })
    assert.equal(ref.current.focusCalls, focusedBefore, 'typing / inside an input does not steal focus')
  } finally {
    inst.unmount()
  }
})

/* ------------------------------------------------------------- manual add -- */

test('PromptLibraryTab: Add prompt opens a body-only inline form, validates blank/over-limit drafts, saves and shows the new pending card', async () => {
  const store = makeManualStore({ prompts: [], limits: { maxPrompts: 10, maxBodyChars: 30, maxTitleChars: 60 } }, {
    addPrompt: async (body, s) => {
      const created = pl('p_00000100-0000-4000-8000-000000000100', {
        body,
        titleState: 'pending',
        titleSource: undefined,
        titledAt: undefined,
        source: null,
        createdAt: FIXED_NOW + 9,
      })
      s.setState({ prompts: [created] })
      return { ok: true, created: true, deduped: false, savedAs: 'prompt', prompt: created }
    },
  })
  const inst = mount(I.PromptLibraryTab, { sessionId: 's1', store, t: tEn })
  try {
    assert.equal(textOf(el(inst.tree, 'data-pl-add-empty')), 'Add prompt')
    const headerAdd = el(inst.tree, 'data-pl-add')
    assert.ok(headerAdd)
    assert.equal(textOf(headerAdd), 'Add prompt')
    assert.equal(headerAdd.props['aria-expanded'], 'false')
    assert.equal(headerAdd.props.disabled, false)

    await click(headerAdd)
    assert.ok(el(inst.tree, 'data-pl-add-form'))
    assert.equal(el(inst.tree, 'data-pl-add').props['aria-expanded'], 'true')
    assert.equal(el(inst.tree, 'data-pl-add').props.disabled, true, 'header Add is disabled while the form is open')
    const textarea = el(inst.tree, 'data-pl-add-body')
    assert.equal(textarea.type, 'textarea')
    assert.equal(textarea.props['aria-label'], 'Prompt body')
    assert.equal(textarea.props.value, '')
    assert.equal(textOf(el(inst.tree, 'data-pl-add-count')), '0 / 30')
    assert.equal(allEl(inst.tree, 'data-pl-add-form').length, 1)
    assert.equal(findAll(inst.tree, n => n.type === 'input').length, 1, 'search stays the only input')
    assert.equal(findAll(inst.tree, n => n.type === 'textarea').length, 1, 'the add form has one body textarea')
    assert.doesNotMatch(serialize(el(inst.tree, 'data-pl-add-form')), /<input|<textarea[^>]*title/i, 'no title field in the add form')

    await change(el(inst.tree, 'data-pl-add-body'), '   ')
    await click(el(inst.tree, 'data-pl-add-save'))
    assert.equal(store.calls.addPrompt.length, 0)
    assert.ok(el(inst.tree, 'data-pl-add-form'), 'blank validation keeps the form open')
    assert.equal(textOf(el(inst.tree, 'data-pl-add-error')), 'A prompt cannot be blank.')
    assert.equal(el(inst.tree, 'data-pl-add-error').props.role, 'alert')
    assert.equal(el(inst.tree, 'data-pl-add-body').props.value, '   ', 'blank draft is preserved')

    const over = 'x'.repeat(31)
    await change(el(inst.tree, 'data-pl-add-body'), over)
    assert.equal(textOf(el(inst.tree, 'data-pl-add-count')), '31 / 30')
    await click(el(inst.tree, 'data-pl-add-save'))
    assert.equal(store.calls.addPrompt.length, 0)
    assert.equal(textOf(el(inst.tree, 'data-pl-add-error')), 'This prompt is too long (31 / 30).')
    assert.equal(el(inst.tree, 'data-pl-add-body').props.value, over, 'over-limit draft is preserved')

    await change(el(inst.tree, 'data-pl-add-body'), 'Fresh manual body')
    assert.equal(textOf(el(inst.tree, 'data-pl-add-count')), '17 / 30')
    await click(el(inst.tree, 'data-pl-add-save'))
    await settle()
    assert.deepEqual(store.calls.addPrompt, ['Fresh manual body'])
    assert.equal(el(inst.tree, 'data-pl-add-form'), undefined)
    assert.equal(el(inst.tree, 'data-pl-add').props['aria-expanded'], 'false')
    assert.equal(el(inst.tree, 'data-pl-add').props.disabled, false)
    assert.equal(textOf(el(inst.tree, 'data-pl-tab-status')), 'Prompt added to the library')
    assert.equal(el(inst.tree, 'data-pl-empty'), undefined)
    const cards = allEl(inst.tree, 'data-pl-card')
    assert.equal(cards.length, 1)
    assert.ok(find(cards[0], n => n.props && n.props['data-pl-title-pending'] === '1'), 'the new manual prompt is pending naming')
    assert.equal(store.getState().prompts[0].source, null)
  } finally {
    inst.unmount()
  }
})

test('PromptLibraryTab: empty-state Add opens the form; Cancel/Escape discard drafts, Ctrl+Enter saves', async () => {
  let seq = 0
  const store = makeManualStore({ prompts: [], limits: { maxPrompts: 10, maxBodyChars: 200, maxTitleChars: 60 } }, {
    addPrompt: async (body, s) => {
      seq += 1
      const created = pl('p_manual_' + String(seq), {
        body,
        titleState: 'pending',
        titleSource: undefined,
        titledAt: undefined,
        source: null,
        createdAt: FIXED_NOW + seq,
      })
      s.setState({ prompts: [created] })
      return { ok: true, created: true, deduped: false, savedAs: 'prompt', prompt: created }
    },
  })
  const inst = mount(I.PromptLibraryTab, { sessionId: 's1', store, t: tEn })
  try {
    await click(el(inst.tree, 'data-pl-add-empty'))
    let textarea = el(inst.tree, 'data-pl-add-body')
    assert.ok(textarea)
    assert.ok(textarea.props.ref.current.focusCalls >= 1, 'opening the form focuses the body textarea')
    await change(textarea, 'Discard by cancel')
    await click(el(inst.tree, 'data-pl-add-cancel'))
    assert.equal(el(inst.tree, 'data-pl-add-form'), undefined)

    await click(el(inst.tree, 'data-pl-add-empty'))
    assert.equal(el(inst.tree, 'data-pl-add-body').props.value, '', 'Cancel cleared the draft')
    await change(el(inst.tree, 'data-pl-add-body'), 'Discard by escape')
    const esc = makeEvent({ key: 'Escape' })
    el(inst.tree, 'data-pl-add-body').props.onKeyDown(esc.event)
    await settle()
    assert.equal(esc.calls.preventDefault, 1)
    assert.equal(esc.calls.stopPropagation, 1)
    assert.equal(el(inst.tree, 'data-pl-add-form'), undefined)

    await click(el(inst.tree, 'data-pl-add-empty'))
    assert.equal(el(inst.tree, 'data-pl-add-body').props.value, '', 'Escape cleared the draft')
    await change(el(inst.tree, 'data-pl-add-body'), 'Saved by shortcut')
    const enter = makeEvent({ key: 'Enter', ctrlKey: true })
    el(inst.tree, 'data-pl-add-body').props.onKeyDown(enter.event)
    await settle(); await settle()
    assert.equal(enter.calls.preventDefault, 1)
    assert.equal(enter.calls.stopPropagation, 1)
    assert.deepEqual(store.calls.addPrompt, ['Saved by shortcut'])
    assert.equal(el(inst.tree, 'data-pl-add-form'), undefined)
    assert.equal(textOf(el(inst.tree, 'data-pl-tab-status')), 'Prompt added to the library')
    assert.equal(allEl(inst.tree, 'data-pl-card').length, 1)
  } finally {
    inst.unmount()
  }
})

test('PromptLibraryTab: duplicate, network and corrupt add errors keep the form open and the draft intact', async () => {
  const store = makeManualStore({ prompts: [], limits: { maxPrompts: 10, maxBodyChars: 200, maxTitleChars: 60 } }, {
    addPrompt: async (body, s) => {
      if (body === 'Duplicate draft') {
        throw Object.assign(new Error('That prompt already exists in the library.'), { code: 'duplicate', status: 409, existingId: 'p_other' })
      }
      if (body === 'Network draft') throw Object.assign(new Error('offline'), { code: 'network', status: 0 })
      if (body === 'Corrupt draft') {
        s.setState({ status: 'error', corrupt: true, code: 'store-corrupt', error: 'damaged' })
        throw Object.assign(new Error('Prompt Library storage is damaged'), { code: 'store-corrupt', status: 409 })
      }
      throw new Error('unexpected body')
    },
  })
  const inst = mount(I.PromptLibraryTab, { sessionId: 's1', store, t: tEn })
  try {
    await click(el(inst.tree, 'data-pl-add'))
    await change(el(inst.tree, 'data-pl-add-body'), 'Duplicate draft')
    await click(el(inst.tree, 'data-pl-add-save'))
    await settle()
    assert.equal(store.calls.addPrompt.length, 1)
    assert.ok(el(inst.tree, 'data-pl-add-form'))
    assert.equal(textOf(el(inst.tree, 'data-pl-add-error')), 'That prompt already exists in the library.')
    assert.equal(el(inst.tree, 'data-pl-add-body').props.value, 'Duplicate draft')
    assert.equal(el(inst.tree, 'data-pl-add-save').props.disabled, false)

    await change(el(inst.tree, 'data-pl-add-body'), 'Network draft')
    await click(el(inst.tree, 'data-pl-add-save'))
    await settle()
    assert.equal(store.calls.addPrompt.length, 2)
    assert.ok(el(inst.tree, 'data-pl-add-form'))
    assert.equal(textOf(el(inst.tree, 'data-pl-add-error')), 'Could not reach the Prompt Library.')
    assert.equal(el(inst.tree, 'data-pl-add-body').props.value, 'Network draft')

    await change(el(inst.tree, 'data-pl-add-body'), 'Corrupt draft')
    await click(el(inst.tree, 'data-pl-add-save'))
    await settle(); await settle()
    assert.equal(store.calls.addPrompt.length, 3)
    assert.ok(el(inst.tree, 'data-pl-add-form'), 'corrupt error keeps the form open')
    assert.equal(el(inst.tree, 'data-pl-add-body').props.value, 'Corrupt draft', 'corrupt error keeps the draft')
    assert.ok(el(inst.tree, 'data-pl-corrupt'))
    assert.match(textOf(el(inst.tree, 'data-pl-add-error')), /prompts\.v1\.json is damaged/)
    assert.equal(el(inst.tree, 'data-pl-add-save').props.disabled, true)
    assert.equal(el(inst.tree, 'data-pl-add').props.disabled, true)
  } finally {
    inst.unmount()
  }
})

/* ---------------------------------------------------------- shared launcher -- */

test('shared PromptLibraryPanel backs both the tab and dialog; launcher slot registers order 900 and shows a live count', async () => {
  assert.equal(typeof I.PromptLibraryPanel, 'function')
  assert.ok((clientSource.match(/h\(PromptLibraryPanel,/g) ?? []).length >= 2, 'both the tab and dialog render the shared panel')
  const plugin = applyPlugin()
  try {
    const entry = plugin.registered.slots.find(slot => slot.def.name === 'conversation.input.right')
    assert.ok(entry, 'launcher slot registered')
    assert.equal(entry.def.order, 900)
    assert.equal(entry.def.locale, 'dsh-prompt-library')
    assert.equal(entry.def.id, 'prompt-library-launcher')
    assert.equal(entry.component, I.PromptLibraryLauncher)
    assert.deepEqual(entry.def.inject('session-launch'), { plSessionId: 'session-launch' })

    const prompts = [pl('p_a'), pl('p_b'), pl('p_c')]
    const store = makeManualStore({ prompts })
    const inst = mount(I.PromptLibraryLauncher, { store, ...entry.def.inject('session-launch'), t: tEn })
    try {
      const button = el(inst.tree, 'data-pl-launcher')
      assert.ok(button)
      assert.equal(button.props.type, 'button')
      assert.equal(button.props['aria-haspopup'], 'dialog')
      assert.equal(button.props['aria-expanded'], 'false')
      assert.equal(button.props['aria-label'], 'Prompts (3 saved)')
      assert.equal(textOf(el(inst.tree, 'data-pl-launcher-count')), '3')
      assert.match(textOf(button), /Prompts/)
      store.setState({ prompts: [...prompts, pl('p_d'), pl('p_e')] })
      await settle()
      assert.equal(textOf(el(inst.tree, 'data-pl-launcher-count')), '5')
      assert.equal(el(inst.tree, 'data-pl-launcher').props['aria-label'], 'Prompts (5 saved)')
    } finally {
      inst.unmount()
    }
  } finally {
    plugin.dispose()
  }
})

test('quick-open dialog portals into document.body, focuses search, and contains the shared panel add + card actions', async () => {
  const docEnv = installFakeDocument()
  try {
    const prompt = pl('p_dialog_one', { body: 'Dialog body', title: 'Dialog title' })
    const store = makeManualStore({ prompts: [prompt] })
    const inst = mount(I.PromptLibraryLauncher, { store, plSessionId: 'session-dialog', t: tEn })
    try {
      await click(el(inst.tree, 'data-pl-launcher'))
      const portalCall = ReactDOM.calls.portals.at(-1)
      assert.ok(portalCall)
      assert.equal(portalCall.container, docEnv.doc.body)
      const portal = find(inst.tree, node => node.__plPortal === true)
      assert.ok(portal, 'dialog is rendered through ReactDOM.createPortal')
      assert.equal(portal.container, docEnv.body)
      const dialog = el(inst.tree, 'data-pl-dialog')
      assert.ok(dialog)
      assert.equal(dialog.props.role, 'dialog')
      assert.equal(dialog.props['aria-modal'], 'true')
      assert.ok(dialog.props['aria-labelledby'])
      assert.ok(el(inst.tree, 'data-pl-dialog-backdrop'))
      assert.ok(el(inst.tree, 'data-pl-dialog-close'))
      assert.equal(el(inst.tree, 'data-pl-launcher').props['aria-expanded'], 'true')
      assert.ok(el(inst.tree, 'data-pl-tab'), 'dialog renders the same shared panel hooks as the tab')
      assert.ok(el(inst.tree, 'data-pl-panel', 'dialog'))

      const search = el(inst.tree, 'data-pl-search')
      assert.equal(search.props['aria-label'], 'Search prompts')
      assert.equal(search.props.placeholder, 'Search titles and prompts')
      assert.ok(search.props.ref.current.focusCalls >= 1, 'focus moves into the search box on open')
      assert.ok(el(inst.tree, 'data-pl-count'))
      assert.ok(el(inst.tree, 'data-pl-refresh'))
      assert.equal(textOf(el(inst.tree, 'data-pl-add')), 'Add prompt')
      const card = cardById(inst.tree, prompt.id)
      assert.ok(card)
      for (const hook of ['data-pl-insert', 'data-pl-edit', 'data-pl-regenerate', 'data-pl-delete']) {
        assert.ok(el(card, hook), `dialog card exposes ${hook}`)
      }

      await click(el(inst.tree, 'data-pl-add'))
      assert.ok(el(inst.tree, 'data-pl-add-form'), 'add form opens inside the dialog panel')
      assert.ok(el(inst.tree, 'data-pl-add-body'))
      assert.ok(el(inst.tree, 'data-pl-add-body').props.ref.current.focusCalls >= 1)
      assert.ok(el(inst.tree, 'data-pl-add-count'))
    } finally {
      inst.unmount()
    }
  } finally {
    docEnv.restore()
  }
})

test('quick-open dialog closes via Escape, backdrop itself and Close; focus returns to the trigger; unmount cleans up', async () => {
  const docEnv = installFakeDocument()
  try {
    const store = makeManualStore({ prompts: [pl('p_close')] })
    const inst = mount(I.PromptLibraryLauncher, { store, plSessionId: 'session-close', t: tEn })
    try {
      const triggerRef = el(inst.tree, 'data-pl-launcher').props.ref
      const focusCount = () => triggerRef.current.focusCalls || 0
      const open = async () => {
        await click(el(inst.tree, 'data-pl-launcher'))
        assert.ok(el(inst.tree, 'data-pl-dialog'))
      }

      await open()
      const backdrop = el(inst.tree, 'data-pl-dialog-backdrop')
      const child = { tagName: 'DIV' }
      const childClick = makeEvent({ target: child, currentTarget: backdrop })
      backdrop.props.onClick(childClick.event)
      await settle()
      assert.ok(el(inst.tree, 'data-pl-dialog'), 'clicking inside the dialog does not close it')

      const beforeBackdrop = focusCount()
      const back = makeEvent({ target: backdrop, currentTarget: backdrop })
      backdrop.props.onClick(back.event)
      await settle()
      assert.equal(el(inst.tree, 'data-pl-dialog'), undefined)
      assert.equal(focusCount(), beforeBackdrop + 1, 'backdrop close returns focus to the trigger')

      await open()
      const beforeEsc = focusCount()
      el(inst.tree, 'data-pl-dialog').props.onKeyDown(makeEvent({ key: 'Escape' }).event)
      await settle()
      assert.equal(el(inst.tree, 'data-pl-dialog'), undefined)
      assert.equal(focusCount(), beforeEsc + 1, 'Escape close returns focus to the trigger')

      await open()
      const beforeClose = focusCount()
      await click(el(inst.tree, 'data-pl-dialog-close'))
      assert.equal(el(inst.tree, 'data-pl-dialog'), undefined)
      assert.equal(focusCount(), beforeClose + 1, 'Close button returns focus to the trigger')

      await open()
      const beforeBackdropClick = focusCount()
      await click(el(inst.tree, 'data-pl-dialog-backdrop'))
      assert.equal(el(inst.tree, 'data-pl-dialog'), undefined, 'a plain backdrop click also closes')
      assert.equal(focusCount(), beforeBackdropClick + 1)

      await open()
      const beforeUnmount = focusCount()
      inst.unmount()
      assert.equal(inst.unmounted, true)
      assert.equal(focusCount(), beforeUnmount + 1, 'unmounting the launcher runs portal/dialog cleanup')
    } finally {
      inst.unmount()
    }
  } finally {
    docEnv.restore()
  }
})

test('quick-open dialog: empty search Escape reaches dialog close; non-empty search, add, edit and confirm Escapes cancel only the inner action', async () => {
  const docEnv = installFakeDocument()
  try {
    const prompt = pl('p_dialog_inner', { body: 'Inner body', title: 'Inner title' })
    const store = makeManualStore({ prompts: [prompt] })
    const inst = mount(I.PromptLibraryLauncher, { store, plSessionId: 'session-inner', t: tEn })
    const panelRoot = () => el(inst.tree, 'data-pl-panel', 'dialog')
    try {
      await click(el(inst.tree, 'data-pl-launcher'))
      await change(el(inst.tree, 'data-pl-search'), 'Inner')
      assert.equal(el(inst.tree, 'data-pl-search').props.value, 'Inner')
      const searchEsc = makeEvent({ key: 'Escape' })
      el(inst.tree, 'data-pl-search').props.onKeyDown(searchEsc.event)
      await settle()
      assert.equal(searchEsc.calls.preventDefault, 1)
      assert.equal(searchEsc.calls.stopPropagation, 1)
      assert.equal(el(inst.tree, 'data-pl-search').props.value, '')
      assert.ok(el(inst.tree, 'data-pl-dialog'), 'non-empty search Escape clears search without closing')

      const emptyEsc = makeEvent({ key: 'Escape' })
      el(inst.tree, 'data-pl-search').props.onKeyDown(emptyEsc.event)
      assert.equal(emptyEsc.calls.preventDefault, 0)
      assert.equal(emptyEsc.calls.stopPropagation, 0, 'empty search leaves Escape for the panel/dialog')

      await click(el(inst.tree, 'data-pl-add'))
      assert.ok(el(inst.tree, 'data-pl-add-form'))
      let esc = makeEvent({ key: 'Escape' })
      panelRoot().props.onKeyDown(esc.event)
      await settle()
      assert.equal(esc.calls.preventDefault, 1)
      assert.equal(esc.calls.stopPropagation, 1)
      assert.equal(el(inst.tree, 'data-pl-add-form'), undefined, 'panel Escape cancels the add form')
      assert.ok(el(inst.tree, 'data-pl-dialog'), 'inner add cancellation keeps the dialog open')

      await click(el(inst.tree, 'data-pl-add'))
      await change(el(inst.tree, 'data-pl-add-body'), 'Draft to discard')
      await click(el(inst.tree, 'data-pl-add-cancel'))
      await click(el(inst.tree, 'data-pl-add'))
      assert.equal(el(inst.tree, 'data-pl-add-body').props.value, '')
      await click(el(inst.tree, 'data-pl-add-cancel'))

      await click(el(cardById(inst.tree, prompt.id), 'data-pl-edit'))
      assert.ok(el(cardById(inst.tree, prompt.id), 'data-pl-editor'))
      esc = makeEvent({ key: 'Escape' })
      panelRoot().props.onKeyDown(esc.event)
      await settle()
      assert.equal(esc.calls.stopPropagation, 1)
      assert.equal(el(cardById(inst.tree, prompt.id), 'data-pl-editor'), undefined)
      assert.ok(el(inst.tree, 'data-pl-dialog'), 'inner edit cancellation keeps the dialog open')

      await click(el(cardById(inst.tree, prompt.id), 'data-pl-delete'))
      assert.ok(el(cardById(inst.tree, prompt.id), 'data-pl-confirm'))
      esc = makeEvent({ key: 'Escape' })
      panelRoot().props.onKeyDown(esc.event)
      await settle()
      assert.equal(esc.calls.stopPropagation, 1)
      assert.equal(el(cardById(inst.tree, prompt.id), 'data-pl-confirm'), undefined)
      assert.ok(el(inst.tree, 'data-pl-dialog'), 'inner confirm cancellation keeps the dialog open')

      const triggerRef = el(inst.tree, 'data-pl-launcher').props.ref
      const before = triggerRef.current.focusCalls || 0
      el(inst.tree, 'data-pl-dialog').props.onKeyDown(makeEvent({ key: 'Escape' }).event)
      await settle()
      assert.equal(el(inst.tree, 'data-pl-dialog'), undefined)
      assert.equal(triggerRef.current.focusCalls || 0, before + 1)
    } finally {
      inst.unmount()
    }
  } finally {
    docEnv.restore()
  }
})

test('quick-open dialog: manual add succeeds inside the panel and keeps the dialog open', async () => {
  const docEnv = installFakeDocument()
  try {
    const added = pl('p_dialog_added', {
      body: 'Dialog manual prompt',
      titleState: 'pending',
      titleSource: undefined,
      titledAt: undefined,
      source: null,
      createdAt: FIXED_NOW + 20,
    })
    const store = makeManualStore({ prompts: [] }, {
      addPrompt: async (body, s) => {
        s.setState({ prompts: [added], count: 1 })
        return { ok: true, created: true, deduped: false, savedAs: 'prompt', prompt: added }
      },
    })
    const inst = mount(I.PromptLibraryLauncher, { store, plSessionId: 'session-add', t: tEn })
    try {
      await click(el(inst.tree, 'data-pl-launcher'))
      await click(el(inst.tree, 'data-pl-add'))
      await change(el(inst.tree, 'data-pl-add-body'), 'Dialog manual prompt')
      await click(el(inst.tree, 'data-pl-add-save'))
      await settle()
      assert.deepEqual(store.calls.addPrompt, ['Dialog manual prompt'])
      assert.equal(el(inst.tree, 'data-pl-add-form'), undefined)
      assert.ok(el(inst.tree, 'data-pl-dialog'), 'dialog stays open after a successful add')
      assert.equal(textOf(el(inst.tree, 'data-pl-tab-status')), 'Prompt added to the library')
      const card = find(inst.tree, node => node.props && node.props['data-pl-card'] === '1')
      assert.ok(card)
      assert.equal(card.props['data-pl-id'], 'p_dialog_added')
      assert.ok(find(card, node => node.props && node.props['data-pl-title-pending'] === '1'))
      assert.equal(store.getState().prompts[0].source, null)
    } finally {
      inst.unmount()
    }
  } finally {
    docEnv.restore()
  }
})

test('quick-open dialog: insert uses the launcher session composer, closes the dialog, and leaves composer focus intact', async () => {
  const log = { scope: [], capture: 0, insert: [], focus: 0, submit: 0 }
  const span = { start: 2, end: 4, draftRev: 7 }
  const input = {
    actions: {
      captureInsertion() { log.capture += 1; return span },
      insertText(text, capturedSpan) { log.insert.push({ text, span: capturedSpan }); return true },
      submit() { log.submit += 1 },
    },
    focus() { log.focus += 1 },
  }
  const plugin = applyPlugin({
    sessions: { scope(id) { log.scope.push(id); return { bail() { return false } } } },
    conversation: { input: { for: () => input } },
  })
  const docEnv = installFakeDocument()
  const prompt = pl('p_dialog_insert', { body: 'Insert from dialog' })
  const store = makeManualStore({ prompts: [prompt] })
  const entry = plugin.registered.slots.find(slot => slot.def.name === 'conversation.input.right')
  const inst = mount(I.PromptLibraryLauncher, { store, ...entry.def.inject('session-dialog'), t: tEn })
  try {
    const triggerRef = el(inst.tree, 'data-pl-launcher').props.ref
    const before = triggerRef.current.focusCalls || 0
    await click(el(inst.tree, 'data-pl-launcher'))
    await settle()
    assert.ok(el(inst.tree, 'data-pl-dialog'))
    await click(el(cardById(inst.tree, prompt.id), 'data-pl-insert'))
    await settle(); await settle()
    assert.deepEqual(log.scope, ['session-dialog'])
    assert.equal(log.capture, 1)
    assert.deepEqual(log.insert, [{ text: 'Insert from dialog', span }])
    assert.equal(log.focus, 1, 'insertPrompt focuses the composer')
    assert.equal(log.submit, 0, 'inserting never submits')
    assert.equal(el(inst.tree, 'data-pl-dialog'), undefined)
    assert.equal(triggerRef.current.focusCalls || 0, before, 'trigger focus is not restored after a successful insert')
    assert.equal(log.focus, 1, 'composer focus is not overridden by the closing dialog')
  } finally {
    inst.unmount()
    plugin.dispose()
    docEnv.restore()
  }
})
