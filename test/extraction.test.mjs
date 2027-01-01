import assert from 'node:assert/strict'
import test from 'node:test'
import './helpers/dsh-resolve.mjs'
import { extractReply } from '../lib/extraction.js'

function assertExtracted(result, body, reason) {
  assert.equal(result.decision, 'extracted')
  assert.equal(result.body, body)
  assert.equal(result.savedAs, 'prompt')
  assert.deepEqual(result.candidates, [])
  assert.equal(result.reason, reason)
}

function assertSelect(result, candidates, reason) {
  assert.equal(result.decision, 'select')
  assert.equal(result.body, null)
  assert.equal(result.savedAs, null)
  assert.deepEqual(result.candidates, candidates)
  assert.equal(result.reason, reason)
}

test('plain replies fall back to the whole normalized reply', () => {
  const reply = '  Just a reply.\r\nSecond line\rthird line\n'
  const normalized = '  Just a reply.\nSecond line\nthird line\n'
  const result = extractReply(reply)
  assert.equal(result.normalized, normalized)
  assert.equal(result.decision, 'whole')
  assert.equal(result.body, normalized)
  assert.equal(result.savedAs, 'full-reply')
  assert.deepEqual(result.candidates, [])
  assert.equal(result.reason, 'whole')
})

test('a single whole-reply fence preserves the existing unwrap for any info string, including blank bodies', () => {
  assertExtracted(
    extractReply('```markdown\r\nHello\r\nWorld\r\n```'),
    'Hello\nWorld',
    'single-fence',
  )
  assertExtracted(
    extractReply('  ```\n  Hello\n    deeper\n  ```'),
    'Hello\n  deeper',
    'single-fence',
  )
  assertExtracted(extractReply('```prompt\n\n```'), '', 'single-fence')
  assertExtracted(extractReply('~~~ prompt title=x\nTilde body\n~~~'), 'Tilde body', 'single-fence')
  assertExtracted(extractReply('```\n\tTab preserved\n```'), '\tTab preserved', 'single-fence')
})

test('an explicit PROMPT fence amid prose is extracted, with indentation stripped', () => {
  const reply = [
    'Here is the finished prompt:',
    '  ```PROMPT title=harbor',
    '  Write a calm harbor update.',
    '    Keep this indent.',
    '  ```',
    'Thanks!',
  ].join('\n')
  const result = extractReply(reply)
  assertExtracted(result, 'Write a calm harbor update.\n  Keep this indent.', 'prompt-fence')
  assert.equal(result.normalized, reply)
})

test('a tilde fence with prompt as the first info token is extracted; other info tokens are not', () => {
  assertExtracted(
    extractReply('Before\n~~~ prompt lang=en\nBody\n~~~\nAfter'),
    'Body',
    'prompt-fence',
  )
  assert.equal(extractReply('Before\n```prompting\nBody\n```\nAfter').decision, 'whole')
  assert.equal(extractReply('Before\n```\nprompt\n```\nAfter').decision, 'whole')
})

test('only a unique nonblank explicit prompt fence is extracted; blank fences do not participate', () => {
  const reply = [
    'Intro',
    '```prompt',
    '   ',
    '```',
    '```prompt',
    'Real body',
    '```',
    '```prompt',
    '',
    '```',
  ].join('\n')
  assertExtracted(extractReply(reply), 'Real body', 'prompt-fence')
})

test('multiple distinct prompt fences produce select candidates in document order', () => {
  const reply = [
    'Two choices:',
    '```prompt',
    'First body',
    '```',
    '```prompt',
    'First body',
    '```',
    '```prompt',
    'Second body',
    '```',
  ].join('\n')
  const result = extractReply(reply)
  assertSelect(result, [
    { id: 'c1', body: 'First body', kind: 'prompt-fence' },
    { id: 'c2', body: 'Second body', kind: 'prompt-fence' },
  ], 'prompt-fence')
})

test('a clearly prompt-labelled Markdown section extracts up to the next same/higher heading', () => {
  const reply = [
    'Intro',
    '## Prompt',
    '',
    'First line.',
    '',
    '### Detail',
    'Nested detail stays in the section.',
    '',
    '## Notes',
    'This is not part of the prompt.',
  ].join('\n')
  assertExtracted(
    extractReply(reply),
    'First line.\n\n### Detail\nNested detail stays in the section.',
    'prompt-section',
  )
})

test('bold, plain, decorated and localized prompt labels are recognized', () => {
  const cases = [
    ['**Prompt:**\nBold body', 'Bold body'],
    ['**Prompt**:\nBold colon outside body', 'Bold colon outside body'],
    ['Prompt:\nPlain body', 'Plain body'],
    ['Prompt - \nDash body', 'Dash body'],
    ['### Your prompt:\nYour body', 'Your body'],
    ['提示词:\n中文提示词', '中文提示词'],
    ['提示語 —\n繁體提示語', '繁體提示語'],
    ['プロンプト：\n日本語のプロンプト', '日本語のプロンプト'],
    ['프롬프트:\n한국어 프롬프트', '한국어 프롬프트'],
    ['### Промпт:\nРусский промпт', 'Русский промпт'],
  ]
  for (const [reply, body] of cases) {
    assertExtracted(extractReply(reply), body, 'prompt-section')
  }
})

test('a prompt section body that is one fenced block is unwrapped', () => {
  const reply = [
    '**Prompt:**',
    '',
    '  ```markdown',
    '  Wrapped body',
    '    indented line',
    '  ```',
    '',
  ].join('\n')
  assertExtracted(extractReply(reply), 'Wrapped body\n  indented line', 'prompt-section')
})

test('a bold Prompt label with a text fence extracts only the inner prompt and drops the How to use it explanation', () => {
  const prompt = 'You are an experienced project manager and editor. Turn the raw meeting notes below into a concise, accurate project update.'
  const reply = [
    '**Prompt**',
    '',
    '```text',
    prompt,
    '```',
    '',
    '**How to use it**',
    '',
    'Fill in the project name, period, audience, and word limit, then paste your notes inside the tags.',
  ].join('\n')
  const result = extractReply(reply)
  assertExtracted(result, prompt, 'prompt-section')
  assert.ok(!result.body.includes('```'))
  assert.ok(!result.body.includes('How to use it'))
  assert.ok(!result.body.includes('Fill in the project name'))
  assert.equal(result.normalized, reply)
})

test('a fence-scoped labelled prompt drops a plain trailing explanation and preserves inner formatting', () => {
  const reply = [
    '**Prompt**',
    '',
    '  ```markdown',
    '  First line.',
    '    Indented line.',
    '',
    '  **Bold** stays.',
    '  ```',
    '',
    'Paste your notes here.',
    'More explanation.',
  ].join('\r\n')
  assertExtracted(
    extractReply(reply),
    'First line.\n  Indented line.\n\n**Bold** stays.',
    'prompt-section',
  )

  const tilde = [
    '**Prompt:**',
    '',
    '~~~ markdown',
    'Tilde body.',
    '  Deeper indent.',
    '~~~',
    '',
    'Explanation after.',
  ].join('\n')
  assertExtracted(extractReply(tilde), 'Tilde body.\n  Deeper indent.', 'prompt-section')
})

test('an ATX prompt heading followed by a closed fence ignores trailing explanation', () => {
  const reply = [
    '## Prompt',
    '',
    '```text',
    'Do the thing.',
    '```',
    '',
    'Paste your notes here.',
  ].join('\n')
  assertExtracted(extractReply(reply), 'Do the thing.', 'prompt-section')
})

test('a fence-scoped labelled prompt keeps bold Markdown and bold pseudo-headings inside the fence', () => {
  const body = [
    '**Rules**',
    'Keep **every** word and *italics*.',
    '**How to use it**',
    'Still inside the prompt.',
  ].join('\n')
  const reply = [
    '**Prompt**',
    '',
    '```markdown',
    body,
    '```',
    '',
    '**How to use it**',
    '',
    'Fill this in outside.',
  ].join('\n')
  assertExtracted(extractReply(reply), body, 'prompt-section')
})

test('unfenced labelled prose is preserved while standalone strong-only explanation headings close a non-ATX section', () => {
  const prose = [
    'Prompt:',
    'You are a careful editor.',
    'Keep the response concise.',
  ].join('\n')
  assertExtracted(
    extractReply(prose),
    'You are a careful editor.\nKeep the response concise.',
    'prompt-section',
  )

  for (const heading of ['**How to use it**', '**Explanation**', '**Notes**', '__How to use it__']) {
    const reply = [
      '**Prompt**',
      'Write a careful summary.',
      'Keep it short.',
      heading,
      'Paste your notes here.',
    ].join('\n')
    assertExtracted(
      extractReply(reply),
      'Write a careful summary.\nKeep it short.',
      'prompt-section',
    )
  }
})

test('inline bold and ordinary bold formatting do not become section boundaries', () => {
  const inline = [
    '**Prompt**',
    'Keep **this** inline and **that** too.',
    'Continue the same body.',
  ].join('\n')
  assertExtracted(
    extractReply(inline),
    'Keep **this** inline and **that** too.\nContinue the same body.',
    'prompt-section',
  )

  const ordinary = [
    '**Prompt**',
    'Write the body.',
    '**Rules**',
    'Keep this rule.',
  ].join('\n')
  assertExtracted(
    extractReply(ordinary),
    'Write the body.\n**Rules**\nKeep this rule.',
    'prompt-section',
  )
})

test('a level-six ATX prompt heading is not treated as a non-ATX strong sibling label', () => {
  const reply = [
    '###### Prompt',
    'First line.',
    '',
    '**Notes**',
    'Still body under ATX heading rules.',
  ].join('\n')
  assertExtracted(
    extractReply(reply),
    'First line.\n\n**Notes**\nStill body under ATX heading rules.',
    'prompt-section',
  )
})

test('multiple fence-scoped prompt sections still produce select candidates in document order', () => {
  const reply = [
    '**Prompt**',
    '',
    '```text',
    'First body',
    '```',
    '',
    '**How to use it**',
    '',
    'First explanation.',
    '',
    '**Prompt**',
    '',
    '```text',
    'Second body',
    '```',
    '',
    'Paste your notes here.',
  ].join('\n')
  assertSelect(extractReply(reply), [
    { id: 'c1', body: 'First body', kind: 'prompt-section' },
    { id: 'c2', body: 'Second body', kind: 'prompt-section' },
  ], 'prompt-section')
})

test('unclosed, malformed and blank leading fences in labelled sections fall back without absorbing explanation', () => {
  for (const reply of [
    '**Prompt**\n\n```text\nDo the thing.\n\n**How to use it**\nPaste your notes here.',
    '**Prompt**\n\n```text\nDo the thing.\n``` extra\n\n**How to use it**\nPaste your notes here.',
    '**Prompt**\n\n```text\n\n```\n\n**How to use it**\nPaste your notes here.',
    '**Prompt**\n\n    ```text\n    Do the thing.\n    ```\n\nPaste your notes here.',
    '**Prompt**\n\n```text `bad`\nDo the thing.\n```\n\nPaste your notes here.',
  ]) {
    const result = extractReply(reply)
    assert.equal(result.decision, 'whole')
    assert.equal(result.savedAs, 'full-reply')
    assert.equal(result.body, reply)
    assert.deepEqual(result.candidates, [])
    assert.equal(result.reason, 'whole')
  }

  const indented = [
    '**Prompt**',
    '',
    '  ```text',
    '  Do the thing.',
    '    Keep deeper indent.',
    '  ```',
    '',
    'Paste your notes here.',
  ].join('\n')
  assertExtracted(extractReply(indented), 'Do the thing.\n  Keep deeper indent.', 'prompt-section')
})

test('multiple distinct prompt sections produce select candidates; duplicate bodies collapse', () => {
  const multiple = [
    'Prompt:',
    'Alpha',
    '',
    '## Notes',
    '',
    'Prompt:',
    'Beta',
  ].join('\n')
  assertSelect(extractReply(multiple), [
    { id: 'c1', body: 'Alpha', kind: 'prompt-section' },
    { id: 'c2', body: 'Beta', kind: 'prompt-section' },
  ], 'prompt-section')

  const duplicate = 'Prompt:\nSame\n\nPrompt:\nSame'
  assertExtracted(extractReply(duplicate), 'Same', 'prompt-section')
})

test('an explicit prompt fence wins over labelled sections and ambiguous candidates', () => {
  const reply = [
    'Prompt:',
    'Section body',
    '',
    'Here is a prompt option:',
    '```prompt',
    'Fenced body',
    '```',
    '> Quote body',
  ].join('\n')
  assertExtracted(extractReply(reply), 'Fenced body', 'prompt-fence')
})

test('a labelled section wins over ambiguous candidates', () => {
  const reply = [
    'Here is a prompt option:',
    '```js',
    'code candidate',
    '```',
    '',
    'Prompt:',
    'Labelled body',
  ].join('\n')
  assertExtracted(extractReply(reply), 'Labelled body', 'prompt-section')
})

test('ambiguous prompt-cued collections are returned in document order with their kinds', () => {
  const reply = [
    'Here are a few prompt options.',
    '',
    '```js',
    'const candidate = 1',
    '```',
    '',
    '> Quoted candidate',
    '',
    '1. First list candidate',
    '2. Second list candidate',
    '',
    'Option A:',
    'Section candidate',
  ].join('\n')
  const result = extractReply(reply)
  assertSelect(result, [
    { id: 'c1', body: 'const candidate = 1', kind: 'candidate-fence' },
    { id: 'c2', body: 'Quoted candidate', kind: 'candidate-block' },
    { id: 'c3', body: 'First list candidate', kind: 'candidate-block' },
    { id: 'c4', body: 'Second list candidate', kind: 'candidate-block' },
    { id: 'c5', body: 'Section candidate', kind: 'candidate-section' },
  ], 'prompt-candidates')
})

test('a list item containing a collected fence is excluded from list candidates', () => {
  const reply = [
    'Here are the prompt options:',
    '1. Use this:',
    '   ```txt',
    '   fenced candidate',
    '   ```',
    '2. Plain candidate',
    '',
    'A trailing prompt cue with no candidate.',
  ].join('\n')
  const result = extractReply(reply)
  assertSelect(result, [
    { id: 'c1', body: 'fenced candidate', kind: 'candidate-fence' },
    { id: 'c2', body: 'Plain candidate', kind: 'candidate-block' },
  ], 'prompt-candidates')
})

test('blockquote blocks are grouped and have their quote markers stripped', () => {
  const reply = [
    'Pick a prompt:',
    '> line one',
    '>   indented line',
    '>',
    '> line two',
  ].join('\n')
  const result = extractReply(reply)
  assertSelect(result, [
    { id: 'c1', body: 'line one\n  indented line\n\nline two', kind: 'candidate-block' },
  ], 'prompt-candidates')
})

test('variant-labelled sections split on the next variant label and exclude their labels', () => {
  const reply = [
    'Here is a prompt choice.',
    'Option A:',
    'First option body',
    '',
    'Option B -',
    'Second option body',
  ].join('\n')
  const result = extractReply(reply)
  assertSelect(result, [
    { id: 'c1', body: 'First option body', kind: 'candidate-section' },
    { id: 'c2', body: 'Second option body', kind: 'candidate-section' },
  ], 'prompt-candidates')
})

test('variant words alone are not a prompt cue and fall back to the whole reply', () => {
  const reply = [
    'Option A:',
    'First option body',
    '',
    'Option B:',
    'Second option body',
  ].join('\n')
  const result = extractReply(reply)
  assert.equal(result.decision, 'whole')
  assert.equal(result.body, reply)
  assert.equal(result.savedAs, 'full-reply')
  assert.equal(result.reason, 'whole')
})

test('when no candidate-like blocks exist, all non-cue paragraphs after the primary cue become one candidate', () => {
  const reply = [
    'Preamble before the cue stays out.',
    '',
    'Here is the prompt you asked for:',
    'Write a vivid poem.',
    '',
    'Keep it short.',
    '',
    'Thanks for asking.',
  ].join('\n')
  const result = extractReply(reply)
  assertSelect(result, [
    {
      id: 'c1',
      body: 'Write a vivid poem.\n\nKeep it short.\n\nThanks for asking.',
      kind: 'candidate-block',
    },
  ], 'prompt-candidates')
})

test('a cue with no nonblank candidates after it falls back to whole', () => {
  const bareCue = 'Here is a prompt:'
  assert.equal(extractReply(bareCue).decision, 'whole')
  assert.equal(extractReply(bareCue).body, bareCue)

  const blankPromptFence = [
    'Here is a prompt:',
    '```prompt',
    '   ',
    '```',
  ].join('\n')
  const result = extractReply(blankPromptFence)
  assert.equal(result.decision, 'whole')
  assert.equal(result.body, blankPromptFence)
})

test('non-prompt fences do not count as cues by themselves', () => {
  const reply = [
    'Some intro.',
    '```js',
    'const x = 1',
    '```',
    '> A quote.',
  ].join('\n')
  const result = extractReply(reply)
  assert.equal(result.decision, 'whole')
  assert.equal(result.body, reply)
})

test('prompt fences nested inside another fence are not top-level prompt fences', () => {
  const reply = [
    'Prompt example:',
    '````markdown',
    '```prompt',
    'Nested text',
    '```',
    '````',
  ].join('\n')
  const result = extractReply(reply)
  assertSelect(result, [
    {
      id: 'c1',
      body: '```prompt\nNested text\n```',
      kind: 'candidate-fence',
    },
  ], 'prompt-candidates')
})

test('ambiguous candidates are deduplicated by exact body, keeping the first source and order', () => {
  const reply = [
    'Prompt options:',
    '```txt',
    'Same',
    '```',
    '> Same',
    '1. Same',
  ].join('\n')
  const result = extractReply(reply)
  assertSelect(result, [
    { id: 'c1', body: 'Same', kind: 'candidate-fence' },
  ], 'prompt-candidates')
})

test('candidate lists are capped at eight with deterministic cN ids', () => {
  const promptFences = Array.from({ length: 10 }, (_, index) => [
    '```prompt',
    `Body ${index + 1}`,
    '```',
  ].join('\n')).join('\n')
  const fenced = extractReply(promptFences)
  assert.equal(fenced.decision, 'select')
  assert.equal(fenced.candidates.length, 8)
  assert.deepEqual(fenced.candidates.map((candidate) => candidate.id), ['c1', 'c2', 'c3', 'c4', 'c5', 'c6', 'c7', 'c8'])
  assert.deepEqual(fenced.candidates.map((candidate) => candidate.body), [
    'Body 1', 'Body 2', 'Body 3', 'Body 4', 'Body 5', 'Body 6', 'Body 7', 'Body 8',
  ])

  const quotes = [
    'Pick one prompt:',
    ...Array.from({ length: 10 }, (_, index) => `> Quote ${index + 1}`),
  ].join('\n\n')
  const quoted = extractReply(quotes)
  assert.equal(quoted.decision, 'select')
  assert.equal(quoted.candidates.length, 8)
  assert.deepEqual(quoted.candidates.at(-1), { id: 'c8', body: 'Quote 8', kind: 'candidate-block' })
})

test('line-ending normalization applies to candidate bodies and preserves normalized whole text', () => {
  const reply = 'Intro\r\n```prompt\r\nLine one\rLine two\r\n```\r\nOutro'
  const result = extractReply(reply)
  assert.equal(result.normalized, 'Intro\n```prompt\nLine one\nLine two\n```\nOutro')
  assertExtracted(result, 'Line one\nLine two', 'prompt-fence')
})

test('prompt section labels inside fenced code are ignored', () => {
  const reply = [
    'Here is a prompt example:',
    '```md',
    '## Prompt',
    'Not a real section',
    '```',
    'No section here.',
  ].join('\n')
  const result = extractReply(reply)
  // The fenced label is not a section; the outer fence is the only candidate.
  assert.equal(result.decision, 'select')
  assert.deepEqual(result.candidates, [
    { id: 'c1', body: '## Prompt\nNot a real section', kind: 'candidate-fence' },
  ])
})
