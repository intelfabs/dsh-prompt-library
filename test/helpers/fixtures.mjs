import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash } from 'node:crypto'

export async function makeTempDir(prefix = 'dsh-prompt-library-test-') {
  return mkdtemp(join(tmpdir(), prefix))
}

export async function cleanup(dir) {
  if (!dir) return
  await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
}

export const sha256 = text => createHash('sha256').update(text, 'utf8').digest('hex')
export const normalizeBody = text => text.replace(/\r\n?/g, '\n')
export const PROMPT_ID_RE = /^p_[0-9a-f-]{36}$/
export const FIXED_NOW = 1798626176772

/** Valid ready record per contract §3. Override any field; bodyHash follows body unless given. */
export function makeRecord(overrides = {}) {
  const { body: bodyOverride, bodyHash: hashOverride, ...rest } = overrides
  const body = bodyOverride ?? 'Draft a calm harbor status update for the morning ferry crew.'
  const createdAt = rest.createdAt ?? FIXED_NOW
  const record = {
    id: rest.id ?? 'p_3d3b0f8e-7d69-4b5a-86cf-2c9a19f8bc11',
    body,
    bodyHash: hashOverride ?? sha256(normalizeBody(body)),
    title: rest.title ?? 'Harbor status update',
    titleState: rest.titleState ?? 'ready',
    titleSource: rest.titleSource ?? 'auxiliary',
    createdAt,
    updatedAt: rest.updatedAt ?? createdAt,
    titledAt: rest.titledAt ?? createdAt + 227,
    source: Object.hasOwn(rest, 'source') ? rest.source : { kind: 'message', sessionId: 'session-test-1', messageId: 'message-test-1' },
    ...rest,
  }
  if (record.titleState === 'pending') {
    if (overrides.titleSource === undefined) delete record.titleSource
    if (overrides.titledAt === undefined) delete record.titledAt
  }
  if (record.titleState !== 'fallback' && overrides.titleError === undefined) delete record.titleError
  return record
}

export function makePendingRecord(overrides = {}) {
  const record = makeRecord({
    title: 'Deterministic fallback title',
    titleState: 'pending',
    ...overrides,
  })
  delete record.titleSource
  delete record.titledAt
  delete record.titleError
  return record
}

export function makeFallbackRecord(overrides = {}) {
  return makeRecord({
    title: 'Fallback title',
    titleState: 'fallback',
    titleSource: 'fallback',
    titleError: 'timeout after 15000ms',
    ...overrides,
  })
}

export async function writeStoreFile(stateDir, prompts, envelope = {}) {
  await mkdir(stateDir, { recursive: true })
  const path = join(stateDir, 'prompts.v1.json')
  const content = JSON.stringify({
    version: 1,
    updatedAt: FIXED_NOW,
    prompts,
    ...envelope,
  }, null, 2)
  await writeFile(path, content, 'utf8')
  return { path, content }
}

export async function readStoreFile(stateDir) {
  return readFile(join(stateDir, 'prompts.v1.json'), 'utf8')
}

/** Resolve after `predicate()` is truthy; cheap polling for async queue settlement. */
export async function waitFor(predicate, { timeoutMs = 3000, intervalMs = 5, label = 'condition' } = {}) {
  const started = Date.now()
  for (;;) {
    const value = await predicate()
    if (value) return value
    if (Date.now() - started > timeoutMs) throw new Error(`timed out after ${timeoutMs}ms waiting for ${label}`)
    await new Promise(resolve => setTimeout(resolve, intervalMs))
  }
}

export function tick(ms = 0) {
  return new Promise(resolve => setTimeout(resolve, ms))
}

/** Flush pending microtasks several turns (no wall-clock sleep). */
export async function flushMicrotasks(turns = 8) {
  for (let i = 0; i < turns; i += 1) await Promise.resolve()
}

export function deferred() {
  let resolve
  let reject
  const promise = new Promise((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

const FETCH_BLOCKED_PORTS = new Set([
  1, 7, 9, 11, 13, 15, 17, 19, 20, 21, 22, 23, 25, 37, 42, 43, 53, 69, 77, 79, 87, 95,
  101, 102, 103, 104, 109, 110, 111, 113, 115, 117, 119, 123, 135, 137, 139, 143, 161, 179,
  389, 427, 465, 512, 513, 514, 515, 526, 530, 531, 532, 540, 548, 554, 556, 563, 587, 601,
  636, 989, 990, 993, 995, 1719, 1720, 1723, 2049, 3659, 4045, 5060, 5061, 6000, 6566,
  6665, 6666, 6667, 6668, 6669, 6697, 10080,
])

/** Bind a route server on 127.0.0.1:0 with a port fetch accepts. */
export async function startRouteServer(handler) {
  const server = createServer((req, res) => { void handler(req, res) })
  let port
  for (let attempt = 0; attempt < 50; attempt += 1) {
    await new Promise((resolve, reject) => {
      server.once('error', reject)
      server.listen(0, '127.0.0.1', resolve)
    })
    port = server.address().port
    if (!FETCH_BLOCKED_PORTS.has(port)) break
    await new Promise(resolve => server.close(resolve))
  }
  const base = `http://127.0.0.1:${port}`
  return {
    base,
    port,
    url: path => `${base}${path}`,
    close: () => new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve())),
  }
}

/** fetch wrapper that returns status, headers, parsed JSON (or raw text) and text. */
export async function httpJson(url, { method = 'GET', headers = {}, body, host, raw } = {}) {
  const finalHeaders = { ...headers }
  const init = { method, headers: finalHeaders }
  if (host) init.headers.Host = host
  if (raw !== undefined) {
    init.body = raw
  } else if (body !== undefined) {
    init.body = typeof body === 'string' ? body : JSON.stringify(body)
    if (!Object.keys(finalHeaders).some(key => key.toLowerCase() === 'content-type')) {
      finalHeaders['Content-Type'] = 'application/json'
    }
  }
  const response = await fetch(url, init)
  const text = await response.text()
  let json
  try { json = text === '' ? undefined : JSON.parse(text) } catch { json = undefined }
  return { status: response.status, headers: response.headers, text, json, response }
}

/** Recursively assert no filesystem-looking path leaks inside a JSON value. */
export function findPathLeaks(value, path = '$') {
  const leaks = []
  const visit = (node, at) => {
    if (typeof node === 'string') {
      if (/[A-Za-z]:\\|\\\\[A-Za-z0-9_.-]+\\|\/(?:Users|home|tmp)\/|prompts\.v1\.json|AppData/.test(node)) leaks.push({ at, value: node })
    } else if (Array.isArray(node)) {
      node.forEach((item, index) => visit(item, `${at}[${index}]`))
    } else if (node && typeof node === 'object') {
      for (const [key, child] of Object.entries(node)) visit(child, `${at}.${key}`)
    }
  }
  visit(value, path)
  return leaks
}
