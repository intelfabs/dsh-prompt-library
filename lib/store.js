/**
 * Crash-safe, serialized Prompt Library store (docs/API-CONTRACT.md §3–§4).
 *
 * - The JSON file is loaded lazily through a single-flight promise.
 * - A missing file is a valid empty library; any parse/schema/hash failure
 *   makes the store corrupt and every read/mutation rejects with a typed
 *   `StoreError` whose `code` is `STORE_CORRUPT`. Corrupt bytes are never
 *   overwritten or repaired automatically.
 * - Mutations run one at a time through a promise chain. Each writes a
 *   sibling temp file, fsyncs it, closes it, and renames it over the
 *   destination; the new in-memory state is published only after the write
 *   succeeds, so a failed write leaves both prior states intact.
 */
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { normalizeLimits } from './limits.js'
import { fallbackTitle } from './titles-format.js'
import {
  atomicWriteFile, codePointLength, isPlainObject, isPromptId, isSafeId, normalizeNewlines, sha256Hex,
} from './util.js'

/** Typed store error surfaced by routes with stable contract codes. */
export class StoreError extends Error {
  /**
   * @param {string} code machine code ('STORE_CORRUPT', 'DUPLICATE_BODY', 'LIMIT_REACHED', 'PROMPT_NOT_FOUND', 'INVALID_BODY', 'BODY_TOO_LONG', 'EMPTY_TITLE', 'TITLE_TOO_LONG', 'STORE_IO', 'INVALID_TITLE', 'INVALID_SOURCE')
   * @param {string} message safe human message
   * @param {Record<string, unknown>} [extra] `.detail`, `.existingId`, ...
   */
  constructor(code, message, extra = undefined) {
    super(message)
    this.name = 'StoreError'
    this.code = code
    if (extra !== undefined && extra !== null) Object.assign(this, extra)
  }
}

const ENVELOPE_KEYS = new Set(['version', 'updatedAt', 'prompts'])
const RECORD_KEYS = new Set([
  'id', 'body', 'bodyHash', 'title', 'titleState', 'titleSource', 'titleError',
  'createdAt', 'updatedAt', 'titledAt', 'source',
])
const SOURCE_MESSAGE_KEYS = new Set(['kind', 'sessionId', 'messageId'])
const SOURCE_BLOCK_KEYS = new Set(['kind', 'sessionId', 'lang'])
const HEX64 = /^[0-9a-f]{64}$/

function corrupt(detail) {
  return new StoreError('STORE_CORRUPT', `Prompt Library storage is damaged: ${detail}`, { detail })
}

function isTimestamp(value) {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

/**
 * Validate a `source` value. Null is used for manually added prompts (and
 * hand-authored fixtures).
 * @returns {{ok:true, value:object|null}|{ok:false, detail:string}}
 */
function checkSource(source) {
  if (source === null) return { ok: true, value: null }
  if (!isPlainObject(source)) return { ok: false, detail: 'source must be null or an object' }
  if (source.kind === 'message') {
    for (const key of Object.keys(source)) {
      if (!SOURCE_MESSAGE_KEYS.has(key)) return { ok: false, detail: `unexpected source field "${key}"` }
    }
    if (!isSafeId(source.sessionId)) return { ok: false, detail: 'invalid source.sessionId' }
    if (!isSafeId(source.messageId)) return { ok: false, detail: 'invalid source.messageId' }
    return {
      ok: true,
      value: { kind: 'message', sessionId: source.sessionId, messageId: source.messageId },
    }
  }
  if (source.kind === 'block') {
    for (const key of Object.keys(source)) {
      if (!SOURCE_BLOCK_KEYS.has(key)) return { ok: false, detail: `unexpected source field "${key}"` }
    }
    if (!isSafeId(source.sessionId)) return { ok: false, detail: 'invalid source.sessionId' }
    if (source.lang !== 'prompt') return { ok: false, detail: 'invalid source.lang' }
    return { ok: true, value: { kind: 'block', sessionId: source.sessionId, lang: 'prompt' } }
  }
  return { ok: false, detail: 'invalid source.kind' }
}

function validateRecord(raw, index, limits) {
  const where = `record ${index}`
  if (!isPlainObject(raw)) throw corrupt(`${where} must be an object`)
  for (const key of Object.keys(raw)) {
    if (!RECORD_KEYS.has(key)) throw corrupt(`${where} has unexpected field "${key}"`)
  }
  const {
    id, body, bodyHash, title, titleState, titleSource, titleError, createdAt, updatedAt, titledAt, source,
  } = raw
  if (typeof id !== 'string' || !isPromptId(id)) throw corrupt(`${where} has an invalid id`)
  if (typeof body !== 'string' || body.trim() === '') throw corrupt(`${where} body must be a nonblank string`)
  if (body.includes('\r')) throw corrupt(`${where} body must use normalized line endings`)
  if (codePointLength(body) > limits.maxBodyChars) {
    throw corrupt(`${where} body exceeds ${limits.maxBodyChars} characters`)
  }
  if (typeof bodyHash !== 'string' || !HEX64.test(bodyHash)) throw corrupt(`${where} has an invalid bodyHash`)
  if (sha256Hex(body) !== bodyHash) throw corrupt(`${where} bodyHash does not match body`)
  if (typeof title !== 'string' || title.trim() === '') throw corrupt(`${where} title must be a nonblank string`)
  if (codePointLength(title) > limits.maxTitleChars) {
    throw corrupt(`${where} title exceeds ${limits.maxTitleChars} characters`)
  }
  if (titleState !== 'pending' && titleState !== 'ready' && titleState !== 'fallback') {
    throw corrupt(`${where} has an invalid titleState`)
  }
  if (!isTimestamp(createdAt) || !isTimestamp(updatedAt)) throw corrupt(`${where} has invalid timestamps`)
  if (titledAt !== undefined && !isTimestamp(titledAt)) throw corrupt(`${where} has an invalid titledAt`)
  if (titleState === 'pending') {
    if (titleSource !== undefined) throw corrupt(`${where} titleSource must be absent while pending`)
    if (titleError !== undefined) throw corrupt(`${where} titleError must be absent while pending`)
    if (titledAt !== undefined) throw corrupt(`${where} titledAt must be absent while pending`)
  } else if (titleState === 'ready') {
    if (titleSource !== 'auxiliary' && titleSource !== 'user') {
      throw corrupt(`${where} ready record requires titleSource auxiliary or user`)
    }
    if (titleError !== undefined) throw corrupt(`${where} titleError must be absent on ready records`)
    if (titledAt === undefined) throw corrupt(`${where} ready record requires titledAt`)
  } else {
    if (titleSource !== 'fallback') throw corrupt(`${where} fallback record requires titleSource fallback`)
    if (titleError !== undefined) {
      if (typeof titleError !== 'string' || codePointLength(titleError) > 200) {
        throw corrupt(`${where} titleError must be a string of at most 200 characters`)
      }
    }
    if (titledAt === undefined) throw corrupt(`${where} fallback record requires titledAt`)
  }
  const sourceCheck = checkSource(source)
  if (!sourceCheck.ok) throw corrupt(`${where} ${sourceCheck.detail}`)
  return {
    id,
    body,
    bodyHash,
    title,
    titleState,
    ...(titleSource !== undefined ? { titleSource } : {}),
    ...(titleError !== undefined ? { titleError } : {}),
    createdAt,
    updatedAt,
    ...(titledAt !== undefined ? { titledAt } : {}),
    source: sourceCheck.value,
  }
}

function validateEnvelope(parsed, limits) {
  if (!isPlainObject(parsed)) throw corrupt('envelope must be a JSON object')
  for (const key of Object.keys(parsed)) {
    if (!ENVELOPE_KEYS.has(key)) throw corrupt(`envelope has unexpected field "${key}"`)
  }
  if (parsed.version !== 1) throw corrupt('unsupported storage version')
  if (!isTimestamp(parsed.updatedAt)) throw corrupt('envelope updatedAt must be a non-negative integer')
  if (!Array.isArray(parsed.prompts)) throw corrupt('envelope prompts must be an array')
  if (parsed.prompts.length > limits.maxPrompts) {
    throw corrupt(`store holds more than ${limits.maxPrompts} prompts`)
  }
  const prompts = []
  const ids = new Set()
  const hashes = new Set()
  for (let i = 0; i < parsed.prompts.length; i += 1) {
    const record = validateRecord(parsed.prompts[i], i, limits)
    if (ids.has(record.id)) throw corrupt(`duplicate prompt id at record ${i}`)
    if (hashes.has(record.bodyHash)) throw corrupt(`duplicate prompt body at record ${i}`)
    ids.add(record.id)
    hashes.add(record.bodyHash)
    prompts.push(record)
  }
  return { version: 1, updatedAt: parsed.updatedAt, prompts }
}

function cloneSource(source) {
  return source === null ? null : structuredClone(source)
}

/**
 * @param {{stateDir?: string, filePath?: string, limits?: object}} [options]
 */
export function createPromptStore(options = {}) {
  const limits = normalizeLimits(options.limits ?? {})
  const stateDir = typeof options.stateDir === 'string' && options.stateDir !== ''
    ? options.stateDir
    : join(process.cwd(), 'dsh-prompt-library')
  const resolvedFile = typeof options.filePath === 'string' && options.filePath !== ''
    ? options.filePath
    : join(stateDir, 'prompts.v1.json')

  /** @type {{version:number, updatedAt:number, prompts:any[]}|null} */
  let state = null
  /** @type {StoreError|null} */
  let corruptError = null
  /** @type {Promise<any>|null} */
  let loadPromise = null
  /** @type {Promise<void>} */
  let chain = Promise.resolve()
  let lastStamp = 0

  function nextNow() {
    let now = Date.now()
    if (now <= lastStamp) now = lastStamp + 1
    lastStamp = now
    return now
  }

  async function readStateFromDisk() {
    let raw
    try {
      raw = await readFile(resolvedFile, 'utf8')
    } catch (error) {
      // A missing file is a valid empty library. Signal it as "not cached":
      // every caller sees an empty list, and no state is pinned until a file
      // exists or this instance writes one, so another instance's later write
      // (or an externally created file) is observed on the next read.
      if (error?.code === 'ENOENT') return null
      throw new StoreError('STORE_IO', 'Prompt Library storage could not be read.')
    }
    let parsed
    try {
      parsed = JSON.parse(raw)
    } catch {
      throw corrupt('invalid JSON')
    }
    return validateEnvelope(parsed, limits)
  }

  function ensureLoaded() {
    if (state !== null) return Promise.resolve(state)
    if (corruptError !== null) return Promise.reject(corruptError)
    if (loadPromise === null) {
      loadPromise = readStateFromDisk().then(
        (loaded) => {
          if (loaded === null) {
            loadPromise = null
            return { version: 1, updatedAt: 0, prompts: [] }
          }
          state = loaded
          let stamp = loaded.updatedAt
          for (const record of loaded.prompts) {
            stamp = Math.max(stamp, record.createdAt, record.updatedAt, record.titledAt ?? 0)
          }
          lastStamp = stamp
          return loaded
        },
        (error) => {
          if (error instanceof StoreError && error.code === 'STORE_CORRUPT') corruptError = error
          else loadPromise = null
          throw error
        },
      )
    }
    return loadPromise
  }

  async function persist(nextState) {
    const json = `${JSON.stringify(nextState, null, 2)}\n`
    try {
      await atomicWriteFile(resolvedFile, json)
    } catch (error) {
      const code = typeof error?.code === 'string' ? ` (${error.code})` : ''
      throw new StoreError('STORE_IO', `Prompt Library storage could not be written${code}.`)
    }
    state = nextState
  }

  /** Serialize one mutation behind every earlier mutation. */
  function enqueue(task) {
    const run = chain.then(task)
    chain = run.then(() => undefined, () => undefined)
    return run
  }

  function sortedClones(prompts) {
    return prompts
      .slice()
      .sort((a, b) => (b.createdAt - a.createdAt) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
      .map((record) => structuredClone(record))
  }

  function normalizeAndCheckBody(body) {
    if (typeof body !== 'string') throw new StoreError('INVALID_BODY', 'The prompt body must be a string.')
    const normalized = normalizeNewlines(body)
    if (normalized.trim() === '') throw new StoreError('INVALID_BODY', 'The prompt body cannot be empty.')
    if (codePointLength(normalized) > limits.maxBodyChars) {
      throw new StoreError('BODY_TOO_LONG', `Prompt body exceeds ${limits.maxBodyChars} characters.`)
    }
    return normalized
  }

  /** Normalize a user-authored title to one clean, nonblank line. */
  function normalizeAndCheckTitle(title) {
    if (typeof title !== 'string') throw new StoreError('INVALID_TITLE', 'The prompt title must be a string.')
    const normalized = title.replace(/[\s\u0000-\u001f\u007f]+/gu, ' ').trim()
    if (normalized === '') throw new StoreError('EMPTY_TITLE', 'The prompt title cannot be empty.')
    if (codePointLength(normalized) > limits.maxTitleChars) {
      throw new StoreError('TITLE_TOO_LONG', `Prompt title exceeds ${limits.maxTitleChars} characters.`)
    }
    return normalized
  }

  async function load() {
    const loaded = await ensureLoaded()
    return sortedClones(loaded.prompts)
  }

  async function list() {
    return load()
  }

  async function get(id) {
    if (typeof id !== 'string') return undefined
    const loaded = await ensureLoaded()
    const record = loaded.prompts.find((item) => item.id === id)
    return record === undefined ? undefined : structuredClone(record)
  }

  function save(input) {
    return enqueue(async () => {
      const loaded = await ensureLoaded()
      const body = normalizeAndCheckBody(input?.body)
      const sourceCheck = checkSource(input?.source === undefined ? null : input.source)
      if (!sourceCheck.ok) throw new StoreError('INVALID_SOURCE', 'The prompt source is invalid.')
      const bodyHash = sha256Hex(body)
      const existing = loaded.prompts.find((item) => item.bodyHash === bodyHash)
      if (existing !== undefined) {
        return { prompt: structuredClone(existing), created: false, deduped: true }
      }
      if (loaded.prompts.length >= limits.maxPrompts) {
        throw new StoreError('LIMIT_REACHED', `Prompt Library is full (${limits.maxPrompts} prompts).`)
      }
      const now = nextNow()
      const record = {
        id: `p_${randomUUID()}`,
        body,
        bodyHash,
        title: fallbackTitle(body, limits.maxTitleChars),
        titleState: 'pending',
        createdAt: now,
        updatedAt: now,
        source: sourceCheck.value,
      }
      const nextState = { version: 1, updatedAt: now, prompts: [...loaded.prompts, record] }
      await persist(nextState)
      return { prompt: structuredClone(record), created: true, deduped: false }
    })
  }

  /**
   * Update a prompt's body, its user-authored title, or both in one atomic
   * write. A body-only edit of an automatic title retains the existing
   * re-naming behaviour; a manual title is neither re-named nor overwritten.
   */
  function updatePrompt(id, patch) {
    return enqueue(async () => {
      const loaded = await ensureLoaded()
      const index = loaded.prompts.findIndex((item) => item.id === id)
      if (index === -1) throw new StoreError('PROMPT_NOT_FOUND', 'Prompt not found.')
      const current = loaded.prompts[index]
      const input = isPlainObject(patch) ? patch : {}
      const hasBody = Object.prototype.hasOwnProperty.call(input, 'body')
      const hasTitle = Object.prototype.hasOwnProperty.call(input, 'title')
      if (!hasBody && !hasTitle) {
        return { prompt: structuredClone(current), changed: false, bodyChanged: false, titleChanged: false }
      }

      let body = current.body
      let bodyHash = current.bodyHash
      let bodyChanged = false
      if (hasBody) {
        const normalized = normalizeAndCheckBody(input.body)
        bodyChanged = normalized !== current.body
        if (bodyChanged) {
          bodyHash = sha256Hex(normalized)
          const clash = loaded.prompts.find((item) => item.id !== id && item.bodyHash === bodyHash)
          if (clash !== undefined) {
            throw new StoreError('DUPLICATE_BODY', 'That prompt already exists in the library.', { existingId: clash.id })
          }
          body = normalized
        }
      }

      let title = current.title
      let titleState = current.titleState
      let titleSource = current.titleSource
      let titleError = current.titleError
      let titledAt = current.titledAt
      let titleChanged = false

      if (hasTitle) {
        const normalized = normalizeAndCheckTitle(input.title)
        titleChanged = normalized !== current.title || current.titleSource !== 'user'
        title = normalized
        titleState = 'ready'
        titleSource = 'user'
        titleError = undefined
        titledAt = undefined
      } else if (bodyChanged && current.titleSource !== 'user') {
        // Preserve the existing automatic re-naming flow for body-only edits.
        titleState = 'pending'
        titleSource = undefined
        titleError = undefined
        titledAt = undefined
      }

      if (!bodyChanged && !titleChanged) {
        return { prompt: structuredClone(current), changed: false, bodyChanged: false, titleChanged: false }
      }

      const now = nextNow()
      const settledAt = hasTitle ? now : titledAt
      const updated = {
        id: current.id,
        body,
        bodyHash,
        title,
        titleState,
        ...(titleSource !== undefined ? { titleSource } : {}),
        ...(titleError !== undefined ? { titleError } : {}),
        createdAt: current.createdAt,
        updatedAt: now,
        ...(settledAt !== undefined ? { titledAt: settledAt } : {}),
        source: cloneSource(current.source),
      }
      const prompts = loaded.prompts.slice()
      prompts[index] = updated
      await persist({ version: 1, updatedAt: now, prompts })
      return { prompt: structuredClone(updated), changed: true, bodyChanged, titleChanged }
    })
  }

  /** Backward-compatible body-only operation. */
  function updateBody(id, body) {
    return updatePrompt(id, { body })
  }

  /** Save a user-authored title without touching the prompt body. */
  function updateTitle(id, title) {
    return updatePrompt(id, { title })
  }

  function deletePrompt(id) {
    return enqueue(async () => {
      const loaded = await ensureLoaded()
      const index = loaded.prompts.findIndex((item) => item.id === id)
      if (index === -1) throw new StoreError('PROMPT_NOT_FOUND', 'Prompt not found.')
      const now = nextNow()
      const prompts = loaded.prompts.filter((_, position) => position !== index)
      await persist({ version: 1, updatedAt: now, prompts })
      return { id }
    })
  }

  function setTitlePending(id) {
    return enqueue(async () => {
      const loaded = await ensureLoaded()
      const index = loaded.prompts.findIndex((item) => item.id === id)
      if (index === -1) throw new StoreError('PROMPT_NOT_FOUND', 'Prompt not found.')
      const current = loaded.prompts[index]
      const now = nextNow()
      const updated = {
        id: current.id,
        body: current.body,
        bodyHash: current.bodyHash,
        title: current.title,
        titleState: 'pending',
        createdAt: current.createdAt,
        updatedAt: now,
        source: cloneSource(current.source),
      }
      const prompts = loaded.prompts.slice()
      prompts[index] = updated
      await persist({ version: 1, updatedAt: now, prompts })
      return structuredClone(updated)
    })
  }

  function finalizeTitle(id, decide) {
    return enqueue(async () => {
      const loaded = await ensureLoaded()
      const index = loaded.prompts.findIndex((item) => item.id === id)
      const current = index === -1 ? undefined : loaded.prompts[index]
      if (typeof decide !== 'function') throw new StoreError('INVALID_TITLE', 'A title settlement decision is required.')
      const outcome = decide(current === undefined ? undefined : structuredClone(current))
      if (outcome === null || outcome === undefined) {
        return { prompt: current === undefined ? null : structuredClone(current), changed: false }
      }
      if (!isPlainObject(outcome)) throw new StoreError('INVALID_TITLE', 'The title settlement is invalid.')
      const title = outcome.title
      const titleState = outcome.titleState
      if (typeof title !== 'string' || title.trim() === '') {
        throw new StoreError('INVALID_TITLE', 'The title must be a nonblank string.')
      }
      if (codePointLength(title) > limits.maxTitleChars) {
        throw new StoreError('INVALID_TITLE', 'The title is too long.')
      }
      if (titleState !== 'ready' && titleState !== 'fallback') {
        throw new StoreError('INVALID_TITLE', 'The title state is invalid.')
      }
      let titleSource
      let titleError
      if (titleState === 'ready') {
        if (outcome.titleSource !== undefined && outcome.titleSource !== 'auxiliary') {
          throw new StoreError('INVALID_TITLE', 'The title source is invalid.')
        }
        titleSource = 'auxiliary'
      } else {
        if (outcome.titleSource !== undefined && outcome.titleSource !== 'fallback') {
          throw new StoreError('INVALID_TITLE', 'The title source is invalid.')
        }
        titleSource = 'fallback'
        if (outcome.titleError !== undefined) {
          if (typeof outcome.titleError !== 'string' || codePointLength(outcome.titleError) > 200) {
            throw new StoreError('INVALID_TITLE', 'The title diagnostic is invalid.')
          }
          titleError = outcome.titleError
        }
      }
      const now = nextNow()
      const updated = {
        id: current.id,
        body: current.body,
        bodyHash: current.bodyHash,
        title,
        titleState,
        titleSource,
        ...(titleError !== undefined ? { titleError } : {}),
        createdAt: current.createdAt,
        updatedAt: now,
        titledAt: now,
        source: cloneSource(current.source),
      }
      const prompts = loaded.prompts.slice()
      prompts[index] = updated
      await persist({ version: 1, updatedAt: now, prompts })
      return { prompt: structuredClone(updated), changed: true }
    })
  }

  function whenIdle() {
    return chain.then(() => undefined)
  }

  return {
    filePath: resolvedFile,
    limits,
    load,
    list,
    get,
    save,
    updatePrompt,
    updateBody,
    updateTitle,
    delete: deletePrompt,
    setTitlePending,
    finalizeTitle,
    whenIdle,
  }
}
