/**
 * Deterministic extraction of a prompt from an assistant reply.
 *
 * This module is pure and synchronous. Candidate bodies are always slices or
 * line-level transforms of the reply; no model participates in extraction.
 * See docs/UPGRADE-INTERFACES.md section 1.
 */

const MAX_CANDIDATES = 8

const PROMPT_CUE = /(?:\bprompts?\b|提示词|提示語|プロンプト|프롬프트|промпт)/iu
const VARIANT_CUE = /\b(?:options?|versions?|alternatives?|candidates?)\b/iu

const PROMPT_LABEL_CORE = '(?:your\\s+prompt|prompt|提示词|提示語|\\u30D7\\u30ED\\u30F3\\u30D7\\u30C8|\\uD504\\uB86C\\uD504\\uD2B8|промпт)'
const VARIANT_LABEL_CORE = '(?:option|version|alternative|candidate)\\s+(?:#?\\d+(?:[.)]\\d+)*|[A-Za-z]+)'
const STRONG_EXPLANATION_HEADING = /^(?:how to use(?: (?:it|this|the prompt|this prompt))?|how it works|explanation|notes?|usage|instructions?|examples?|tips?|guidance|caveats?)$/iu

function asciiLower(value) {
  return value.replace(/[A-Z]/g, (character) => String.fromCharCode(character.charCodeAt(0) + 32))
}

/** Parse a line as an opening fence using the same rules as lib/fences.js. */
function parseOpeningFence(line) {
  const match = /^( {0,3})(`{3,}|~{3,})(.*)$/.exec(line)
  if (match === null) return null
  const [, indent, fence, info] = match
  const char = fence[0]
  if (char === '`' && info.includes('`')) return null
  return { indent: indent.length, char, length: fence.length, info }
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

/** First whitespace-separated info token is ASCII-case-insensitively `prompt`. */
function isPromptInfo(info) {
  const trimmed = String(info).trim()
  if (trimmed === '') return false
  const token = trimmed.split(/\s+/)[0]
  return asciiLower(token) === 'prompt'
}

/**
 * If the whole reply is one fenced block, return its inner content (line
 * endings normalized to LF, up to the opening fence's indentation removed from
 * each content line). Otherwise return the whole reply normalized to LF.
 * Mirrors lib/fences.js so single-fence behavior is unchanged.
 */
function unwrapSingleFence(text) {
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

/**
 * Scan top-level fenced blocks in line order. Blocks nested inside another
 * fence are content, not new blocks. Unclosed fences extend to EOF and are
 * marked closed:false so they mask their content from prose scanning but are
 * never offered as candidate bodies.
 */
function scanFences(lines) {
  const fences = []
  let i = 0
  while (i < lines.length) {
    const opening = parseOpeningFence(lines[i])
    if (opening === null) {
      i += 1
      continue
    }
    let closing = -1
    for (let j = i + 1; j < lines.length; j += 1) {
      if (isClosingFence(lines[j], opening.char, opening.length)) {
        closing = j
        break
      }
    }
    if (closing === -1) {
      fences.push({
        startLine: i,
        endLine: lines.length - 1,
        closed: false,
        prompt: isPromptInfo(opening.info),
        indent: opening.indent,
        body: '',
      })
      break
    }
    const body = lines
      .slice(i + 1, closing)
      .map((line) => stripIndent(line, opening.indent))
      .join('\n')
    fences.push({
      startLine: i,
      endLine: closing,
      closed: true,
      prompt: isPromptInfo(opening.info),
      indent: opening.indent,
      body,
    })
    i = closing + 1
  }
  return fences
}

function hasLeadingIndentWithin(line, maximum) {
  const leading = /^[ \t]*/.exec(line)[0]
  return !leading.includes('\t') && leading.length <= maximum
}

function stripAtxClosingMarkers(text) {
  return text.replace(/[ \t]+#+[ \t]*$/, '').trim()
}

/**
 * Parse a standalone decorated label line such as `Prompt:`, `**Prompt:**`,
 * `## Your prompt`, `Option A:`, or `### Version 2:`. Returns the effective
 * heading level (ATX level, or 6 for a non-heading standalone label).
 */
function parseStandaloneLabel(line, coreSource) {
  if (!hasLeadingIndentWithin(line, 3)) return null
  let text = line.trim()
  let level = null
  const heading = /^ {0,3}(#{1,6})(?:[ \t]+(.*)|[ \t]*)$/.exec(line)
  if (heading !== null) {
    level = heading[1].length
    text = stripAtxClosingMarkers(heading[2] ?? '')
    if (text === '') return null
  }
  const label = new RegExp(
    `^([*_\`]{0,3})\\s*(?:${coreSource})\\s*(?:([*_\`]{0,3})\\s*)?(?:([:：\\-–—])\\s*)?([*_\`]{0,3})\\s*$`,
    'iu',
  )
  if (!label.test(text)) return null
  return { level: level ?? 6, isAtx: level !== null }
}

function parsePromptLabel(line) {
  return parseStandaloneLabel(line, PROMPT_LABEL_CORE)
}

function parseVariantLabel(line) {
  return parseStandaloneLabel(line, VARIANT_LABEL_CORE)
}

/**
 * True for a standalone bold-only explanation heading such as `**How to use it**`
 * or `__Notes__`. Inline bold and fenced bold are excluded by the pattern and by
 * the caller's inFence check.
 */
function isStrongSiblingHeading(line) {
  if (!hasLeadingIndentWithin(line, 3)) return false
  const match = /^(?:\*\*([^*\n]+)\*\*|__([^_\n]+)__)[ \t]*(?:[:：])?[ \t]*$/.exec(line.trim())
  if (match === null) return false
  const text = (match[1] ?? match[2]).replace(/[ \t]*[:：][ \t]*$/, '').trim()
  return text !== '' && STRONG_EXPLANATION_HEADING.test(text)
}

function atxHeadingLevel(line) {
  if (!hasLeadingIndentWithin(line, 3)) return null
  const match = /^ {0,3}(#{1,6})(?:[ \t]+.*|[ \t]*)$/.exec(line)
  return match === null ? null : match[1].length
}

/** Build a lookup of lines covered by fenced blocks, including unclosed ones. */
function fenceMask(lines, fences) {
  const mask = new Array(lines.length).fill(false)
  for (const fence of fences) {
    for (let i = fence.startLine; i <= fence.endLine; i += 1) mask[i] = true
  }
  return mask
}

function uniqueByBody(items) {
  const seen = new Set()
  const unique = []
  for (const item of items) {
    if (item.body.trim() === '' || seen.has(item.body)) continue
    seen.add(item.body)
    unique.push(item)
  }
  return unique
}

function selectResult(normalized, items, reason) {
  const candidates = items.slice(0, MAX_CANDIDATES).map((item, index) => ({
    id: `c${index + 1}`,
    body: item.body,
    kind: item.kind,
  }))
  return {
    normalized,
    decision: 'select',
    body: null,
    savedAs: null,
    candidates,
    reason,
  }
}

/**
 * Resolve a labelled section that starts with a fenced block after optional
 * blank lines. Returns null when the section does not open with a fence,
 * `{ skip: true }` for a fence-like line that is unclosed or not a valid
 * opening under the existing fence rules (so explanation is not absorbed), or
 * the closed fence's inner body.
 */
function leadingSectionFence(lines, startLine, endLine, fences) {
  let first = -1
  for (let i = startLine; i < endLine; i += 1) {
    if (lines[i].trim() !== '') {
      first = i
      break
    }
  }
  if (first === -1) return null
  if (parseOpeningFence(lines[first]) === null) {
    return /^[ \t]*(?:`{3,}|~{3,})/.test(lines[first]) ? { skip: true } : null
  }
  const fence = fences.find((candidate) => candidate.startLine === first)
  if (fence === undefined) return null
  if (!fence.closed) return { skip: true }
  return { body: fence.body }
}

/** Collect standalone prompt-labelled sections. */
function collectPromptSections(lines, inFence, fences) {
  const headings = new Map()
  const labels = []
  for (let i = 0; i < lines.length; i += 1) {
    if (inFence[i]) continue
    const level = atxHeadingLevel(lines[i])
    if (level !== null) headings.set(i, level)
    const parsed = parsePromptLabel(lines[i])
    if (parsed !== null) labels.push({ line: i, level: parsed.level, isAtx: parsed.isAtx })
  }
  const labelAt = new Map(labels.map((label) => [label.line, label]))
  const sections = []
  let blockedBySectionFence = false
  for (const label of labels) {
    let end = lines.length
    let sawBody = false
    for (let i = label.line + 1; i < lines.length; i += 1) {
      if (inFence[i]) continue
      const headingLevel = headings.get(i)
      const nextLabel = labelAt.get(i)
      if (headingLevel !== undefined && headingLevel <= label.level) {
        end = i
        break
      }
      if (nextLabel !== undefined && nextLabel.level <= label.level) {
        end = i
        break
      }
      if (!label.isAtx && sawBody && isStrongSiblingHeading(lines[i])) {
        end = i
        break
      }
      if (lines[i].trim() !== '') sawBody = true
    }
    const leadingFence = leadingSectionFence(lines, label.line + 1, end, fences)
    if (leadingFence?.skip === true) {
      blockedBySectionFence = true
      continue
    }
    let body
    if (leadingFence !== null) {
      body = leadingFence.body
      if (body.trim() === '') blockedBySectionFence = true
    } else {
      const rawBody = lines.slice(label.line + 1, end).join('\n')
      const unwrapped = unwrapSingleFence(rawBody)
      body = unwrapped !== rawBody ? unwrapped : rawBody.trim()
    }
    if (body.trim() !== '') sections.push({ line: label.line, kind: 'prompt-section', body })
  }
  return { sections: uniqueByBody(sections), blockedBySectionFence }
}

function fenceStartsMap(fences) {
  const starts = new Map()
  for (const fence of fences) starts.set(fence.startLine, fence)
  return starts
}

function leadingSpaces(line) {
  const match = /^ +/.exec(line)
  return match === null ? 0 : match[0].length
}

function stripSpaces(line, count) {
  let removed = 0
  while (removed < count && line[removed] === ' ') removed += 1
  return line.slice(removed)
}

function listMarkerAt(line) {
  if (/^ {0,3}(?:[-*_])(?:[ \t]*[-*_]){2,}[ \t]*$/.test(line)) return null
  const match = /^( {0,3})([*+-]|\d{1,9}[.)])([ \t]+)(.*)$/.exec(line)
  if (match === null) return null
  const [, indent, marker, spacing, firstContent] = match
  return {
    baseIndent: indent.length,
    marker,
    contentIndent: indent.length + marker.length + spacing.length,
    firstContent,
  }
}

/**
 * Collect top-level list items following a cue line. An item includes indented
 * continuation lines (including indented fenced blocks), and is later dropped
 * when it contains a fence already collected as a candidate, as required by
 * the interface contract.
 */
function collectListItems(lines, inFence, fences, cueLines) {
  const fenceAt = fenceStartsMap(fences)
  const items = []
  let i = 0
  while (i < lines.length) {
    if (inFence[i]) {
      i += 1
      continue
    }
    const marker = listMarkerAt(lines[i])
    if (marker === null) {
      i += 1
      continue
    }
    const start = i
    const bodyLines = [marker.firstContent]
    i += 1
    while (i < lines.length) {
      const fence = fenceAt.get(i)
      if (fence !== undefined) {
        if (fence.indent > marker.baseIndent) {
          for (let k = fence.startLine; k <= fence.endLine; k += 1) {
            bodyLines.push(stripSpaces(lines[k], marker.contentIndent))
          }
          i = fence.endLine + 1
          continue
        }
        break
      }
      if (inFence[i]) {
        i += 1
        continue
      }
      const line = lines[i]
      if (line.trim() === '') {
        bodyLines.push('')
        i += 1
        continue
      }
      const nextMarker = listMarkerAt(line)
      if (nextMarker !== null && nextMarker.baseIndent <= marker.baseIndent) break
      const indent = leadingSpaces(line)
      if (nextMarker !== null && nextMarker.baseIndent > marker.baseIndent) {
        bodyLines.push(stripSpaces(line, marker.contentIndent))
        i += 1
        continue
      }
      if (indent >= Math.max(2, marker.baseIndent + 2)) {
        bodyLines.push(stripSpaces(line, marker.contentIndent))
        i += 1
        continue
      }
      break
    }
    while (bodyLines.length > 0 && bodyLines[bodyLines.length - 1].trim() === '') bodyLines.pop()
    const body = bodyLines.join('\n').trim()
    const followsCue = cueLines.some((cueLine) => cueLine < start)
    if (followsCue && body !== '') {
      items.push({ line: start, endLine: i - 1, kind: 'candidate-block', body })
    }
  }
  return items
}

function collectBlockquotes(lines, inFence) {
  const blocks = []
  let i = 0
  while (i < lines.length) {
    if (inFence[i] || !/^ {0,3}>/.test(lines[i])) {
      i += 1
      continue
    }
    const start = i
    const bodyLines = []
    while (i < lines.length && !inFence[i] && /^ {0,3}>/.test(lines[i])) {
      bodyLines.push(lines[i].replace(/^ {0,3}>[ \t]?/, ''))
      i += 1
    }
    const body = bodyLines.join('\n').trim()
    if (body !== '') blocks.push({ line: start, kind: 'candidate-block', body })
  }
  return blocks
}

function collectVariantSections(lines, inFence) {
  const headings = new Map()
  const promptLabels = []
  const variantLabels = []
  for (let i = 0; i < lines.length; i += 1) {
    if (inFence[i]) continue
    const level = atxHeadingLevel(lines[i])
    if (level !== null) headings.set(i, level)
    const promptLabel = parsePromptLabel(lines[i])
    if (promptLabel !== null) promptLabels.push({ line: i, level: promptLabel.level })
    const variantLabel = parseVariantLabel(lines[i])
    if (variantLabel !== null) variantLabels.push({ line: i, level: variantLabel.level })
  }
  const boundaries = new Map()
  for (const label of [...promptLabels, ...variantLabels]) {
    boundaries.set(label.line, Math.min(boundaries.get(label.line) ?? 99, label.level))
  }
  const sections = []
  for (const label of variantLabels) {
    let end = lines.length
    for (let i = label.line + 1; i < lines.length; i += 1) {
      if (inFence[i]) continue
      if (boundaries.has(i)) {
        end = i
        break
      }
      const headingLevel = headings.get(i)
      if (headingLevel !== undefined && headingLevel <= label.level) {
        end = i
        break
      }
    }
    const body = lines.slice(label.line + 1, end).join('\n').trim()
    if (body !== '') sections.push({ line: label.line, kind: 'candidate-section', body })
  }
  return sections
}

function paragraphAfterCue(lines, inFence, primaryCueLines, allCueLines) {
  const cueSet = new Set(allCueLines)
  const firstCue = primaryCueLines[0]
  const paragraphs = []
  let current = []
  const flush = () => {
    if (current.length === 0) return
    const text = current.join('\n').trim()
    if (text !== '') paragraphs.push(text)
    current = []
  }
  for (let i = firstCue + 1; i < lines.length; i += 1) {
    if (inFence[i] || cueSet.has(i)) {
      flush()
      continue
    }
    if (lines[i].trim() === '') {
      flush()
      continue
    }
    current.push(lines[i])
  }
  flush()
  return paragraphs.join('\n\n').trim()
}

function collectAmbiguousCandidates(lines, inFence, fences) {
  const primaryCueLines = []
  const variantCueLines = []
  for (let i = 0; i < lines.length; i += 1) {
    if (inFence[i]) continue
    if (PROMPT_CUE.test(lines[i])) primaryCueLines.push(i)
    else if (VARIANT_CUE.test(lines[i])) variantCueLines.push(i)
  }
  if (primaryCueLines.length === 0) return []
  const allCueLines = [...new Set([...primaryCueLines, ...variantCueLines])].sort((a, b) => a - b)

  let sequence = 0
  const internal = []
  const add = (line, kind, body, extra = {}) => {
    if (body.trim() === '') return
    sequence += 1
    internal.push({ line, sequence, kind, body, ...extra })
  }

  const collectedFences = []
  for (const fence of fences) {
    if (!fence.closed || fence.prompt || fence.body.trim() === '') continue
    collectedFences.push(fence)
    add(fence.startLine, 'candidate-fence', fence.body, { endLine: fence.endLine })
  }
  for (const block of collectBlockquotes(lines, inFence)) add(block.line, block.kind, block.body)

  const listItems = collectListItems(lines, inFence, fences, allCueLines)
  for (const item of listItems) {
    const containsCollectedFence = collectedFences.some(
      (fence) => fence.startLine >= item.line && fence.endLine <= item.endLine,
    )
    if (!containsCollectedFence) add(item.line, item.kind, item.body)
  }

  for (const section of collectVariantSections(lines, inFence)) add(section.line, section.kind, section.body)

  internal.sort((a, b) => a.line - b.line || a.sequence - b.sequence)
  let candidates = uniqueByBody(internal)
  if (candidates.length === 0) {
    const paragraph = paragraphAfterCue(lines, inFence, primaryCueLines, allCueLines)
    if (paragraph !== '') candidates = [{ line: primaryCueLines[0], kind: 'candidate-block', body: paragraph }]
  }
  return candidates.slice(0, MAX_CANDIDATES).map((candidate) => ({
    line: candidate.line,
    kind: candidate.kind,
    body: candidate.body,
  }))
}

/**
 * @typedef {{
 *   id: string,
 *   body: string,
 *   kind: 'prompt-fence' | 'prompt-section' | 'candidate-fence' | 'candidate-section' | 'candidate-block',
 *   label?: string
 * }} ExtractionCandidate
 *
 * @typedef {{
 *   normalized: string,
 *   decision: 'extracted' | 'select' | 'whole',
 *   body: string | null,
 *   savedAs: 'prompt' | 'full-reply' | null,
 *   candidates: ExtractionCandidate[],
 *   reason: string
 * }} ExtractionResult
 */

/**
 * Extract one prompt, signal a selection, or retain the whole reply.
 * @param {string} replyText
 * @returns {ExtractionResult}
 */
export function extractReply(replyText) {
  const normalized = String(replyText).replace(/\r\n?/g, '\n')
  const single = unwrapSingleFence(normalized)
  if (single !== normalized) {
    return {
      normalized,
      decision: 'extracted',
      body: single,
      savedAs: 'prompt',
      candidates: [],
      reason: 'single-fence',
    }
  }

  const lines = normalized.split('\n')
  const fences = scanFences(lines)
  const inFence = fenceMask(lines, fences)

  const promptFences = uniqueByBody(
    fences
      .filter((fence) => fence.closed && fence.prompt)
      .map((fence) => ({ line: fence.startLine, kind: 'prompt-fence', body: fence.body })),
  )
  if (promptFences.length === 1) {
    return {
      normalized,
      decision: 'extracted',
      body: promptFences[0].body,
      savedAs: 'prompt',
      candidates: [],
      reason: 'prompt-fence',
    }
  }
  if (promptFences.length > 1) return selectResult(normalized, promptFences, 'prompt-fence')

  const { sections, blockedBySectionFence } = collectPromptSections(lines, inFence, fences)
  if (sections.length === 1) {
    return {
      normalized,
      decision: 'extracted',
      body: sections[0].body,
      savedAs: 'prompt',
      candidates: [],
      reason: 'prompt-section',
    }
  }
  if (sections.length > 1) return selectResult(normalized, sections, 'prompt-section')
  if (blockedBySectionFence) {
    return {
      normalized,
      decision: 'whole',
      body: normalized,
      savedAs: 'full-reply',
      candidates: [],
      reason: 'whole',
    }
  }

  const candidates = collectAmbiguousCandidates(lines, inFence, fences)
  if (candidates.length > 0) return selectResult(normalized, candidates, 'prompt-candidates')

  return {
    normalized,
    decision: 'whole',
    body: normalized,
    savedAs: 'full-reply',
    candidates: [],
    reason: 'whole',
  }
}
