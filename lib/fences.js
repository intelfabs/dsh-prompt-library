/**
 * Single-fence extraction for saved replies (docs/API-CONTRACT.md §5.1).
 */

/**
 * Parse a line as an opening fence: 0–3 leading spaces, then at least 3
 * backticks or 3 tildes, then an optional info string. A backtick fence's
 * info string may not contain a backtick.
 *
 * @param {string} line
 * @returns {{indent:number, char:string, length:number}|null}
 */
function parseOpeningFence(line) {
  const match = /^( {0,3})(`{3,}|~{3,})(.*)$/.exec(line)
  if (match === null) return null
  const [, indent, fence, info] = match
  const char = fence[0]
  if (char === '`' && info.includes('`')) return null
  return { indent: indent.length, char, length: fence.length }
}

/** True when `line` closes a fence of `char` opened with `minLength`. */
function isClosingFence(line, char, minLength) {
  const match = /^( {0,3})(`{3,}|~{3,})[ \t]*$/.exec(line)
  if (match === null) return false
  const fence = match[2]
  return fence[0] === char && fence.length >= minLength
}

/** Remove up to `indent` leading spaces from one content line. */
function stripIndent(line, indent) {
  let removed = 0
  while (removed < indent && line[removed] === ' ') removed += 1
  return line.slice(removed)
}

/**
 * If the whole reply is one fenced block, return its inner content (line
 * endings normalized to LF, up to the opening fence's indentation removed from
 * each content line). Otherwise return the whole reply normalized to LF.
 *
 * The opening fence must be the first nonblank line. The first matching
 * closing fence must leave no nonblank lines after it; a reply with any other
 * nonblank prose outside that single fence, or with no valid closing fence,
 * is stored as the entire reply.
 *
 * @param {string} text resolved reply text
 * @returns {string} stored body candidate
 */
export function unwrapSingleFence(text) {
  const normalized = String(text).replace(/\r\n?/g, '\n')
  const lines = normalized.split('\n')
  let first = -1
  for (let i = 0; i < lines.length; i += 1) {
    if (lines[i].trim() !== '') {
      first = i
      break
    }
  }
  if (first === -1) return normalized
  const opening = parseOpeningFence(lines[first])
  if (opening === null) return normalized
  let closing = -1
  for (let i = first + 1; i < lines.length; i += 1) {
    if (isClosingFence(lines[i], opening.char, opening.length)) {
      closing = i
      break
    }
  }
  if (closing === -1) return normalized
  for (let i = closing + 1; i < lines.length; i += 1) {
    if (lines[i].trim() !== '') return normalized
  }
  return lines.slice(first + 1, closing).map((line) => stripIndent(line, opening.indent)).join('\n')
}
