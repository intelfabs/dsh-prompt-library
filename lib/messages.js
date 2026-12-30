/**
 * Host-side resolution of a finalized assistant reply from a live or stored
 * session (docs/API-CONTRACT.md §5.1, docs/API-FINDINGS.md §2).
 *
 * Mirrors @deepseek-ai/dsh-read-aloud: flush a live session, open the stored
 * log read-only, search `assistant/message` events for the message id in
 * windows of 256 (backwards when the log length is known, forwards otherwise),
 * and join the ordered text blocks with ''.
 */
import { isSafeId } from './util.js'
import { unwrapSingleFence } from './fences.js'

export { unwrapSingleFence }

const WINDOW = 256

/** Typed resolver failure: the session or message is not available. */
export class MessageResolverError extends Error {
  constructor(code, message) {
    super(message)
    this.name = 'MessageResolverError'
    this.code = code
  }
}

function serviceOf(ctx, name) {
  if (ctx === null || ctx === undefined) return undefined
  try {
    if (typeof ctx.get === 'function') {
      const service = ctx.get(name)
      if (service !== undefined && service !== null) return service
    }
  } catch {
    // fall through to property access
  }
  return ctx[name]
}

function replyIn(events, messageId) {
  for (const event of events) {
    if (!event || event.type !== 'assistant/message') continue
    const data = event.data
    const message = data && typeof data === 'object' ? data.message : undefined
    if (!message || message.id !== messageId) continue
    const content = Array.isArray(message.content) ? message.content : []
    const text = content
      .filter((block) => block && block.type === 'text' && typeof block.text === 'string')
      .map((block) => block.text)
      .join('')
    return { seq: event.seq, text }
  }
  return undefined
}

async function readWindow(handle, from, count, signal) {
  const result = await handle.read(from, count, { signal })
  return result && Array.isArray(result.events) ? result.events : []
}

async function findReply(handle, messageId, length, signal) {
  if (typeof handle?.read !== 'function') throw new Error('session storage handle is unreadable')
  if (typeof length === 'number' && Number.isInteger(length) && length >= 0) {
    for (let stop = length; stop > 0; stop -= WINDOW) {
      const from = Math.max(0, stop - WINDOW)
      const events = await readWindow(handle, from, stop - from, signal)
      const found = replyIn(events, messageId)
      if (found !== undefined) return found
    }
    return undefined
  }
  for (let from = 0; ; from += WINDOW) {
    const events = await readWindow(handle, from, WINDOW, signal)
    const found = replyIn(events, messageId)
    if (found !== undefined || events.length < WINDOW) return found
  }
}

/**
 * @param {{ctx: object, limits?: object}} deps
 * @returns {{resolve(sessionId:string, messageId:string, signal?:AbortSignal):Promise<{seq:number, text:string}>}}
 */
export function createMessageResolver({ ctx, limits } = {}) {
  void limits

  /**
   * @param {string} sessionId safe session id
   * @param {string} messageId safe message id
   * @param {AbortSignal} [signal]
   * @returns {Promise<{seq:number, text:string}>}
   * @throws {MessageResolverError} code MESSAGE_NOT_FOUND when unavailable
   */
  async function resolve(sessionId, messageId, signal) {
    if (!isSafeId(sessionId) || !isSafeId(messageId)) {
      throw new MessageResolverError('MESSAGE_NOT_FOUND', 'message not found')
    }
    if (signal?.aborted) {
      throw signal.reason instanceof Error ? signal.reason : new Error('message resolution aborted')
    }
    const sessions = serviceOf(ctx, 'sessions')
    const persistence = serviceOf(ctx, 'sessionPersistence')
    const live = typeof sessions?.get === 'function' ? sessions.get(sessionId) : undefined
    let stored
    if (live === undefined || live === null) {
      if (!persistence || typeof persistence.stat !== 'function') {
        throw new MessageResolverError('MESSAGE_NOT_FOUND', 'message not found')
      }
      stored = await persistence.stat(sessionId, signal ? { signal } : undefined)
      if (stored === undefined || stored === null) {
        throw new MessageResolverError('MESSAGE_NOT_FOUND', 'message not found')
      }
    }
    if (live !== undefined && live !== null) {
      if (typeof sessions.flush === 'function') await sessions.flush(live)
    }
    if (!persistence || typeof persistence.open !== 'function') {
      throw new Error('session persistence is unavailable')
    }
    const rawLength = live !== undefined && live !== null ? live.seq : stored?.eventCount
    const length = typeof rawLength === 'number' && Number.isInteger(rawLength) && rawLength >= 0
      ? rawLength
      : undefined
    const handle = await persistence.open(sessionId, 'read')
    try {
      const found = await findReply(handle, messageId, length, signal)
      if (found === undefined) throw new MessageResolverError('MESSAGE_NOT_FOUND', 'message not found')
      return found
    } finally {
      try {
        await handle.close()
      } catch {
        // Closing must not mask the lookup result.
      }
    }
  }

  return { resolve }
}
