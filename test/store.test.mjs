import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import test from 'node:test'
import {
  cleanup, FIXED_NOW, makeFallbackRecord, makePendingRecord, makeRecord, makeTempDir, normalizeBody, readStoreFile,
  sha256, writeStoreFile,
} from './helpers/fixtures.mjs'
import { loadHostModules, requireExport } from './helpers/surface.mjs'

const modules = await loadHostModules()
const createPromptStore = requireExport(modules, 'createPromptStore')
const StoreError = requireExport(modules, 'StoreError')
const DEFAULT_LIMITS = requireExport(modules, 'DEFAULT_LIMITS')
const fallbackTitle = requireExport(modules, 'fallbackTitle')

async function setupStore(t, { limits, existing } = {}) {
  const root = await makeTempDir('dsh-prompt-library-store-')
  t.after(() => cleanup(root))
  const stateDir = join(root, 'dsh-prompt-library')
  if (existing !== undefined) {
    await writeStoreFile(stateDir, existing.prompts ?? [], existing.envelope ?? {})
  }
  const store = createPromptStore({ stateDir, limits })
  return { root, stateDir, store, filePath: join(stateDir, 'prompts.v1.json') }
}

const rejectsWithCode = (promise, code) => assert.rejects(promise, error => {
  assert.ok(error instanceof StoreError, `expected StoreError, got ${error?.name}: ${error?.message}`)
  assert.equal(error.code, code)
  return true
})

const messageSource = (sessionId = 'session-test-1', messageId = 'message-test-1') => ({ kind: 'message', sessionId, messageId })

test('a missing file is a valid empty store and reads do not create it', async t => {
  const { store, filePath } = await setupStore(t)
  assert.deepEqual(await store.load(), [])
  assert.deepEqual(await store.list(), [])
  assert.equal(await store.get('p_00000000-0000-4000-8000-000000000000'), undefined)
  await store.whenIdle()
  assert.equal(existsSync(filePath), false, 'reads must not create the state file')
})

test('save round-trips atomically: normalized body, pending record, hash, fallback title and durable envelope', async t => {
  const { store, stateDir, filePath } = await setupStore(t)
  const result = await store.save({ body: 'Line A\r\nLine B\rLine C', source: messageSource() })
  assert.equal(result.created, true)
  assert.equal(result.deduped, false)
  const prompt = result.prompt
  assert.match(prompt.id, /^p_[0-9a-f-]{36}$/)
  assert.equal(prompt.body, 'Line A\nLine B\nLine C')
  assert.equal(prompt.bodyHash, sha256('Line A\nLine B\nLine C'))
  assert.equal(prompt.title, fallbackTitle('Line A\nLine B\nLine C'))
  assert.equal(prompt.titleState, 'pending')
  assert.equal('titleSource' in prompt, false)
  assert.equal('titledAt' in prompt, false)
  assert.equal('titleError' in prompt, false)
  assert.equal(prompt.source.kind, 'message')
  assert.equal(prompt.source.messageId, 'message-test-1')
  assert.ok(Number.isSafeInteger(prompt.createdAt))
  assert.equal(prompt.updatedAt, prompt.createdAt)

  const raw = await readFile(filePath, 'utf8')
  const envelope = JSON.parse(raw)
  assert.equal(envelope.version, 1)
  assert.ok(Number.isSafeInteger(envelope.updatedAt))
  assert.deepEqual(envelope.prompts, [prompt])
  assert.deepEqual((await readdir(stateDir)).filter(name => name.includes('.tmp-')), [], 'no temp files left behind')

  // A fresh store instance reads the same record back.
  const reopened = createPromptStore({ stateDir })
  assert.deepEqual(await reopened.list(), [prompt])
  assert.deepEqual(await reopened.get(prompt.id), prompt)

  // Returned records are copies; mutating them cannot corrupt store state.
  prompt.body = 'mutated'
  assert.equal((await store.get(result.prompt.id)).body, 'Line A\nLine B\nLine C')
  assert.equal((await store.list())[0].body, 'Line A\nLine B\nLine C')
})

test('content-hash dedupe returns the existing prompt without writing or resetting its title', async t => {
  const { store, filePath } = await setupStore(t)
  const first = await store.save({ body: 'Dedupe target\r\n', source: messageSource('session-a', 'message-a') })
  const settled = await store.finalizeTitle(first.prompt.id, () => ({ title: 'Ready Title', titleState: 'ready', titleSource: 'auxiliary' }))
  assert.equal(settled.changed, true)
  const fileBefore = await readFile(filePath, 'utf8')
  const before = await store.get(first.prompt.id)

  // same hash after line-ending normalization, different source -> still deduped, original source preserved
  const second = await store.save({ body: 'Dedupe target\n', source: messageSource('session-b', 'message-b') })
  assert.equal(second.created, false)
  assert.equal(second.deduped, true)
  assert.equal(second.prompt.id, first.prompt.id)
  assert.equal(second.prompt.titleState, 'ready')
  assert.equal(second.prompt.title, 'Ready Title')
  assert.equal(second.prompt.titledAt, before.titledAt)
  assert.equal(second.prompt.updatedAt, before.updatedAt)
  assert.deepEqual(second.prompt.source, { kind: 'message', sessionId: 'session-a', messageId: 'message-a' })
  assert.equal(await readFile(filePath, 'utf8'), fileBefore, 'dedupe must perform no disk write')
})

test('concurrent saves are serialized without lost updates', async t => {
  const { store, filePath } = await setupStore(t)
  const bodies = Array.from({ length: 16 }, (_, index) => `Concurrent prompt number ${index}`)
  const results = await Promise.all(bodies.map(body => store.save({ body, source: null })))
  assert.ok(results.every(result => result.created === true && result.deduped === false))
  const ids = new Set(results.map(result => result.prompt.id))
  assert.equal(ids.size, 16, 'each save gets its own id')
  const list = await store.list()
  assert.equal(list.length, 16)
  assert.deepEqual(new Set(list.map(record => record.body)), new Set(bodies))
  // newest createdAt first, id ascending on ties — and timestamps strictly increase per mutation
  for (let i = 1; i < list.length; i += 1) {
    assert.ok(list[i - 1].createdAt >= list[i].createdAt)
    if (list[i - 1].createdAt === list[i].createdAt) assert.ok(list[i - 1].id < list[i].id)
  }
  const envelope = JSON.parse(await readFile(filePath, 'utf8'))
  assert.equal(envelope.prompts.length, 16)
  assert.deepEqual(new Set(envelope.prompts.map(record => record.bodyHash)).size, 16)
})

test('list sorts by createdAt descending then id ascending', async t => {
  const base = makeRecord({
    createdAt: FIXED_NOW, updatedAt: FIXED_NOW, titledAt: FIXED_NOW,
  })
  const a = { ...base, id: 'p_00000000-0000-4000-8000-00000000000a', body: 'Body A', bodyHash: sha256('Body A') }
  const b = { ...base, id: 'p_00000000-0000-4000-8000-00000000000b', body: 'Body B', bodyHash: sha256('Body B') }
  const older = makeRecord({
    id: 'p_00000000-0000-4000-8000-00000000000c', body: 'Older body', createdAt: FIXED_NOW - 5000, updatedAt: FIXED_NOW - 5000, titledAt: FIXED_NOW - 5000,
  })
  const newer = makeRecord({
    id: 'p_00000000-0000-4000-8000-00000000000d', body: 'Newer body', createdAt: FIXED_NOW + 5000, updatedAt: FIXED_NOW + 5000, titledAt: FIXED_NOW + 5000,
  })
  const { store } = await setupStore(t, { existing: { prompts: [older, b, newer, a] } })
  const list = await store.list()
  assert.deepEqual(list.map(record => record.body), ['Newer body', 'Body A', 'Body B', 'Older body'])
})

test('updateBody requeues titles, no-ops on identical normalized bodies and rejects duplicates', async t => {
  const { store, filePath } = await setupStore(t)
  const first = await store.save({ body: 'Original body', source: null })
  const id = first.prompt.id
  const ready = await store.finalizeTitle(id, () => ({ title: 'Original title', titleState: 'ready', titleSource: 'auxiliary' }))
  assert.equal(ready.prompt.titleState, 'ready')

  // identical normalized body: no change, no write, no title reset
  const fileBefore = await readFile(filePath, 'utf8')
  const noop = await store.updateBody(id, 'Original body')
  assert.equal(noop.changed, false)
  assert.equal(noop.prompt.titleState, 'ready')
  assert.equal(noop.prompt.titledAt, ready.prompt.titledAt)
  assert.equal(noop.prompt.updatedAt, ready.prompt.updatedAt)
  assert.equal(await readFile(filePath, 'utf8'), fileBefore)

  // changed body: pending, previous title temporarily kept, title metadata cleared
  const changed = await store.updateBody(id, 'Changed body\r\nSecond line')
  assert.equal(changed.changed, true)
  assert.equal(changed.prompt.id, id)
  assert.equal(changed.prompt.body, 'Changed body\nSecond line')
  assert.equal(changed.prompt.bodyHash, sha256('Changed body\nSecond line'))
  assert.equal(changed.prompt.titleState, 'pending')
  assert.equal(changed.prompt.title, 'Original title')
  assert.equal('titleSource' in changed.prompt, false)
  assert.equal('titleError' in changed.prompt, false)
  assert.equal('titledAt' in changed.prompt, false)
  assert.equal(changed.prompt.createdAt, first.prompt.createdAt)
  assert.ok(changed.prompt.updatedAt > ready.prompt.updatedAt)

  const second = await store.save({ body: 'Second body', source: null })
  await assert.rejects(
    () => store.updateBody(second.prompt.id, 'Changed body\nSecond line'),
    error => error instanceof StoreError && error.code === 'DUPLICATE_BODY'
      && error.existingId === id && error.message === 'That prompt already exists in the library.',
  )
  assert.equal((await store.get(second.prompt.id)).body, 'Second body', 'rejected duplicate changes nothing')

  await rejectsWithCode(store.updateBody('p_00000000-0000-4000-8000-000000000000', 'x'), 'PROMPT_NOT_FOUND')
  await rejectsWithCode(store.updateBody(second.prompt.id, '   \n\t'), 'INVALID_BODY')
  await rejectsWithCode(store.updateBody(second.prompt.id, 42), 'INVALID_BODY')
})

test('manual titles persist as user-authored, survive body edits, and regeneration can replace them', async t => {
  const { store, stateDir, filePath } = await setupStore(t)
  const saved = await store.save({ body: 'Original body', source: null })
  const id = saved.prompt.id
  const automatic = await store.finalizeTitle(id, () => ({
    title: 'Automatic title', titleState: 'ready', titleSource: 'auxiliary',
  }))

  const manual = await store.updateTitle(id, '  My   chosen\r\ntitle  ')
  assert.equal(manual.changed, true)
  assert.equal(manual.titleChanged, true)
  assert.equal(manual.bodyChanged, false)
  assert.equal(manual.prompt.title, 'My chosen title')
  assert.equal(manual.prompt.titleState, 'ready')
  assert.equal(manual.prompt.titleSource, 'user')
  assert.equal(manual.prompt.body, 'Original body')
  assert.equal(manual.prompt.bodyHash, saved.prompt.bodyHash)
  assert.ok(manual.prompt.titledAt >= automatic.prompt.titledAt)
  assert.equal('titleError' in manual.prompt, false)
  assert.deepEqual(JSON.parse(await readFile(filePath, 'utf8')).prompts, [manual.prompt])

  // The new provenance/hash shape is accepted by a fresh store instance.
  const reopened = createPromptStore({ stateDir })
  assert.deepEqual(await reopened.get(id), manual.prompt)

  // A body-only edit preserves a user title instead of starting automatic naming.
  const bodyEdit = await store.updateBody(id, 'Edited body only')
  assert.equal(bodyEdit.changed, true)
  assert.equal(bodyEdit.bodyChanged, true)
  assert.equal(bodyEdit.titleChanged, false)
  assert.equal(bodyEdit.prompt.body, 'Edited body only')
  assert.equal(bodyEdit.prompt.title, 'My chosen title')
  assert.equal(bodyEdit.prompt.titleState, 'ready')
  assert.equal(bodyEdit.prompt.titleSource, 'user')
  assert.equal(bodyEdit.prompt.titledAt, manual.prompt.titledAt)

  // A combined edit changes both fields in one durable write.
  const both = await store.updatePrompt(id, { title: 'Both changed', body: 'Final body' })
  assert.equal(both.changed, true)
  assert.equal(both.titleChanged, true)
  assert.equal(both.bodyChanged, true)
  assert.equal(both.prompt.title, 'Both changed')
  assert.equal(both.prompt.body, 'Final body')
  assert.equal(both.prompt.titleSource, 'user')

  // Explicitly naming an automatic title locks in the displayed wording even
  // when the submitted text equals the generated value.
  const second = await store.save({ body: 'Another body', source: null })
  await store.finalizeTitle(second.prompt.id, () => ({
    title: 'Generated title', titleState: 'ready', titleSource: 'auxiliary',
  }))
  const locked = await store.updateTitle(second.prompt.id, 'Generated title')
  assert.equal(locked.changed, true)
  assert.equal(locked.titleChanged, true)
  assert.equal(locked.prompt.titleSource, 'user')

  // Regeneration remains available: pending clears the old provenance and a
  // later settlement restores an auxiliary title.
  const pending = await store.setTitlePending(id)
  assert.equal(pending.titleState, 'pending')
  assert.equal(pending.title, 'Both changed')
  assert.equal('titleSource' in pending, false)
  assert.equal('titledAt' in pending, false)
  const regenerated = await store.finalizeTitle(id, current => {
    assert.equal(current.titleState, 'pending')
    return { title: 'Regenerated title', titleState: 'ready', titleSource: 'auxiliary' }
  })
  assert.equal(regenerated.prompt.title, 'Regenerated title')
  assert.equal(regenerated.prompt.titleSource, 'auxiliary')

  const fileBefore = await readFile(filePath, 'utf8')
  await rejectsWithCode(store.updateTitle(id, ' \n\t '), 'EMPTY_TITLE')
  await rejectsWithCode(store.updateTitle(id, 'x'.repeat(61)), 'TITLE_TOO_LONG')
  await rejectsWithCode(store.updateTitle(id, 42), 'INVALID_TITLE')
  await rejectsWithCode(store.updateTitle('p_00000000-0000-4000-8000-000000000000', 'Missing'), 'PROMPT_NOT_FOUND')
  assert.equal(await readFile(filePath, 'utf8'), fileBefore, 'rejected manual titles do not write')
})

test('setTitlePending re-queues a ready or fallback record and clears settlement metadata', async t => {
  const { store } = await setupStore(t)
  const { prompt } = await store.save({ body: 'Regenerate me', source: null })
  const ready = await store.finalizeTitle(prompt.id, () => ({ title: 'First title', titleState: 'ready', titleSource: 'auxiliary' }))
  const pending = await store.setTitlePending(prompt.id)
  assert.equal(pending.titleState, 'pending')
  assert.equal(pending.title, 'First title', 'previous title is retained while pending')
  assert.equal('titleSource' in pending, false)
  assert.equal('titledAt' in pending, false)
  assert.equal('titleError' in pending, false)
  assert.equal(pending.createdAt, prompt.createdAt)
  assert.ok(pending.updatedAt >= ready.prompt.updatedAt)

  const fallback = await store.finalizeTitle(prompt.id, () => ({
    title: 'Fallback title', titleState: 'fallback', titleSource: 'fallback', titleError: 'boom',
  }))
  assert.equal(fallback.prompt.titleState, 'fallback')
  assert.equal(fallback.prompt.titleSource, 'fallback')
  assert.equal(fallback.prompt.titleError, 'boom')
  const pendingAgain = await store.setTitlePending(prompt.id)
  assert.equal(pendingAgain.titleState, 'pending')
  assert.equal('titleError' in pendingAgain, false)
  await rejectsWithCode(store.setTitlePending('p_00000000-0000-4000-8000-000000000000'), 'PROMPT_NOT_FOUND')
})

test('delete removes a record persistently and rejects unknown ids', async t => {
  const { store, filePath } = await setupStore(t)
  const a = await store.save({ body: 'Keep this one', source: null })
  const b = await store.save({ body: 'Delete this one', source: null })
  const result = await store.delete(b.prompt.id)
  assert.deepEqual(result, { id: b.prompt.id })
  assert.equal(await store.get(b.prompt.id), undefined)
  assert.deepEqual((await store.list()).map(record => record.id), [a.prompt.id])
  const envelope = JSON.parse(await readFile(filePath, 'utf8'))
  assert.deepEqual(envelope.prompts.map(record => record.id), [a.prompt.id])
  await rejectsWithCode(store.delete(b.prompt.id), 'PROMPT_NOT_FOUND')
  await rejectsWithCode(store.delete('not-an-id'), 'PROMPT_NOT_FOUND')
})

test('maxPrompts and maxBodyChars limits reject without writing; dedupe still wins at the limit', async t => {
  const { store, filePath } = await setupStore(t, { limits: { maxPrompts: 2, maxBodyChars: 5 } })
  const a = await store.save({ body: 'abcde', source: null })
  const b = await store.save({ body: 'fghij', source: null })
  const fileBefore = await readFile(filePath, 'utf8')

  await assert.rejects(() => store.save({ body: 'klmno', source: null }), error => {
    assert.equal(error.code, 'LIMIT_REACHED')
    assert.equal(error.message, 'Prompt Library is full (2 prompts).')
    return true
  })
  const dedupeAtLimit = await store.save({ body: 'abcde', source: null })
  assert.equal(dedupeAtLimit.deduped, true)
  assert.equal(dedupeAtLimit.prompt.id, a.prompt.id)
  assert.equal(await readFile(filePath, 'utf8'), fileBefore, 'rejected limit save writes nothing')

  await store.delete(b.prompt.id)
  const c = await store.save({ body: 'klmno', source: null })
  assert.equal(c.created, true)

  // code points, not UTF-16 code units: five astral emoji fit in maxBodyChars 5, six do not
  await rejectsWithCode(store.save({ body: '😀'.repeat(6), source: null }), 'BODY_TOO_LONG')
  await rejectsWithCode(store.save({ body: ' \n\t ', source: null }), 'INVALID_BODY')
  await rejectsWithCode(store.save({ body: 7, source: null }), 'INVALID_BODY')
  await rejectsWithCode(store.save({ body: 'valid', source: { kind: 'bogus', sessionId: 's' } }), 'INVALID_SOURCE')
  await rejectsWithCode(store.save({ body: 'valid', source: { kind: 'block', sessionId: 's', lang: 'markdown' } }), 'INVALID_SOURCE')
})

test('maxBodyChars counts code points for emoji bodies exactly at the limit', async t => {
  const { store } = await setupStore(t, { limits: { maxBodyChars: 5 } })
  const body = '😀'.repeat(5)
  const saved = await store.save({ body, source: null })
  assert.equal(saved.prompt.body, body)
  assert.equal(Array.from(saved.prompt.body).length, 5)
})

test('a failed write leaves the prior in-memory and on-disk state intact', async t => {
  const { store, stateDir, filePath } = await setupStore(t)
  const first = await store.save({ body: 'Durable first prompt', source: null })
  const fileBefore = await readFile(filePath, 'utf8')
  const backup = `${stateDir}-moved`
  await rename(stateDir, backup)
  await writeFile(stateDir, 'blocker file where the state directory used to be', 'utf8')
  try {
    await assert.rejects(() => store.save({ body: 'Should not persist', source: null }), error => {
      assert.ok(error instanceof StoreError)
      assert.equal(error.code, 'STORE_IO')
      assert.ok(!/blocker|dsh-prompt-library-store-|C:\\/i.test(error.message), 'STORE_IO message must not leak paths')
      return true
    })
    assert.deepEqual((await store.list()).map(record => record.id), [first.prompt.id], 'in-memory state unchanged')
  } finally {
    await rm(stateDir, { force: true })
    await rename(backup, stateDir)
  }
  assert.equal(await readFile(filePath, 'utf8'), fileBefore, 'on-disk state unchanged after a failed write')
  assert.deepEqual((await store.list()).map(record => record.id), [first.prompt.id])
  // The store stays usable after the failed write.
  const second = await store.save({ body: 'After the failure', source: null })
  assert.equal(second.created, true)
})

test('finalizeTitle decides inside the serialized mutation lock and can skip the write', async t => {
  const { store, filePath } = await setupStore(t)
  const { prompt } = await store.save({ body: 'Settle me', source: null })
  const fileBefore = await readFile(filePath, 'utf8')
  let seen = null
  const skipped = await store.finalizeTitle(prompt.id, current => { seen = current; return null })
  assert.equal(seen.id, prompt.id)
  assert.equal(skipped.changed, false)
  assert.equal(await readFile(filePath, 'utf8'), fileBefore)
  assert.equal((await store.get(prompt.id)).titleState, 'pending')

  const ready = await store.finalizeTitle(prompt.id, current => {
    assert.equal(current.titleState, 'pending')
    return { title: 'Settled Title', titleState: 'ready', titleSource: 'auxiliary' }
  })
  assert.equal(ready.changed, true)
  assert.equal(ready.prompt.titleState, 'ready')
  assert.equal(ready.prompt.titleSource, 'auxiliary')
  assert.equal(ready.prompt.titledAt, ready.prompt.updatedAt)
  assert.equal('titleError' in ready.prompt, false)

  // A second stale settlement can see the already-ready record and must not overwrite it.
  const stale = await store.finalizeTitle(prompt.id, current => {
    if (current.titleState !== 'pending') return null
    return { title: 'Stale title', titleState: 'ready', titleSource: 'auxiliary' }
  })
  assert.equal(stale.changed, false)
  assert.equal((await store.get(prompt.id)).title, 'Settled Title')

  // Deleted id: decide(undefined) with null is a clean no-op.
  const gone = await store.finalizeTitle('p_00000000-0000-4000-8000-000000000000', current => {
    assert.equal(current, undefined)
    return null
  })
  assert.deepEqual(gone, { prompt: null, changed: false })

  await rejectsWithCode(store.finalizeTitle(prompt.id, () => ({ title: '   ', titleState: 'ready' })), 'INVALID_TITLE')
  await rejectsWithCode(store.finalizeTitle(prompt.id, () => ({ title: 'x'.repeat(61), titleState: 'ready' })), 'INVALID_TITLE')
  await rejectsWithCode(store.finalizeTitle(prompt.id, () => ({ title: 'ok', titleState: 'other' })), 'INVALID_TITLE')
  await rejectsWithCode(store.finalizeTitle(prompt.id, () => ({ title: 'ok', titleState: 'fallback', titleError: 'e'.repeat(201) })), 'INVALID_TITLE')
})

test('a malformed JSON file is corrupt: every operation refuses and existing bytes are never overwritten', async t => {
  const { store, stateDir, filePath } = await setupStore(t)
  const corrupt = '{ not valid json \u0000'
  await mkdir(stateDir, { recursive: true })
  await writeFile(filePath, corrupt, 'utf8')

  const first = await assert.rejects(() => store.load(), error => {
    assert.ok(error instanceof StoreError)
    assert.equal(error.code, 'STORE_CORRUPT')
    assert.equal(typeof error.detail, 'string')
    assert.ok(!/dsh-prompt-library-store-|C:\\|prompts\.v1\.json/i.test(String(error.detail)), 'detail must not leak a path')
    return true
  })
  void first
  for (const operation of [
    () => store.list(),
    () => store.load(),
    () => store.get('p_00000000-0000-4000-8000-000000000000'),
    () => store.save({ body: 'new prompt', source: null }),
    () => store.updateBody('p_00000000-0000-4000-8000-000000000000', 'edited'),
    () => store.delete('p_00000000-0000-4000-8000-000000000000'),
    () => store.setTitlePending('p_00000000-0000-4000-8000-000000000000'),
    () => store.finalizeTitle('p_00000000-0000-4000-8000-000000000000', () => ({ title: 'x', titleState: 'ready' })),
  ]) {
    await rejectsWithCode(operation(), 'STORE_CORRUPT')
  }
  assert.equal(await readFile(filePath, 'utf8'), corrupt, 'corrupt bytes must never be overwritten')
  assert.deepEqual((await readdir(stateDir)).filter(name => name.includes('.tmp-')), [])
})

test('schema and hash corruption cases are all refused with STORE_CORRUPT without touching the file', async t => {
  const valid = makeRecord({ body: 'A valid body' })
  const pending = makePendingRecord({ id: 'p_00000000-0000-4000-8000-000000000001' })
  const second = makeRecord({ id: 'p_00000000-0000-4000-8000-000000000002', body: 'Second valid body' })
  const cases = [
    ['envelope not an object', []],
    ['wrong version', { version: 2, updatedAt: FIXED_NOW, prompts: [] }],
    ['missing prompts array', { version: 1, updatedAt: FIXED_NOW }],
    ['prompts not an array', { version: 1, updatedAt: FIXED_NOW, prompts: {} }],
    ['bad envelope updatedAt', { version: 1, updatedAt: -1, prompts: [] }],
    ['unexpected envelope key', { version: 1, updatedAt: FIXED_NOW, prompts: [], extra: true }],
    ['bad record id', { version: 1, updatedAt: FIXED_NOW, prompts: [{ ...valid, id: 'x_123' }] }],
    ['blank body', { version: 1, updatedAt: FIXED_NOW, prompts: [{ ...valid, body: '   ', bodyHash: sha256('   ') }] }],
    ['body hash mismatch', { version: 1, updatedAt: FIXED_NOW, prompts: [{ ...valid, bodyHash: '0'.repeat(64) }] }],
    ['body with CR', { version: 1, updatedAt: FIXED_NOW, prompts: [{ ...valid, body: 'a\r\nb', bodyHash: sha256('a\nb') }] }],
    ['body too long for limits', { version: 1, updatedAt: FIXED_NOW, prompts: [{ ...valid, body: 'x'.repeat(11), bodyHash: sha256('x'.repeat(11)) }] }],
    ['title blank', { version: 1, updatedAt: FIXED_NOW, prompts: [{ ...valid, title: '  ' }] }],
    ['title too long', { version: 1, updatedAt: FIXED_NOW, prompts: [{ ...valid, title: 't'.repeat(11) }] }],
    ['invalid titleState', { version: 1, updatedAt: FIXED_NOW, prompts: [{ ...valid, titleState: 'done' }] }],
    ['pending with titleSource', { version: 1, updatedAt: FIXED_NOW, prompts: [{ ...pending, titleSource: 'auxiliary' }] }],
    ['pending with titledAt', { version: 1, updatedAt: FIXED_NOW, prompts: [{ ...pending, titledAt: FIXED_NOW }] }],
    ['ready without titledAt', { version: 1, updatedAt: FIXED_NOW, prompts: [(() => { const copy = { ...valid }; delete copy.titledAt; return copy })()] }],
    ['ready with titleError', { version: 1, updatedAt: FIXED_NOW, prompts: [{ ...valid, titleError: 'oops' }] }],
    ['ready with unknown source', { version: 1, updatedAt: FIXED_NOW, prompts: [{ ...valid, titleSource: 'other' }] }],
    ['fallback with wrong source', { version: 1, updatedAt: FIXED_NOW, prompts: [{ ...makeFallbackRecord(), titleSource: 'auxiliary' }] }],
    ['fallback diagnostic too long', { version: 1, updatedAt: FIXED_NOW, prompts: [{ ...makeFallbackRecord(), titleError: 'e'.repeat(201) }] }],
    ['negative timestamp', { version: 1, updatedAt: FIXED_NOW, prompts: [{ ...valid, createdAt: -5 }] }],
    ['float timestamp', { version: 1, updatedAt: FIXED_NOW, prompts: [{ ...valid, updatedAt: 1.5 }] }],
    ['string timestamp', { version: 1, updatedAt: FIXED_NOW, prompts: [{ ...valid, createdAt: '1' }] }],
    ['invalid source kind', { version: 1, updatedAt: FIXED_NOW, prompts: [{ ...valid, source: { kind: 'other', sessionId: 's' } }] }],
    ['message source missing messageId', { version: 1, updatedAt: FIXED_NOW, prompts: [{ ...valid, source: { kind: 'message', sessionId: 's' } }] }],
    ['block source wrong lang', { version: 1, updatedAt: FIXED_NOW, prompts: [{ ...valid, source: { kind: 'block', sessionId: 's', lang: 'js' } }] }],
    ['unexpected record key', { version: 1, updatedAt: FIXED_NOW, prompts: [{ ...valid, extra: 1 }] }],
    ['duplicate ids', { version: 1, updatedAt: FIXED_NOW, prompts: [valid, { ...second, id: valid.id }] }],
    ['duplicate body hashes', { version: 1, updatedAt: FIXED_NOW, prompts: [valid, { ...second, body: valid.body, bodyHash: valid.bodyHash }] }],
    ['too many prompts for maxPrompts', { version: 1, updatedAt: FIXED_NOW, prompts: [valid, second] }],
  ]

  for (const [label, payload] of cases) {
    const root = await makeTempDir('dsh-prompt-library-corrupt-')
    try {
      const stateDir = join(root, 'state')
      await mkdir(stateDir, { recursive: true })
      const filePath = join(stateDir, 'prompts.v1.json')
      const text = JSON.stringify(payload)
      await writeFile(filePath, text, 'utf8')
      const store = createPromptStore({ stateDir, limits: { maxBodyChars: 10, maxTitleChars: 10, maxPrompts: 1 } })
      await assert.rejects(() => store.load(), error => {
        assert.ok(error instanceof StoreError, `${label}: StoreError`)
        assert.equal(error.code, 'STORE_CORRUPT', `${label}: code (${error.message})`)
        return true
      }, label)
      await assert.rejects(() => store.save({ body: 'a fresh body', source: null }), error => error.code === 'STORE_CORRUPT', `${label}: save`)
      assert.equal(await readFile(filePath, 'utf8'), text, `${label}: bytes untouched`)
    } finally {
      await cleanup(root)
    }
  }
})

test('a hand-authored valid fixture loads, including null source and fallback diagnostics', async t => {
  const ready = makeRecord({ id: 'p_00000000-0000-4000-8000-0000000000aa', body: 'Valid ready body', source: null })
  const pending = makePendingRecord({ id: 'p_00000000-0000-4000-8000-0000000000bb', body: 'Valid pending body', source: null })
  const fallback = makeFallbackRecord({ id: 'p_00000000-0000-4000-8000-0000000000cc', body: 'Valid fallback body' })
  const { store } = await setupStore(t, { existing: { prompts: [ready, pending, fallback] } })
  const list = await store.list()
  assert.equal(list.length, 3)
  assert.deepEqual(list.map(record => record.id), [ready.id, pending.id, fallback.id])
  assert.equal(list.find(record => record.id === pending.id).source, null)
  assert.equal(list.find(record => record.id === fallback.id).titleState, 'fallback')
  assert.equal(list.find(record => record.id === fallback.id).titleError, 'timeout after 15000ms')
})
