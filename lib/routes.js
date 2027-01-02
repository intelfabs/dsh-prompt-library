/**
 * Same-origin HTTP routes for the Prompt Library host, served on the existing
 * DSH web server under `/plugins/dsh-prompt-library`
 * (docs/API-CONTRACT.md §2, §6).
 *
 * Responses are always JSON (`application/json; charset=utf-8`) with no-store
 * and the standard hardening headers; error bodies are bounded to 300
 * characters and never contain filesystem paths.
 */
import { StoreError } from './store.js'
import { MessageResolverError } from './messages.js'
import { extractReply } from './extraction.js'
import { normalizeLimits } from './limits.js'
import { codePointLength, isPlainObject, isPromptId, isSafeId, normalizeNewlines, truncateText } from './util.js'

/** Route prefix registered on the host's `webServer`. */
export const ROUTE_PREFIX = '/plugins/dsh-prompt-library'

/** Plugin version reported by `GET /health`. */
export const VERSION = '0.3.0'

const TITLE_TASK = Object.freeze({
  id: 'prompt-title',
  settingsNs: 'auxiliary-model-prompt-title',
  defaultModel: 'auxiliary',
  defaultEffort: 'lowest',
})

const SELECTION_TASK = Object.freeze({
  id: 'prompt-extract',
  settingsNs: 'auxiliary-model-prompt-extract',
  defaultModel: 'auxiliary',
  defaultEffort: 'lowest',
})

const MAX_ERROR_CHARS = 300

class HttpError extends Error {
  constructor(status, code, message, extra = undefined, allow = undefined) {
    super(message)
    this.name = 'HttpError'
    this.status = status
    this.code = code
    this.extra = extra
    this.allow = allow
  }
}

function setBaseHeaders(res) {
  res.setHeader('Cache-Control', 'no-store')
  res.setHeader('X-Content-Type-Options', 'nosniff')
  res.setHeader('Referrer-Policy', 'no-referrer')
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin')
}

function sendJson(res, isHead, status, body, allow) {
  if (res.writableEnded) return
  const data = Buffer.from(JSON.stringify(body), 'utf8')
  setBaseHeaders(res)
  res.setHeader('Content-Type', 'application/json; charset=utf-8')
  res.setHeader('Content-Length', String(data.length))
  if (allow !== undefined) res.setHeader('Allow', allow)
  res.statusCode = status
  if (isHead) res.end()
  else res.end(data)
}

function isSameOrigin(req) {
  const headers = req?.headers ?? {}
  const site = typeof headers['sec-fetch-site'] === 'string' ? headers['sec-fetch-site'].trim().toLowerCase() : ''
  if (site === 'cross-site') return false
  const origin = headers.origin
  if (typeof origin !== 'string' || origin.trim() === '') return true
  let originHost
  try {
    originHost = new URL(origin).host.toLowerCase()
  } catch {
    return false
  }
  const candidates = [headers.host, headers['x-forwarded-host']]
    .filter((value) => typeof value === 'string' && value.trim() !== '')
    .map((value) => value.split(',')[0].trim().toLowerCase())
  if (candidates.length === 0) return false
  return candidates.includes(originHost)
}

function requireJsonContentType(req) {
  const ct = req?.headers?.['content-type']
  const type = typeof ct === 'string' ? ct.split(';')[0].trim().toLowerCase() : ''
  if (type !== 'application/json') {
    throw new HttpError(415, 'unsupported-media-type', 'Content-Type must be application/json.')
  }
}

async function readRawBody(req, maxBytes) {
  const chunks = []
  let size = 0
  let tooLarge = false
  const iterable = req !== null && typeof req === 'object' && typeof req[Symbol.asyncIterator] === 'function'
  if (iterable && req.readableEnded !== true) {
    for await (const chunk of req) {
      const buf = Buffer.isBuffer(chunk)
        ? chunk
        : Buffer.from(typeof chunk === 'string' ? chunk : String(chunk), 'utf8')
      size += buf.length
      if (size > maxBytes) {
        tooLarge = true
        chunks.length = 0
      } else if (!tooLarge) {
        chunks.push(buf)
      }
    }
  }
  if (tooLarge) throw new HttpError(413, 'request-too-large', 'Request body is too large.')
  return Buffer.concat(chunks).toString('utf8')
}

function parseJsonObject(text) {
  if (typeof text !== 'string' || text.trim() === '') {
    throw new HttpError(400, 'invalid-request', 'Request body must be a JSON object.')
  }
  let parsed
  try {
    parsed = JSON.parse(text)
  } catch {
    throw new HttpError(400, 'invalid-request', 'Request body must be valid JSON.')
  }
  if (!isPlainObject(parsed)) {
    throw new HttpError(400, 'invalid-request', 'Request body must be a JSON object.')
  }
  return parsed
}

async function readJsonBody(req, maxBytes) {
  requireJsonContentType(req)
  const text = await readRawBody(req, maxBytes)
  return parseJsonObject(text)
}

function mapError(error, limits) {
  if (error instanceof HttpError) {
    return {
      status: error.status,
      allow: error.allow,
      body: {
        ok: false,
        code: error.code,
        error: truncateText(error.message, MAX_ERROR_CHARS),
        ...(error.extra ?? {}),
      },
    }
  }
  if (error instanceof StoreError || error instanceof MessageResolverError
    || (error !== null && typeof error === 'object' && typeof error.code === 'string')) {
    const code = error.code
    switch (code) {
      case 'STORE_CORRUPT': {
        const detail = typeof error.detail === 'string' && error.detail !== '' ? error.detail : 'invalid storage'
        return {
          status: 409,
          body: {
            ok: false,
            code: 'store-corrupt',
            error: truncateText(`Prompt Library storage is damaged and was not modified: ${detail}`, MAX_ERROR_CHARS),
          },
        }
      }
      case 'DUPLICATE_BODY':
        return {
          status: 409,
          body: {
            ok: false,
            code: 'duplicate',
            error: 'That prompt already exists in the library.',
            ...(typeof error.existingId === 'string' ? { existingId: error.existingId } : {}),
          },
        }
      case 'LIMIT_REACHED':
        return {
          status: 409,
          body: { ok: false, code: 'limit-reached', error: `Prompt Library is full (${limits.maxPrompts} prompts).` },
        }
      case 'INVALID_BODY':
        return { status: 422, body: { ok: false, code: 'empty-body', error: 'The prompt body cannot be empty.' } }
      case 'BODY_TOO_LONG':
        return {
          status: 413,
          body: { ok: false, code: 'body-too-long', error: `Prompt body exceeds ${limits.maxBodyChars} characters.` },
        }
      case 'EMPTY_TITLE':
        return { status: 422, body: { ok: false, code: 'empty-title', error: 'The prompt title cannot be empty.' } }
      case 'TITLE_TOO_LONG':
        return {
          status: 413,
          body: { ok: false, code: 'title-too-long', error: `Prompt title exceeds ${limits.maxTitleChars} characters.` },
        }
      case 'PROMPT_NOT_FOUND':
        return { status: 404, body: { ok: false, code: 'prompt-not-found', error: 'Prompt not found.' } }
      case 'MESSAGE_NOT_FOUND':
        return {
          status: 404,
          body: { ok: false, code: 'message-not-found', error: 'That reply is no longer available to save.' },
        }
      case 'STORE_IO':
        return {
          status: 500,
          body: { ok: false, code: 'internal-error', error: 'Prompt Library storage is temporarily unavailable.' },
        }
      default:
        return { status: 500, body: { ok: false, code: 'internal-error', error: 'Internal server error.' } }
    }
  }
  return { status: 500, body: { ok: false, code: 'internal-error', error: 'Internal server error.' } }
}

/**
 * @param {{store: object, titles: object, resolver: object, selector?: object, limits?: object}} deps
 * @returns {{handle(req: object, res: object): Promise<void>}}
 */
export function createRoutes({ store, titles, resolver, selector, limits: rawLimits }) {
  const limits = normalizeLimits(rawLimits ?? {})
  const publicLimits = () => ({
    maxPrompts: limits.maxPrompts,
    maxBodyChars: limits.maxBodyChars,
    maxTitleChars: limits.maxTitleChars,
  })
  const scheduleSafely = (fn) => {
    try { fn() } catch { /* title scheduling never fails a completed store mutation */ }
  }

  async function healthRoute(res, isHead) {
    let storage = 'ok'
    let storageError
    try {
      await store.load()
    } catch (error) {
      storage = 'corrupt'
      if (error instanceof StoreError && error.code === 'STORE_CORRUPT') {
        const detail = typeof error.detail === 'string' && error.detail !== '' ? error.detail : 'storage is damaged'
        storageError = truncateText(detail, MAX_ERROR_CHARS)
      } else if (error instanceof StoreError && error.code === 'STORE_IO') {
        storageError = 'storage is not readable'
      } else {
        storageError = 'storage is damaged'
      }
    }
    sendJson(res, isHead, 200, {
      ok: true,
      version: VERSION,
      storage,
      ...(storage === 'corrupt' ? { storageError } : {}),
      limits: publicLimits(),
      titleTask: { ...TITLE_TASK },
      selectionTask: { ...SELECTION_TASK },
    })
  }

  async function listRoute(res, isHead) {
    const prompts = await store.list()
    sendJson(res, isHead, 200, {
      ok: true,
      version: 1,
      prompts,
      count: prompts.length,
      limits: publicLimits(),
    })
  }

  async function saveRoute(req, res) {
    const body = await readJsonBody(req, limits.requestBodyBytes)
    const keys = Object.keys(body)

    // Manual add: strictly {"body": "..."}; source stays null and dedupe is a
    // 409 rather than a 200 deduped success.
    if (keys.length === 1 && keys[0] === 'body') {
      if (typeof body.body !== 'string') {
        throw new HttpError(400, 'invalid-request', 'Request body {"body": "..."} must contain a string body.')
      }
      await store.load()
      const result = await store.save({ body: body.body, source: null })
      if (!result.created) {
        throw new HttpError(409, 'duplicate', 'That prompt already exists in the library.', {
          existingId: result.prompt.id,
        })
      }
      scheduleSafely(() => titles?.schedule?.(result.prompt.id))
      sendJson(res, false, 201, {
        ok: true, created: true, deduped: false, savedAs: 'prompt', prompt: result.prompt,
      })
      return
    }

    let shape
    if (keys.length === 2 && keys.includes('sessionId') && keys.includes('messageId')) {
      if (!isSafeId(body.sessionId) || !isSafeId(body.messageId)) {
        throw new HttpError(400, 'invalid-request', 'sessionId and messageId must be safe identifiers.')
      }
      shape = { kind: 'message', sessionId: body.sessionId, messageId: body.messageId }
    } else if (keys.length === 2 && keys.includes('sessionId') && keys.includes('block')) {
      if (!isSafeId(body.sessionId)) {
        throw new HttpError(400, 'invalid-request', 'sessionId must be a safe identifier.')
      }
      const block = body.block
      if (!isPlainObject(block)) {
        throw new HttpError(400, 'invalid-request', 'block must be an object with lang and code.')
      }
      const blockKeys = Object.keys(block)
      if (blockKeys.length !== 2 || !blockKeys.includes('lang') || !blockKeys.includes('code')
        || typeof block.lang !== 'string' || typeof block.code !== 'string') {
        throw new HttpError(400, 'invalid-request', 'block must contain exactly lang and code strings.')
      }
      shape = { kind: 'block', sessionId: body.sessionId, block: { lang: block.lang, code: block.code } }
    } else {
      throw new HttpError(400, 'invalid-request', 'Request body must be {sessionId, messageId}, {sessionId, block} or {body}.')
    }

    // Store corruption wins over message lookup and block validation.
    await store.load()

    let text
    let source
    let savedAs = 'prompt'
    if (shape.kind === 'message') {
      let resolved
      try {
        resolved = await resolver.resolve(shape.sessionId, shape.messageId)
      } catch (error) {
        if (error instanceof MessageResolverError || error?.code === 'MESSAGE_NOT_FOUND') {
          throw new HttpError(404, 'message-not-found', 'That reply is no longer available to save.')
        }
        throw new HttpError(500, 'internal-error', 'That reply could not be read.')
      }
      if (!resolved || typeof resolved.text !== 'string' || resolved.text.trim() === '') {
        throw new HttpError(422, 'empty-message', 'That reply has no text to save.')
      }
      const analysis = extractReply(resolved.text)
      if (analysis.decision === 'extracted') {
        text = analysis.body
        savedAs = 'prompt'
      } else if (analysis.decision === 'whole') {
        text = analysis.body
        savedAs = 'full-reply'
      } else if (analysis.decision === 'select') {
        // The selector only returns an id; map it back to the local candidate
        // body. Any selector failure or non-candidate outcome saves the whole
        // normalized reply.
        let selection
        try {
          if (selector !== null && selector !== undefined && typeof selector.select === 'function') {
            selection = await selector.select(analysis.candidates)
          }
        } catch {
          selection = undefined
        }
        const chosen = selection !== null && typeof selection === 'object'
          && selection.kind === 'candidate' && typeof selection.id === 'string'
          ? analysis.candidates.find((candidate) => candidate.id === selection.id
            && typeof candidate.body === 'string' && candidate.body.trim() !== '')
          : undefined
        if (chosen !== undefined) {
          text = chosen.body
          savedAs = 'prompt'
        } else {
          text = analysis.normalized
          savedAs = 'full-reply'
        }
      } else {
        // Defensive fallback for an unexpected extraction decision.
        text = analysis.normalized
        savedAs = 'full-reply'
      }
      if (typeof text !== 'string' || text.trim() === '') {
        throw new HttpError(422, 'empty-body', 'The prompt body cannot be empty.')
      }
      source = { kind: 'message', sessionId: shape.sessionId, messageId: shape.messageId }
    } else {
      if (shape.block.lang.trim().toLowerCase() !== 'prompt') {
        throw new HttpError(422, 'invalid-block', 'Only fenced prompt blocks can be saved directly.')
      }
      text = normalizeNewlines(shape.block.code)
      if (text.trim() === '') {
        throw new HttpError(422, 'empty-body', 'The prompt body cannot be empty.')
      }
      if (codePointLength(text) > limits.maxBodyChars) {
        throw new HttpError(413, 'body-too-long', `Prompt body exceeds ${limits.maxBodyChars} characters.`)
      }
      savedAs = 'prompt'
      source = { kind: 'block', sessionId: shape.sessionId, lang: 'prompt' }
    }

    const result = await store.save({ body: text, source })
    if (result.created) {
      scheduleSafely(() => titles?.schedule?.(result.prompt.id))
      sendJson(res, false, 201, { ok: true, created: true, deduped: false, savedAs, prompt: result.prompt })
    } else {
      if (result.prompt && result.prompt.titleState === 'pending') {
        scheduleSafely(() => titles?.ensureScheduled?.(result.prompt.id))
      }
      sendJson(res, false, 200, { ok: true, created: false, deduped: true, savedAs, prompt: result.prompt })
    }
  }

  async function patchRoute(req, res, id) {
    const body = await readJsonBody(req, limits.requestBodyBytes)
    const keys = Object.keys(body)
    const hasBody = Object.prototype.hasOwnProperty.call(body, 'body')
    const hasTitle = Object.prototype.hasOwnProperty.call(body, 'title')
    const allowed = keys.every((key) => key === 'body' || key === 'title')
    if (!allowed || (!hasBody && !hasTitle)
      || (hasBody && typeof body.body !== 'string') || (hasTitle && typeof body.title !== 'string')) {
      throw new HttpError(400, 'invalid-request', 'Request body must include body and/or title as strings.')
    }
    if (!isPromptId(id)) throw new HttpError(404, 'prompt-not-found', 'Prompt not found.')
    const patch = {
      ...(hasBody ? { body: body.body } : {}),
      ...(hasTitle ? { title: body.title } : {}),
    }
    const result = await store.updatePrompt(id, patch)
    if (result.changed) {
      if (result.prompt.titleSource === 'user') {
        // A manual title supersedes an in-flight automatic naming job. Its
        // eventual settlement sees ready/user and therefore leaves it alone.
        if (typeof titles?.drop === 'function') titles.drop(id)
        else titles?.supersede?.(id)
      } else if (result.prompt.titleState === 'pending') {
        scheduleSafely(() => titles?.schedule?.(id))
      }
    }
    sendJson(res, false, 200, { ok: true, prompt: result.prompt })
  }

  async function deleteRoute(res, isHead, id) {
    if (!isPromptId(id)) throw new HttpError(404, 'prompt-not-found', 'Prompt not found.')
    const result = await store.delete(id)
    scheduleSafely(() => {
      if (typeof titles?.drop === 'function') titles.drop(id)
      else titles?.supersede?.(id)
    })
    sendJson(res, isHead, 200, { ok: true, id: result.id })
  }

  async function titleRoute(req, res, id) {
    const raw = await readRawBody(req, limits.requestBodyBytes)
    if (raw !== '') {
      requireJsonContentType(req)
      const parsed = parseJsonObject(raw)
      if (Object.keys(parsed).length !== 0) {
        throw new HttpError(400, 'invalid-request', 'Request body must be empty or {}.')
      }
    }
    if (!isPromptId(id)) throw new HttpError(404, 'prompt-not-found', 'Prompt not found.')
    const prompt = await store.setTitlePending(id)
    scheduleSafely(() => titles?.schedule?.(id))
    sendJson(res, false, 200, { ok: true, prompt })
  }

  async function handle(req, res) {
    const method = String(req?.method ?? 'GET').toUpperCase()
    const isHead = method === 'HEAD'
    try {
      if (!isSameOrigin(req)) {
        sendJson(res, isHead, 403, { ok: false, code: 'forbidden', error: 'cross-origin request refused' })
        return
      }
      const rawUrl = typeof req?.url === 'string' ? req.url : '/'
      let url
      try {
        url = new URL(rawUrl, 'http://localhost')
      } catch {
        throw new HttpError(404, 'not-found', 'Not found.')
      }
      const pathname = url.pathname
      if (pathname !== ROUTE_PREFIX && !pathname.startsWith(`${ROUTE_PREFIX}/`)) {
        throw new HttpError(404, 'not-found', 'Not found.')
      }
      const rest = pathname === ROUTE_PREFIX ? '' : pathname.slice(ROUTE_PREFIX.length)
      const read = method === 'GET' || method === 'HEAD'

      if (rest === '/health') {
        if (!read) throw new HttpError(405, 'method-not-allowed', 'Method not allowed.', undefined, 'GET, HEAD')
        await healthRoute(res, isHead)
        return
      }
      if (rest === '/prompts') {
        if (read) {
          await listRoute(res, isHead)
          return
        }
        if (method === 'POST') {
          await saveRoute(req, res)
          return
        }
        throw new HttpError(405, 'method-not-allowed', 'Method not allowed.', undefined, 'GET, HEAD, POST')
      }
      const itemMatch = /^\/prompts\/([^/]+)$/.exec(rest)
      if (itemMatch !== null) {
        const id = itemMatch[1]
        if (method === 'PATCH') {
          await patchRoute(req, res, id)
          return
        }
        if (method === 'DELETE') {
          await deleteRoute(res, isHead, id)
          return
        }
        throw new HttpError(405, 'method-not-allowed', 'Method not allowed.', undefined, 'PATCH, DELETE')
      }
      const titleMatch = /^\/prompts\/([^/]+)\/title$/.exec(rest)
      if (titleMatch !== null) {
        const id = titleMatch[1]
        if (method === 'POST') {
          await titleRoute(req, res, id)
          return
        }
        throw new HttpError(405, 'method-not-allowed', 'Method not allowed.', undefined, 'POST')
      }
      throw new HttpError(404, 'not-found', 'Not found.')
    } catch (error) {
      if (res.writableEnded) return
      const mapped = mapError(error, limits)
      sendJson(res, isHead, mapped.status, mapped.body, mapped.allow)
    }
  }

  return { handle }
}
