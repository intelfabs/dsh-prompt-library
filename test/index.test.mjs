import assert from 'node:assert/strict'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import test from 'node:test'
import { createFakeLlm, titleStream } from './helpers/fakes.mjs'
import {
  cleanup, FIXED_NOW, httpJson, makePendingRecord, makeTempDir, startRouteServer, waitFor,
} from './helpers/fixtures.mjs'
import { loadHostModules, requireExport } from './helpers/surface.mjs'

await import('./helpers/dsh-resolve.mjs')
const index = await import('../index.js')
const modules = await loadHostModules()
const createPromptStore = requireExport(modules, 'createPromptStore')

function createFakeCordis({ llm, auxiliaryModel, webServer } = {}) {
  const services = { llm, auxiliaryModel, webServer }
  const disposers = []
  const makeCtx = (overrides = {}) => {
    const ctx = {
      ...overrides,
      fiber: { entry: { options: { id: 'dsh-prompt-library' } } },
      logger: { warn() {}, info() {}, error() {}, debug() {} },
      get: name => (services[name] !== undefined ? services[name] : overrides[name]),
      effect(fn) {
        if (typeof fn !== 'function') return undefined
        const dispose = fn()
        if (typeof dispose === 'function') disposers.push(dispose)
        return dispose
      },
      inject(names, cb) {
        const extra = {}
        for (const name of names) extra[name] = services[name]
        const child = makeCtx({ ...overrides, ...extra })
        cb(child)
        return { await: async () => undefined }
      },
      on() { return () => {} },
    }
    return ctx
  }
  return { ctx: makeCtx(), disposers, services }
}

function createFakeAuxiliaryModel() {
  const captured = { checked: [], registered: [], selected: [] }
  const tasks = new Map()
  return {
    captured,
    tasks,
    preferences: new Map(),
    checkDeclaration(descriptor) { captured.checked.push(descriptor) },
    register(descriptor) {
      captured.registered.push(descriptor)
      tasks.set(descriptor.id, [descriptor])
      return () => tasks.delete(descriptor.id)
    },
    select(descriptor) {
      captured.selected.push(descriptor.id)
      return { route: { provider: 'stub-provider', model: 'stub-model' }, configure: controls => controls }
    },
  }
}

test('apply() binds both auxiliary tasks with exact metadata, configures limits/paths and registers routes', async t => {
  const home = await makeTempDir('dsh-prompt-library-index-')
  t.after(() => cleanup(home))
  const auxiliaryModel = createFakeAuxiliaryModel()
  const captured = auxiliaryModel.captured
  const registrations = []
  const webServer = {
    register(registration) { registrations.push(registration); return () => { registration.disposed = true } },
  }
  const llm = createFakeLlm()
  const { ctx, disposers } = createFakeCordis({ llm, auxiliaryModel, webServer })

  assert.equal(index.name, 'dsh-prompt-library')
  const handles = index.apply(ctx, { home, limits: { titleConcurrency: 1, maxPrompts: 7, selectorTimeoutMs: 1234 } })

  // AuxiliaryModel.bindSlot contract (proven through the real installed implementation).
  assert.equal(captured.checked.length, 2)
  assert.equal(captured.registered.length, 2)
  const descriptor = captured.registered[0]
  const selectorDescriptor = captured.registered[1]
  assert.equal(captured.checked[0], descriptor)
  assert.equal(captured.checked[1], selectorDescriptor)
  assert.equal(descriptor.id, 'prompt-title')
  assert.equal(descriptor.defaultModel, 'auxiliary')
  assert.equal(descriptor.defaultEffort, 'lowest')
  assert.equal(descriptor.settingsNs, 'auxiliary-model-prompt-title')
  assert.equal(descriptor.rowId, 'dsh-prompt-library', 'rowId derives from ctx.fiber.entry.options.id')
  assert.equal(descriptor.label.en, 'Prompt titles')
  assert.equal(descriptor.label.zh, '提示词标题')
  assert.equal(selectorDescriptor.id, 'prompt-extract')
  assert.equal(selectorDescriptor.defaultModel, 'auxiliary')
  assert.equal(selectorDescriptor.defaultEffort, 'lowest')
  assert.equal(selectorDescriptor.settingsNs, 'auxiliary-model-prompt-extract')
  assert.equal(selectorDescriptor.rowId, 'dsh-prompt-library', 'rowId derives from ctx.fiber.entry.options.id')
  assert.equal(selectorDescriptor.label.en, 'Prompt selection')
  assert.equal(selectorDescriptor.label.zh, '提示词选择')
  for (const locale of ['ja', 'de', 'es', 'fr', 'pt', 'ru']) {
    assert.equal(typeof selectorDescriptor.label[locale], 'string', `selector label.${locale}`)
    assert.ok(selectorDescriptor.label[locale].trim().length > 0, `selector label.${locale} nonblank`)
  }
  assert.equal(auxiliaryModel.tasks.get('prompt-title')[0], descriptor)
  assert.equal(auxiliaryModel.tasks.get('prompt-extract')[0], selectorDescriptor)
  assert.equal(typeof handles.slot.resolve, 'function')

  // Paths and limits.
  assert.equal(handles.home, home)
  assert.equal(handles.stateDir, join(home, 'dsh-prompt-library'))
  assert.equal(handles.filePath, join(home, 'dsh-prompt-library', 'prompts.v1.json'))
  assert.equal(handles.limits.titleConcurrency, 1)
  assert.equal(handles.limits.maxPrompts, 7)
  assert.equal(handles.limits.maxBodyChars, 50000)
  assert.equal(handles.limits.selectorTimeoutMs, 1234)
  assert.equal(handles.limits.selectorMaxTokens, 64)
  assert.equal(handles.limits.selectorMaxInputChars, 6000)

  // Handles returned for tests.
  for (const key of ['store', 'titles', 'routes', 'slot', 'selectorSlot', 'selector']) {
    assert.equal(typeof handles[key], 'object', key)
  }
  assert.notEqual(handles.slot, handles.selectorSlot, 'each auxiliary task has its own slot handle')
  assert.equal(typeof handles.selectorSlot.resolve, 'function')
  assert.equal(typeof handles.selector.select, 'function')
  assert.equal(handles.store.filePath, handles.filePath)
  for (const method of ['load', 'list', 'get', 'save', 'updateBody', 'delete', 'setTitlePending', 'finalizeTitle']) {
    assert.equal(typeof handles.store[method], 'function', `store.${method}`)
  }
  for (const method of ['start', 'dispose', 'schedule', 'ensureScheduled', 'supersede', 'drop', 'whenIdle']) {
    assert.equal(typeof handles.titles[method], 'function', `titles.${method}`)
  }
  assert.equal(typeof handles.routes.handle, 'function')

  // webServer registration on the existing server: prefix + handler.
  assert.equal(registrations.length, 1)
  assert.equal(registrations[0].kind, 'prefix')
  assert.equal(registrations[0].path, '/plugins/dsh-prompt-library')
  assert.equal(typeof registrations[0].handler, 'function')

  // Drive the registered handler end-to-end over real HTTP.
  const server = await startRouteServer((req, res) => registrations[0].handler(req, res))
  t.after(() => server.close())
  const health = await httpJson(`${server.base}/plugins/dsh-prompt-library/health`)
  assert.equal(health.status, 200)
  assert.equal(health.json.ok, true)
  assert.equal(health.json.version, '0.2.0')
  assert.equal(health.json.storage, 'ok')
  assert.equal(health.json.limits.maxPrompts, 7)
  assert.equal(health.json.titleTask.id, 'prompt-title')
  assert.equal(health.json.titleTask.settingsNs, 'auxiliary-model-prompt-title')
  assert.deepEqual(health.json.selectionTask, {
    id: 'prompt-extract',
    settingsNs: 'auxiliary-model-prompt-extract',
    defaultModel: 'auxiliary',
    defaultEffort: 'lowest',
  })

  // The returned handles resolve through their own bound task.
  const titleRoute = await handles.slot.resolve()
  assert.equal(titleRoute.route.model, 'stub-model')
  assert.equal(captured.selected.at(-1), 'prompt-title')
  const selectorRoute = await handles.selectorSlot.resolve()
  assert.equal(selectorRoute.route.model, 'stub-model')
  assert.equal(captured.selected.at(-1), 'prompt-extract')

  // Dispose through the registered effects: title queue stops and webServer unregisters.
  for (const dispose of disposers) dispose()
  assert.equal(registrations[0].disposed, true)
  const saved = await handles.store.save({ body: 'After dispose this must stay pending', source: null })
  handles.titles.schedule(saved.prompt.id)
  await new Promise(resolve => setTimeout(resolve, 25))
  assert.equal(llm.record.prepares.length, 0, 'no title jobs run after plugin disposal')
  assert.equal((await handles.store.get(saved.prompt.id)).titleState, 'pending')
})

test('apply() honors config.stateDir, config.filePath and resumes pending records on startup', async t => {
  const home = await makeTempDir('dsh-prompt-library-index2-')
  t.after(() => cleanup(home))
  const customStateDir = join(home, 'custom-state')
  await mkdir(customStateDir, { recursive: true })
  const pending = makePendingRecord({ id: 'p_00000000-0000-4000-8000-0000000000c1', body: 'Pending before plugin startup', source: null })
  const filePath = join(home, 'elsewhere', 'prompts.v1.json')
  await mkdir(join(home, 'elsewhere'), { recursive: true })
  await writeFile(filePath, JSON.stringify({ version: 1, updatedAt: FIXED_NOW, prompts: [pending] }), 'utf8')

  const llm = createFakeLlm({ title: 'Resumed Through Apply' })
  const { ctx, disposers } = createFakeCordis({
    llm,
    auxiliaryModel: createFakeAuxiliaryModel(),
    webServer: { register() { return () => undefined } },
  })
  const handles = index.apply(ctx, { home, stateDir: customStateDir, filePath })
  t.after(() => { for (const dispose of disposers) { try { dispose() } catch { /* ignore */ } } })
  assert.equal(handles.stateDir, customStateDir)
  assert.equal(handles.filePath, filePath)
  assert.equal(handles.store.filePath, filePath)

  await waitFor(async () => (await handles.store.get(pending.id))?.titleState === 'ready', { timeoutMs: 2500, label: 'startup resume' })
  const record = await handles.store.get(pending.id)
  assert.equal(record.title, 'Resumed Through Apply')
  assert.equal(record.titleSource, 'auxiliary')
  assert.equal(llm.record.prepares.length, 1)
  const onDisk = JSON.parse(await readFile(filePath, 'utf8'))
  assert.equal(onDisk.prompts[0].titleState, 'ready')
  assert.equal(onDisk.prompts[0].title, 'Resumed Through Apply')
})

test('apply() resolves a separate store instance per call and uses defaults when limits are omitted', async t => {
  const home = await makeTempDir('dsh-prompt-library-index3-')
  t.after(() => cleanup(home))
  const make = () => createFakeCordis({
    llm: createFakeLlm({ stream: () => titleStream('x') }),
    auxiliaryModel: createFakeAuxiliaryModel(),
    webServer: { register() { return () => undefined } },
  })
  const a = make()
  const first = index.apply(a.ctx, { home })
  assert.equal(first.filePath, join(home, 'dsh-prompt-library', 'prompts.v1.json'))
  assert.equal(first.limits.maxPrompts, 500)
  assert.equal(first.limits.titleTimeoutMs, 15000)
  assert.equal(first.limits.selectorTimeoutMs, 4000)
  assert.equal(first.limits.selectorMaxTokens, 64)
  assert.equal(first.limits.selectorMaxInputChars, 6000)
  const saved = await first.store.save({ body: 'One plugin instance writes', source: null })
  assert.equal(saved.created, true)
  // A second plugin instance applied after the write loads the same on-disk record.
  const b = make()
  const second = index.apply(b.ctx, { home })
  t.after(() => { for (const dispose of [...a.disposers, ...b.disposers]) { try { dispose() } catch { /* ignore */ } } })
  assert.notEqual(first.store, second.store)
  assert.deepEqual((await second.store.list()).map(record => record.id), [saved.prompt.id])
})

test('a fresh store module against a missing file is consistent with index defaults (no state created by apply alone)', async t => {
  const home = await makeTempDir('dsh-prompt-library-index4-')
  t.after(() => cleanup(home))
  const { ctx, disposers } = createFakeCordis({
    llm: createFakeLlm(),
    auxiliaryModel: createFakeAuxiliaryModel(),
    webServer: { register() { return () => undefined } },
  })
  const handles = index.apply(ctx, { home })
  t.after(() => { for (const dispose of disposers) { try { dispose() } catch { /* ignore */ } } })
  await handles.titles.start()
  await handles.titles.whenIdle()
  assert.deepEqual(await handles.store.list(), [])
  await assert.rejects(() => readFile(handles.filePath, 'utf8'), { code: 'ENOENT' })
  // A standalone store with the same directory behaves identically.
  const standalone = createPromptStore({ stateDir: handles.stateDir })
  assert.deepEqual(await standalone.list(), [])
})
