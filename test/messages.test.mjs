import assert from 'node:assert/strict'
import test from 'node:test'
import { assistantEvent, createSessionEnv, makeCtx, textBlock } from './helpers/fakes.mjs'
import { loadHostModules, requireExport } from './helpers/surface.mjs'

const modules = await loadHostModules()
const createMessageResolver = requireExport(modules, 'createMessageResolver')
const MessageResolverError = requireExport(modules, 'MessageResolverError')

const makeResolver = env => createMessageResolver({ ctx: makeCtx({ sessions: env.sessions, sessionPersistence: env.persistence }), limits: {} })

test('a live session is flushed, then the reply is found via persistence and the handle is closed', async () => {
  const events = [
    { type: 'user/message', seq: 1, data: { message: { id: 'u1', content: [] } } },
    assistantEvent(2, 'msg-other', [textBlock('Not me.')]),
    assistantEvent(3, 'msg-live-target', [textBlock('Live '), textBlock('reply.')]),
    assistantEvent(4, 'msg-live-target-2', [textBlock('Later.')]),
  ]
  const live = { id: 'session-live', seq: events.length }
  const env = createSessionEnv({ live: { 'session-live': live }, logs: { 'session-live': events } })
  const resolver = makeResolver(env)
  const found = await resolver.resolve('session-live', 'msg-live-target')
  assert.deepEqual(found, { seq: 3, text: 'Live reply.' })
  assert.equal(env.calls.flush.length, 1)
  assert.equal(env.calls.flush[0], live)
  assert.deepEqual(env.calls.get, ['session-live'])
  assert.deepEqual(env.calls.stat, [], 'live sessions are not stat-ed')
  assert.deepEqual(env.calls.open, [{ sessionId: 'session-live', mode: 'read' }])
  assert.deepEqual(env.calls.close, ['session-live'])
  assert.equal(env.calls.read.length, 1, 'a live session length yields one backward window')
  assert.deepEqual(
    { from: env.calls.read[0].from, count: env.calls.read[0].count },
    { from: 0, count: 4 },
  )
})

test('a stored session is stat-ed, searched backwards in 256-event windows using eventCount, and closed', async () => {
  const events = Array.from({ length: 600 }, (_, index) => assistantEvent(index, `msg-${index}`, [textBlock(`body ${index}`)]))
  const env = createSessionEnv({
    logs: { 'session-stored': events },
    stats: { 'session-stored': { eventCount: events.length } },
  })
  const resolver = makeResolver(env)
  const found = await resolver.resolve('session-stored', 'msg-5')
  assert.deepEqual(found, { seq: 5, text: 'body 5' })
  assert.equal(env.calls.flush.length, 0, 'stored sessions are not flushed')
  assert.deepEqual(env.calls.stat, ['session-stored'])
  assert.deepEqual(env.calls.read.map(call => [call.from, call.count]), [[344, 256], [88, 256], [0, 88]])
  assert.deepEqual(env.calls.close, ['session-stored'])
})

test('without a known length the resolver scans forward until a short window ends the log', async () => {
  const events = Array.from({ length: 600 }, (_, index) => assistantEvent(index, `msg-${index}`, [textBlock(`body ${index}`)]))
  const env = createSessionEnv({ logs: { 'session-forward': events }, stats: { 'session-forward': {} } })
  const resolver = makeResolver(env)
  const found = await resolver.resolve('session-forward', 'msg-560')
  assert.deepEqual(found, { seq: 560, text: 'body 560' })
  assert.deepEqual(env.calls.read.map(call => [call.from, call.count]), [[0, 256], [256, 256], [512, 256]])
  assert.deepEqual(env.calls.close, ['session-forward'])

  // Missing message in a 300-event log stops after the short second window.
  const shortEvents = Array.from({ length: 300 }, (_, index) => assistantEvent(index, `m-${index}`, [textBlock('x')]))
  const env2 = createSessionEnv({ logs: { 'session-short': shortEvents }, stats: { 'session-short': {} } })
  const resolver2 = makeResolver(env2)
  await assert.rejects(() => resolver2.resolve('session-short', 'm-missing'), error => {
    assert.ok(error instanceof MessageResolverError)
    assert.equal(error.code, 'MESSAGE_NOT_FOUND')
    return true
  })
  assert.deepEqual(env2.calls.read.map(call => [call.from, call.count]), [[0, 256], [256, 256]])
  assert.deepEqual(env2.calls.close, ['session-short'], 'handle closes on the not-found path too')
})

test('only ordered text blocks of the matching assistant message are joined, with no separator', async () => {
  const content = [
    { type: 'reasoning', text: 'hidden' },
    textBlock('Alpha'),
    { type: 'tool-call', id: 'c1', name: 'x', arguments: '{}' },
    textBlock(' Beta'),
    textBlock(' Gamma.'),
    { type: 'text', text: 123 },
    { type: 'image', source: {} },
  ]
  const events = [assistantEvent(7, 'msg-join', content)]
  const env = createSessionEnv({ live: { s: { id: 's', seq: 1 } }, logs: { s: events } })
  const resolver = makeResolver(env)
  assert.deepEqual(await resolver.resolve('s', 'msg-join'), { seq: 7, text: 'Alpha Beta Gamma.' })

  // Non-array content and no text blocks resolve with empty text; routes turn whitespace-only into 422.
  const noContent = createSessionEnv({ live: { s: { id: 's', seq: 1 } }, logs: { s: [{ type: 'assistant/message', seq: 9, data: { message: { id: 'msg-empty', content: 'oops' } } }] } })
  assert.deepEqual(await makeResolver(noContent).resolve('s', 'msg-empty'), { seq: 9, text: '' })
})

test('missing session or message and malformed ids are reported as MESSAGE_NOT_FOUND', async () => {
  const events = [
    { type: 'user/message', seq: 1, data: { message: { id: 'same-id', content: [textBlock('user text')] } } },
    assistantEvent(2, 'msg-present', [textBlock('x')]),
  ]
  const env = createSessionEnv({
    live: { 'session-present': { id: 'session-present', seq: 2 } },
    logs: { 'session-present': events, 'session-without-message': [assistantEvent(1, 'other', [textBlock('x')])] },
    stats: { 'session-without-message': { eventCount: 1 } },
  })
  const resolver = makeResolver(env)

  await assert.rejects(() => resolver.resolve('session-absent', 'msg-x'), { name: 'MessageResolverError', code: 'MESSAGE_NOT_FOUND' })
  await assert.rejects(() => resolver.resolve('session-without-message', 'msg-x'), { name: 'MessageResolverError', code: 'MESSAGE_NOT_FOUND' })
  await assert.rejects(() => resolver.resolve('session-present', 'msg-absent'), { name: 'MessageResolverError', code: 'MESSAGE_NOT_FOUND' })
  // A user/message with the same id is not an assistant reply.
  await assert.rejects(() => resolver.resolve('session-present', 'same-id'), { name: 'MessageResolverError', code: 'MESSAGE_NOT_FOUND' })

  const callsBefore = JSON.stringify(env.calls)
  for (const [sessionId, messageId] of [
    ['../bad', 'msg-x'], ['session-present', 'bad id'], ['', 'msg-x'], ['s'.repeat(201), 'm'], ['session-present', 42],
  ]) {
    await assert.rejects(() => resolver.resolve(sessionId, messageId), error => error instanceof MessageResolverError && error.code === 'MESSAGE_NOT_FOUND')
  }
  assert.equal(JSON.stringify(env.calls), callsBefore, 'invalid ids never touch session services')
})

test('an aborted signal rejects before any session lookup and the signal is passed to reads', async () => {
  const events = [assistantEvent(1, 'msg-1', [textBlock('ok')])]
  const env = createSessionEnv({ live: { s: { id: 's', seq: 1 } }, logs: { s: events } })
  const resolver = makeResolver(env)
  const aborted = new AbortController()
  aborted.abort(new Error('stop now'))
  await assert.rejects(() => resolver.resolve('s', 'msg-1', aborted.signal), /stop now/)
  assert.equal(env.calls.get.length, 0)
  assert.equal(env.calls.open.length, 0)

  const controller = new AbortController()
  await resolver.resolve('s', 'msg-1', controller.signal)
  assert.equal(env.calls.read[0].signal, controller.signal, 'the read signal is forwarded')
})

test('service failures propagate as generic errors and a failing close never masks a found reply', async () => {
  const env = createSessionEnv({ live: { s: { id: 's', seq: 1 } }, logs: { s: [assistantEvent(1, 'msg-1', [textBlock('found')])] } })
  const resolver = makeResolver(env)
  env.persistence.stat = async () => { throw new Error('disk offline') }
  await assert.rejects(() => resolver.resolve('session-stored', 'msg-1'), error => {
    assert.equal(error.message, 'disk offline')
    assert.notEqual(error.code, 'MESSAGE_NOT_FOUND')
    return true
  })

  // close() throwing must not change the resolved result
  const originalOpen = env.persistence.open
  env.persistence.open = async (sessionId, mode) => {
    const handle = await originalOpen.call(env.persistence, sessionId, mode)
    return { ...handle, read: handle.read, close: async () => { throw new Error('close failed') } }
  }
  assert.deepEqual(await resolver.resolve('s', 'msg-1'), { seq: 1, text: 'found' })
})
