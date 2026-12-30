/**
 * Small dependency-free helpers shared by the host modules: hashing, line
 * ending normalization, Unicode code-point counting/truncation, id checks, and
 * crash-safe atomic file replacement.
 */
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, open, rename, rm } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'

/** Safe identifier accepted from the wire for sessionId/messageId. */
export const SAFE_ID_PATTERN = /^[A-Za-z0-9._:-]{1,200}$/

/** Prompt identifier accepted from the wire and written to disk. */
export const PROMPT_ID_PATTERN = /^p_[0-9a-f-]{36}$/

/** Lowercase hex SHA-256 of the UTF-8 bytes of `data`. */
export function sha256Hex(data) {
  return createHash('sha256').update(data, 'utf8').digest('hex')
}

/** Normalize CRLF and lone CR line endings to LF. */
export function normalizeNewlines(text) {
  return String(text).replace(/\r\n?/g, '\n')
}

/** Count Unicode code points (not UTF-16 code units). */
export function codePointLength(text) {
  return Array.from(String(text)).length
}

/**
 * Truncate to at most `max` Unicode code points. When characters are removed
 * and `ellipsis` is supplied, one code point is reserved for the ellipsis.
 */
export function truncateCodePoints(input, max, ellipsis = '') {
  const chars = Array.from(String(input))
  if (chars.length <= max) return String(input)
  if (max <= 0) return ''
  if (ellipsis === '') return chars.slice(0, max).join('')
  const ell = Array.from(ellipsis)
  if (ell.length >= max) return ell.slice(0, max).join('')
  return chars.slice(0, max - ell.length).join('') + ellipsis
}

/** Truncate to at most `max` code points without adding any marker. */
export function truncateText(input, max) {
  return truncateCodePoints(input, max, '')
}

/** True for non-array, non-null plain-ish objects (JSON parsed objects). */
export function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/** True when `value` matches the wire-safe sessionId/messageId pattern. */
export function isSafeId(value) {
  return typeof value === 'string' && SAFE_ID_PATTERN.test(value)
}

/** True when `value` matches the wire prompt id pattern `p_<36 chars>`. */
export function isPromptId(value) {
  return typeof value === 'string' && PROMPT_ID_PATTERN.test(value)
}

/**
 * Crash-safe atomic replacement: write a sibling temp file, fsync it, close
 * it, then rename over the destination. On Windows `rename` can refuse while
 * the destination is held; `EPERM`/`EEXIST` falls back to removing the
 * destination first. Temp files are cleaned up on any failure.
 *
 * @param {string} filePath destination path
 * @param {string | Uint8Array} data content
 */
export async function atomicWriteFile(filePath, data) {
  const dir = dirname(filePath)
  await mkdir(dir, { recursive: true })
  const temp = join(dir, `.${basename(filePath)}.tmp-${process.pid}-${randomUUID()}`)
  let handle
  try {
    handle = await open(temp, 'w')
    await handle.writeFile(data)
    await handle.sync()
    await handle.close()
    handle = undefined
  } catch (error) {
    if (handle !== undefined) {
      try { await handle.close() } catch { /* ignore */ }
    }
    try { await rm(temp, { force: true }) } catch { /* ignore */ }
    throw error
  }
  try {
    await rename(temp, filePath)
  } catch (error) {
    if (error?.code === 'EPERM' || error?.code === 'EEXIST') {
      try {
        await rm(filePath, { force: true })
        await rename(temp, filePath)
      } catch (retryError) {
        try { await rm(temp, { force: true }) } catch { /* ignore */ }
        throw retryError
      }
    } else {
      try { await rm(temp, { force: true }) } catch { /* ignore */ }
      throw error
    }
  }
}
