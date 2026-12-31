/**
 * Deterministic fallback titles, sanitization of model-generated titles, and
 * the prompt text used for the auxiliary title request (docs/API-CONTRACT.md
 * §5.2–§5.3).
 */
import { truncateCodePoints } from './util.js'
import { languageName } from './language.js'

/** Literal marker stubs can use to identify a title call. */
export const TITLE_MARKER = 'SAVED_PROMPT_FOR_TITLE'

/** Operating-system-command escape sequences, including unterminated tails. */
const OSC_SEQUENCE = /(?:\u001B\]|\u009D)(?:(?!\u0007|\u001B\\)[\s\S])*(?:\u0007|\u001B\\|$)/gu
/** Control-sequence-introducer escapes such as SGR color codes. */
const CSI_SEQUENCE = /(?:\u001B\[|\u009B)[0-?]*[ -/]*[@-~]/gu
/** Remaining two-byte ESC control sequences. */
const ESC_SEQUENCE = /\u001B[@-_]/gu
/** Non-whitespace C0/C1 control characters. */
const CONTROL_CHARACTER = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/gu
/** Directional and invisible controls that can make a displayed title deceptive. */
const DIRECTIONAL_CONTROL = /[\u200B\u200E\u200F\u202A-\u202E\u2060-\u2064\u2066-\u206F\uFEFF]/gu

const QUOTE_PAIRS = [
  ['"', '"'],
  ["'", "'"],
  ['\u201C', '\u201D'],
  ['\u2018', '\u2019'],
  ['\u300C', '\u300D'],
  ['\u300E', '\u300F'],
  ['\u00AB', '\u00BB'],
]

/** Leading localized "Title:" labels a model may add; dropped after undressing. */
const TITLE_LABEL = /^(?:[*_`"'\u201C\u201D\u2018\u2019]+)?\s*(?:prompt\s+title|title|name|prompt|\u6807\u9898|\u6807\u9898\u540D|\u984C\u540D|\u9898\u76EE|\u540D\u7A31|\u540D\u79F0|\u30BF\u30A4\u30C8\u30EB|\uC81C\uBAA9|t\u00EDtulo|titulo|titre|titel|\u0437\u0430\u0433\u043E\u043B\u043E\u0432\u043E\u043A|\u043D\u0430\u0437\u0432\u0430\u043D\u0438\u0435|\u0437\u0430\u0433\u043B\u0430\u0432\u0438\u0435)\s*[*_`]*\s*[:\uFF1A](?:\s*[*_`]+(?=\s|$))?\s*/iu

function normalizeMax(value, fallbackValue) {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1 ? value : fallbackValue
}

/** Strip terminal escape sequences and unsafe control characters. */
export function stripUnsafeTitleText(input) {
  return String(input)
    .replace(OSC_SEQUENCE, '')
    .replace(CSI_SEQUENCE, '')
    .replace(ESC_SEQUENCE, '')
    .replace(CONTROL_CHARACTER, '')
    .replace(DIRECTIONAL_CONTROL, '')
}

/** True for a line that contains only a Markdown code fence (optional info). */
function isFenceOnlyLine(line) {
  const match = /^( {0,3})(`{3,}|~{3,})(.*)$/.exec(line)
  if (match === null) return false
  const fence = match[2]
  const info = match[3]
  if (fence[0] === '`') return !info.includes('`')
  return true
}

/** Strip leading Markdown block markers: headings, quotes, lists. */
function stripLeadingBlockMarkers(input) {
  let s = input.trim()
  for (let i = 0; i < 8; i += 1) {
    const next = s
      .replace(/^#{1,6}\s+/, '')
      .replace(/^#{1,6}$/, '')
      .replace(/^>\s*/, '')
      .replace(/^(?:[-*+]|\d+[.)])\s+/, '')
    if (next === s) break
    s = next.trim()
  }
  return s.replace(/\s+#+\s*$/, '').trim()
}

/** Strip matched surrounding quote marks. */
function stripSurroundingQuotes(input) {
  let s = input.trim()
  for (let i = 0; i < 8; i += 1) {
    const before = s
    for (const [open, close] of QUOTE_PAIRS) {
      if (s.length >= open.length + close.length && s.startsWith(open) && s.endsWith(close)) {
        s = s.slice(open.length, s.length - close.length).trim()
        break
      }
    }
    if (s === before) break
  }
  return s
}

/** Strip paired emphasis markers while preserving in-word underscores. */
function stripEmphasis(input) {
  let s = input
  for (let i = 0; i < 4; i += 1) {
    const before = s
    s = s.replace(/\*{1,3}(?=\S)([^*\n]+?)(?<=\S)\*{1,3}/g, '$1')
    s = s.replace(/(?<![\p{L}\p{N}])_{1,3}(?=\S)([^_\n]+?)(?<=\S)_{1,3}(?![\p{L}\p{N}])/gu, '$1')
    if (s === before) break
  }
  return s
}

/** Strip a wrapping-backtick run pair; a backtick-only string becomes empty. */
function stripBacktickWrapper(input) {
  let s = input
  if (/^`+$/.test(s)) return ''
  if (s.startsWith('`') && s.endsWith('`')) {
    const open = /^`+/.exec(s)[0].length
    const close = /`+$/.exec(s)[0].length
    const n = Math.min(open, close)
    s = s.slice(n, s.length - n).trim()
  }
  return s
}

/** Remove wrapping emphasis, backtick, or quote marks (repeatedly). */
function stripPairedWrappers(input) {
  let s = input.trim()
  for (let i = 0; i < 16; i += 1) {
    const before = s
    if (s.includes('`')) s = stripBacktickWrapper(s)
    for (const [open, close] of QUOTE_PAIRS) {
      if (s.length >= open.length + close.length && s.startsWith(open) && s.endsWith(close)) {
        s = s.slice(open.length, s.length - close.length).trim()
        break
      }
    }
    if (/^[*_]+$/.test(s)) {
      s = ''
    } else {
      for (const ch of ['*', '_']) {
        if (s.length >= 2 && s.startsWith(ch) && s.endsWith(ch)) {
          s = s.slice(1, -1).trim()
        }
      }
    }
    if (s === before) break
  }
  return s
}

/** Drop a leading localized Title:/标题: style label. */
function stripTitleLabel(input) {
  let s = input.trim()
  for (let i = 0; i < 3; i += 1) {
    const next = s.replace(TITLE_LABEL, '').trim()
    if (next === s) break
    s = next
  }
  return s
}

/** Clean one candidate line for the deterministic fallback title. */
function cleanFallbackCandidate(line) {
  let s = stripLeadingBlockMarkers(line)
  s = s.replace(/`+/g, '')
  s = stripEmphasis(s)
  s = stripSurroundingQuotes(s)
  return s.replace(/\s+/g, ' ').trim()
}

/**
 * Deterministic fallback title derived from the body without any model call.
 *
 * @param {string} body stored prompt body
 * @param {number} [maxTitleChars]
 * @returns {string} nonblank title within the code-point limit
 */
export function fallbackTitle(body, maxTitleChars = 60) {
  const max = normalizeMax(maxTitleChars, 60)
  const text = stripUnsafeTitleText(String(body).replace(/\r\n?/g, '\n'))
  const lines = text.split('\n')
  let title = ''
  for (const line of lines) {
    if (line.trim() === '' || isFenceOnlyLine(line)) continue
    title = cleanFallbackCandidate(line)
    break
  }
  if (title === '') {
    const firstNonblank = lines.find((line) => line.trim() !== '')
    title = firstNonblank === undefined ? '' : firstNonblank.replace(/\s+/g, ' ').trim()
  }
  if (title === '') title = 'Untitled prompt'
  return truncateCodePoints(title, max, '\u2026')
}

/**
 * Sanitize an untrusted model-generated title into one plain-text line.
 * Returns '' when nothing usable remains (the caller treats that as failure).
 *
 * @param {unknown} raw model output text
 * @param {number} [maxTitleChars]
 * @returns {string}
 */
export function sanitizeGeneratedTitle(raw, maxTitleChars = 60) {
  const max = normalizeMax(maxTitleChars, 60)
  if (typeof raw !== 'string') return ''
  const text = stripUnsafeTitleText(raw.replace(/\r\n?/g, '\n'))
  let line = ''
  for (const candidate of text.split('\n')) {
    if (candidate.trim() !== '') {
      line = candidate.trim()
      break
    }
  }
  if (line === '') return ''
  let s = line
  for (let pass = 0; pass < 6; pass += 1) {
    const before = s
    s = stripLeadingBlockMarkers(s)
    s = stripPairedWrappers(s)
    s = stripTitleLabel(s)
    s = stripPairedWrappers(s)
    s = s.replace(/\s+/g, ' ').trim()
    if (s === before) break
  }
  s = stripPairedWrappers(s).replace(/\s+/g, ' ').trim()
  if (s === '') return ''
  return truncateCodePoints(s, max, '\u2026')
}

/**
 * Resolve an explicit title language target to `{ code, name }`, or null.
 * Accepts a detection object (`{ code, name?, confidence? }`) or a language
 * code string. Unknown codes fall back to the generic prompt.
 */
function resolveLanguageTarget(target) {
  if (target === null || target === undefined) return null
  if (typeof target === 'string') {
    if (languageName(target) === '') return null
    return { code: target.trim().toLowerCase().split(/[-_]/)[0], name: languageName(target) }
  }
  if (typeof target !== 'object') return null
  if (typeof target.code !== 'string') return null
  const canonical = languageName(target.code)
  if (canonical === '') return null
  const code = target.code.trim().toLowerCase().split(/[-_]/)[0]
  const supplied = typeof target.name === 'string' ? target.name.trim() : ''
  const name = supplied !== '' && /^[\p{L}\p{M}][\p{L}\p{M} -]{0,39}$/u.test(supplied) ? supplied : canonical
  return { code, name }
}

/**
 * System prompt for the auxiliary title task. Explicitly tells the model the
 * required output contract. When a language target is passed, the prompt names
 * that language unambiguously; without one it keeps the generic fallback.
 */
export function buildTitleSystemPrompt(maxTitleChars = 60, target) {
  const max = normalizeMax(maxTitleChars, 60)
  const language = resolveLanguageTarget(target)
  const languageInstruction = language === null
    ? "Write the title in the prompt's own language."
    : `Write the title in ${language.name} (${language.code}). Do not use any other language for the title.`
  return [
    'You write a title for a prompt saved in a personal Prompt Library.',
    'Write one short title that says what the prompt asks for.',
    languageInstruction,
    'Use plain text only: no quotes, no Markdown, no code ticks, no emoji, and no trailing punctuation.',
    'Output only the title text itself — no explanation, no preamble, and no label such as "Title:".',
    `Use at most ${max} characters.`,
  ].join('\n')
}

/**
 * User message for the auxiliary title task. It always starts with the
 * literal `SAVED_PROMPT_FOR_TITLE` marker, followed by the body truncated to
 * `maxInputChars` Unicode code points.
 */
export function buildTitleUserText(body, maxInputChars = 6000) {
  const max = normalizeMax(maxInputChars, 6000)
  const text = truncateCodePoints(String(body), max)
  return `${TITLE_MARKER}\n\n${text}`
}
