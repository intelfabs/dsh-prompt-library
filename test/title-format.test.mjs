import assert from 'node:assert/strict'
import test from 'node:test'
import { detectLanguage } from '../lib/language.js'
import { loadHostModules, requireExport } from './helpers/surface.mjs'

const modules = await loadHostModules()
const fallbackTitle = requireExport(modules, 'fallbackTitle')
const sanitizeGeneratedTitle = requireExport(modules, 'sanitizeGeneratedTitle')
const buildTitleSystemPrompt = requireExport(modules, 'buildTitleSystemPrompt')
const buildTitleUserText = requireExport(modules, 'buildTitleUserText')
const TITLE_MARKER = requireExport(modules, 'TITLE_MARKER')

const cp = text => Array.from(text).length

test('fallbackTitle derives a deterministic plain title from the first content line', () => {
  assert.equal(
    fallbackTitle('Draft a calm harbor status update.'),
    'Draft a calm harbor status update.',
  )
  const longDefault = fallbackTitle('Draft a calm harbor status update for the morning ferry crew.')
  assert.equal(longDefault, 'Draft a calm harbor status update for the morning ferry cre…')
  assert.equal(cp(longDefault), 60)
  assert.equal(fallbackTitle('First line\r\nSecond line'), 'First line')
  assert.equal(fallbackTitle('\n\n   \n  Real title here  \nrest'), 'Real title here')
  assert.equal(fallbackTitle('short', 60), fallbackTitle('short', 60))
})

test('fallbackTitle skips blank and fence-only lines', () => {
  assert.equal(fallbackTitle('```prompt\nWrite a poem about tides\n```'), 'Write a poem about tides')
  assert.equal(fallbackTitle('~~~\nTilde fenced first line\n~~~'), 'Tilde fenced first line')
  assert.equal(fallbackTitle('```\n   \n```prompt\nAfter blank\n```'), 'After blank')
})

test('fallbackTitle strips Markdown block markers, code ticks, paired emphasis and surrounding quotes', () => {
  assert.equal(fallbackTitle('## Harbor status update'), 'Harbor status update')
  assert.equal(fallbackTitle('### **Bold** and _italic_ with `code`'), 'Bold and italic with code')
  assert.equal(fallbackTitle('> Quoted line'), 'Quoted line')
  assert.equal(fallbackTitle('- "Quoted item"'), 'Quoted item')
  assert.equal(fallbackTitle('1. First numbered item'), 'First numbered item')
  assert.equal(fallbackTitle('2) Second numbered item'), 'Second numbered item')
  assert.equal(fallbackTitle('"A quoted title"'), 'A quoted title')
  assert.equal(fallbackTitle('`inline code`'), 'inline code')
  assert.equal(fallbackTitle('##   Collapse    inner   spaces  '), 'Collapse inner spaces')
})

test('fallbackTitle removes control characters and falls back to the literal when nothing remains', () => {
  assert.equal(fallbackTitle('Draft\u0007 now'), 'Draft now')
  assert.equal(fallbackTitle('\u0000\u0007\n\t\n'), 'Untitled prompt')
  assert.equal(fallbackTitle(''), 'Untitled prompt')
  assert.equal(fallbackTitle('   \n\t '), 'Untitled prompt')
})

test('fallbackTitle truncates by code points, reserving one for the ellipsis', () => {
  const long = fallbackTitle('a'.repeat(100))
  assert.equal(cp(long), 60)
  assert.equal(long, `${'a'.repeat(59)}…`)

  const emoji = fallbackTitle('😀'.repeat(80))
  assert.equal(cp(emoji), 60)
  assert.equal(emoji, `${'😀'.repeat(59)}…`)
  assert.ok(!/[\uD800-\uDFFF]/.test(emoji.replace(/😀/gu, '')), 'no lone surrogate in the truncated title')

  assert.equal(fallbackTitle('short', 3), 'sh…')
  assert.equal(fallbackTitle('abc', 3), 'abc')
  assert.equal(cp(fallbackTitle('abcd', 3)), 3)
})

test('sanitizeGeneratedTitle keeps one clean plain-text line from untrusted model output', () => {
  assert.equal(sanitizeGeneratedTitle('Harbor Lights'), 'Harbor Lights')
  assert.equal(sanitizeGeneratedTitle('**"Harbor Lights Prompt"**'), 'Harbor Lights Prompt')
  assert.equal(sanitizeGeneratedTitle('\n\n  Harbor Lights \nSecond line ignored'), 'Harbor Lights')
  assert.equal(sanitizeGeneratedTitle('# Harbor Lights'), 'Harbor Lights')
  assert.equal(sanitizeGeneratedTitle('- Harbor Lights'), 'Harbor Lights')
  assert.equal(sanitizeGeneratedTitle('1. Harbor Lights'), 'Harbor Lights')
  assert.equal(sanitizeGeneratedTitle('Title: Harbor Lights'), 'Harbor Lights')
  assert.equal(sanitizeGeneratedTitle('标题：海港灯火'), '海港灯火')
  assert.equal(sanitizeGeneratedTitle('「海港灯火」'), '海港灯火')
  assert.equal(sanitizeGeneratedTitle('“Harbor Lights”'), 'Harbor Lights')
  assert.equal(sanitizeGeneratedTitle('## Title: **Harbor Lights**'), 'Harbor Lights')
  assert.equal(sanitizeGeneratedTitle('  Harbor    Lights  '), 'Harbor Lights')
})

test('sanitizeGeneratedTitle strips escape sequences, controls and directional marks', () => {
  assert.equal(sanitizeGeneratedTitle('Har\u0007bor\u202E Lights\u001b[31m'), 'Harbor Lights')
  assert.equal(sanitizeGeneratedTitle('\u001b]0;title\u0007Harbor Lights'), 'Harbor Lights')
  assert.equal(sanitizeGeneratedTitle('Harbor\u200B Lights\uFEFF'), 'Harbor Lights')
  assert.equal(sanitizeGeneratedTitle('A\u0000B\u0007C'), 'ABC')
})

test('sanitizeGeneratedTitle returns empty for unusable output and truncates by code points', () => {
  for (const unusable of ['', '   ', '\n\n\t', '```', 42, null, undefined, {}]) {
    assert.equal(sanitizeGeneratedTitle(unusable), '', JSON.stringify(unusable))
  }
  const truncated = sanitizeGeneratedTitle('a'.repeat(100))
  assert.equal(cp(truncated), 60)
  assert.equal(truncated, `${'a'.repeat(59)}…`)
  assert.equal(sanitizeGeneratedTitle('😀'.repeat(80), 10), `${'😀'.repeat(9)}…`)
  assert.equal(cp(sanitizeGeneratedTitle('😀'.repeat(80), 10)), 10)
  assert.equal(sanitizeGeneratedTitle('abcdefghij', 5), 'abcd…')
})

test('the title system prompt states the plain-title contract and the configured limit', () => {
  const prompt = buildTitleSystemPrompt(60)
  assert.match(prompt, /one short title/i)
  assert.match(prompt, /own language/i)
  assert.match(prompt, /plain text/i)
  assert.match(prompt, /no quotes/i)
  assert.match(prompt, /no Markdown/i)
  assert.match(prompt, /no explanation/i)
  assert.match(prompt, /at most 60 characters/i)
  assert.match(buildTitleSystemPrompt(42), /at most 42 characters/i)
})

test('the title system prompt names an explicit language target instead of the generic fallback', () => {
  const zh = buildTitleSystemPrompt(60, { code: 'zh', name: 'Chinese', confidence: 'high' })
  assert.match(zh, /Write the title in Chinese \(zh\)\./)
  assert.doesNotMatch(zh, /prompt's own language/i)
  assert.match(zh, /Do not use any other language for the title\./)
  assert.match(zh, /one short title/i)
  assert.match(zh, /plain text/i)
  assert.match(zh, /at most 60 characters/i)

  const ja = buildTitleSystemPrompt(42, 'ja')
  assert.match(ja, /Write the title in Japanese \(ja\)\./)
  assert.match(ja, /at most 42 characters/i)

  const regional = buildTitleSystemPrompt(60, 'zh-CN')
  assert.match(regional, /Write the title in Chinese \(zh\)\./)

  const fromDetection = buildTitleSystemPrompt(60, detectLanguage('Write a short guide for the team about the harbor changes.'))
  assert.match(fromDetection, /Write the title in English \(en\)\./)

  // Without a target the generic fallback instruction is preserved.
  const generic = buildTitleSystemPrompt(60)
  assert.match(generic, /Write the title in the prompt's own language\./)
  assert.doesNotMatch(generic, /Write the title in \w+ \(/)

  // Unknown or malformed targets fall back to the generic instruction.
  const unknown = buildTitleSystemPrompt(60, { code: 'xx', name: 'Klingon' })
  assert.match(unknown, /own language/i)
  assert.doesNotMatch(unknown, /Klingon/)
  assert.match(buildTitleSystemPrompt(60, null), /own language/i)
})

test('the title user text starts with the literal marker and truncates the body by code points', () => {
  assert.equal(TITLE_MARKER, 'SAVED_PROMPT_FOR_TITLE')
  const user = buildTitleUserText('Draft a harbor update', 6000)
  assert.ok(user.startsWith('SAVED_PROMPT_FOR_TITLE'), 'must start with the literal marker')
  assert.ok(user.includes('Draft a harbor update'))
  assert.equal(user.split('Draft a harbor update').length, 2, 'body appears exactly once')

  const short = buildTitleUserText('abcdefghij', 5)
  assert.ok(short.startsWith('SAVED_PROMPT_FOR_TITLE'))
  assert.ok(short.endsWith('abcde'))
  assert.ok(!short.includes('abcdefghij'))

  const emoji = buildTitleUserText('😀'.repeat(10), 5)
  assert.ok(emoji.endsWith('😀'.repeat(5)))
  assert.equal(cp(emoji.slice(emoji.lastIndexOf('\n') + 1)), 5)
})
