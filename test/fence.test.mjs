import assert from 'node:assert/strict'
import test from 'node:test'
import { loadHostModules, requireExport } from './helpers/surface.mjs'

const modules = await loadHostModules()
const unwrapSingleFence = requireExport(modules, 'unwrapSingleFence')

// The contract's stored-body rule: either the single fence's inner body or the
// whole normalized reply. Some implementations return {body, extracted}; accept
// either a string or an object with a string `body` field, and compare bodies.
const unwrap = text => {
  const result = unwrapSingleFence(text)
  return typeof result === 'string' ? result : result?.body
}

test('a single backtick prompt fence yields its inner body', () => {
  assert.equal(unwrap('```prompt\nHello\n```'), 'Hello')
  assert.equal(unwrap('```\nHello\n```'), 'Hello')
  assert.equal(unwrap('```prompt title=harbor\nHello\n```'), 'Hello')
  assert.equal(unwrap('````prompt\nHello\n````'), 'Hello')
})

test('a single tilde fence yields its inner body (backticks allowed in its info string)', () => {
  assert.equal(unwrap('~~~prompt\nHello\n~~~'), 'Hello')
  assert.equal(unwrap('~~~ prompt `x`\nHello\n~~~'), 'Hello')
  assert.equal(unwrap('~~~~\nHello\n~~~~'), 'Hello')
})

test('CRLF and lone CR are normalized to LF, inner lines and blank lines preserved', () => {
  assert.equal(unwrap('```prompt\r\nline one\r\n\r\nline two\r\n```'), 'line one\n\nline two')
  assert.equal(unwrap('```prompt\rline one\rline two\r```'), 'line one\nline two')
  // Blank inner lines stay; a line with a fence-like run plus trailing text is not a closing fence.
  assert.equal(unwrap('```prompt\nfirst\n\nsecond\n```'), 'first\n\nsecond')
  assert.equal(
    unwrap('```prompt\nbefore\ninline ``` is not a closing fence\nafter\n```'),
    'before\ninline ``` is not a closing fence\nafter',
  )
  // A bare inner fence line closes the outer 3-backtick block, so trailing content makes it a whole reply.
  const earlyClose = '```prompt\nbefore\n```\nafter\n```'
  assert.equal(unwrap(earlyClose), earlyClose)
})

test('blank lines outside the fence are ignored; 0-3 leading spaces on opening and closing are allowed', () => {
  assert.equal(unwrap('\n\n   ```prompt\nHello\n   ```\n\n'), 'Hello')
  assert.equal(unwrap('  ```prompt\nHello\n  ```  \t'), 'Hello')
  assert.equal(unwrap('```prompt\nHello\n```   '), 'Hello')
})

test('an indented opening fence strips up to that many leading spaces from each content line', () => {
  assert.equal(unwrap('  ```prompt\n  Hello\n    deeper\n  ```'), 'Hello\n  deeper')
  assert.equal(unwrap('  ```prompt\n Hello\n   world\n  ```'), 'Hello\n world')
  assert.equal(unwrap('   ```prompt\n   Hello\n   ```'), 'Hello')
  // tabs are not stripped by the space rule
  assert.equal(unwrap('  ```prompt\n\tHello\n  ```'), '\tHello')
})

test('a closing fence may be longer than the opening fence, and the opening may be 4+ characters', () => {
  assert.equal(unwrap('```prompt\nHello\n````'), 'Hello')
  assert.equal(unwrap('````prompt\nHello\n```\nworld\n````'), 'Hello\n```\nworld')
  assert.equal(unwrap('~~~~prompt\nHello\n~~~~~~'), 'Hello')
})

test('prose before or after the fence makes it not a single-fence reply (whole reply stored)', () => {
  const before = 'Intro\n```prompt\nHello\n```'
  assert.equal(unwrap(before), before)
  const after = '```prompt\nHello\n```\nOutro'
  assert.equal(unwrap(after), after)
  const both = 'Intro\n```prompt\nHello\n```\nOutro'
  assert.equal(unwrap(both), both)
  // The full reply keeps surrounding whitespace verbatim, only line endings normalize.
  assert.equal(unwrap('  Intro\r\n```prompt\nHello\n```\n'), '  Intro\n```prompt\nHello\n```\n')
})

test('multiple fences, unclosed fences and mismatched fences store the whole reply', () => {
  const two = '```prompt\nOne\n```\n```prompt\nTwo\n```'
  assert.equal(unwrap(two), two)
  const unclosed = '```prompt\nHello'
  assert.equal(unwrap(unclosed), unclosed)
  const wrongChar = '```prompt\nHello\n~~~'
  assert.equal(unwrap(wrongChar), wrongChar)
  const tooShort = '````prompt\nHello\n```'
  assert.equal(unwrap(tooShort), tooShort)
  const trailingText = '```prompt\nHello\n``` trailing'
  assert.equal(unwrap(trailingText), trailingText)
  const fourSpaces = '```prompt\nHello\n    ```'
  assert.equal(unwrap(fourSpaces), fourSpaces)
})

test('a backtick fence info string containing a backtick is not a valid opening fence', () => {
  const bad = '```prompt `x`\nHello\n```'
  assert.equal(unwrap(bad), bad)
})

test('fewer than three fence characters, 4-space indentation, or non-fence first lines store the whole reply', () => {
  const text = '``prompt\nHello\n``'
  assert.equal(unwrap(text), text)
  const indented = '    ```prompt\n    Hello\n    ```'
  assert.equal(unwrap(indented), indented)
})

test('an empty fenced block yields a blank inner body (routes turn it into empty-body)', () => {
  assert.equal(unwrap('```prompt\n```'), '')
  assert.equal(unwrap('```prompt\n\n```').trim(), '')
  assert.equal(unwrap('```prompt\n   \n\t\n```').trim(), '')
})

test('plain text without fences is returned unchanged except line-ending normalization', () => {
  assert.equal(unwrap('Just a plain reply.'), 'Just a plain reply.')
  assert.equal(unwrap('Line one\r\nLine two\r\n'), 'Line one\nLine two\n')
  assert.equal(unwrap(''), '')
})
