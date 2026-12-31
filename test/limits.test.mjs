import assert from 'node:assert/strict'
import { homedir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { loadHostModules, requireExport } from './helpers/surface.mjs'

const modules = await loadHostModules()
const DEFAULT_LIMITS = requireExport(modules, 'DEFAULT_LIMITS')
const normalizeLimits = requireExport(modules, 'normalizeLimits')
const resolveHome = requireExport(modules, 'resolveHome')

test('DEFAULT_LIMITS is the frozen contract table', () => {
  assert.deepEqual({ ...DEFAULT_LIMITS }, {
    maxPrompts: 500,
    maxBodyChars: 50000,
    maxTitleChars: 60,
    requestBodyBytes: 131072,
    titleTimeoutMs: 15000,
    titleMaxInputChars: 6000,
    titleMaxTokens: 128,
    titleConcurrency: 2,
    selectorTimeoutMs: 4000,
    selectorMaxTokens: 64,
    selectorMaxInputChars: 6000,
  })
  assert.equal(Object.isFrozen(DEFAULT_LIMITS), true)
})

test('normalizeLimits merges overrides, ignores unknown keys and returns a frozen full set', () => {
  const defaults = normalizeLimits()
  assert.deepEqual({ ...defaults }, { ...DEFAULT_LIMITS })
  assert.equal(Object.isFrozen(defaults), true)
  const custom = normalizeLimits({
    maxPrompts: 7, titleConcurrency: 1, selectorTimeoutMs: 25, selectorMaxTokens: 12, selectorMaxInputChars: 300, notALimit: 99,
  })
  assert.deepEqual({ ...custom }, {
    ...DEFAULT_LIMITS,
    maxPrompts: 7,
    titleConcurrency: 1,
    selectorTimeoutMs: 25,
    selectorMaxTokens: 12,
    selectorMaxInputChars: 300,
  })
  assert.equal('notALimit' in custom, false)
  assert.equal(Object.isFrozen(custom), true)
})

test('normalizeLimits rejects non-positive, non-integer and over-large timer values', () => {
  for (const bad of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, '10', null, true]) {
    assert.throws(() => normalizeLimits({ maxPrompts: bad }), RangeError, `maxPrompts=${String(bad)}`)
    for (const key of ['selectorTimeoutMs', 'selectorMaxTokens', 'selectorMaxInputChars']) {
      assert.throws(() => normalizeLimits({ [key]: bad }), RangeError, `${key}=${String(bad)}`)
    }
  }
  assert.throws(() => normalizeLimits({ titleTimeoutMs: 2_147_483_648 }), RangeError)
  assert.equal(normalizeLimits({ titleTimeoutMs: 2_147_483_647 }).titleTimeoutMs, 2_147_483_647)
  assert.throws(() => normalizeLimits({ selectorTimeoutMs: 2_147_483_648 }), RangeError)
  assert.equal(normalizeLimits({ selectorTimeoutMs: 2_147_483_647 }).selectorTimeoutMs, 2_147_483_647)
  assert.deepEqual({ ...normalizeLimits(null) }, { ...DEFAULT_LIMITS })
  assert.deepEqual({ ...normalizeLimits([]) }, { ...DEFAULT_LIMITS })
})

test('resolveHome prefers config.home, then DSH_HOME, then ~/.dsh (blank values are absent)', () => {
  const original = process.env.DSH_HOME
  try {
    process.env.DSH_HOME = 'C:\\tmp\\dsh-env-home'
    assert.equal(resolveHome('C:\\configured-home'), 'C:\\configured-home')
    assert.equal(resolveHome(''), 'C:\\tmp\\dsh-env-home')
    assert.equal(resolveHome('   '), 'C:\\tmp\\dsh-env-home')
    assert.equal(resolveHome(undefined), 'C:\\tmp\\dsh-env-home')
    process.env.DSH_HOME = ''
    assert.equal(resolveHome(undefined), join(homedir(), '.dsh'))
    delete process.env.DSH_HOME
    assert.equal(resolveHome(undefined), join(homedir(), '.dsh'))
  } finally {
    if (original === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = original
  }
})
