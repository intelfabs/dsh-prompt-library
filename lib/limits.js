/**
 * Limit defaults, normalization, and DSH home resolution for the Prompt
 * Library host.
 */
import { homedir } from 'node:os'
import { join } from 'node:path'

/** Largest delay Node timers accept without clamping to 1 ms. */
export const MAX_TIMER_DELAY_MS = 2_147_483_647

/** Contract defaults (docs/API-CONTRACT.md §4). */
export const DEFAULT_LIMITS = Object.freeze({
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

/**
 * Merge operator/test overrides over the defaults and validate them.
 * Unknown keys are ignored; invalid values throw so a bad configuration fails
 * loudly at activation instead of corrupting stored records later.
 *
 * @param {Record<string, unknown>} [overrides]
 * @returns {Readonly<typeof DEFAULT_LIMITS>} frozen full limit set
 */
export function normalizeLimits(overrides) {
  const source = overrides !== null && typeof overrides === 'object' && !Array.isArray(overrides) ? overrides : {}
  const result = {}
  for (const key of Object.keys(DEFAULT_LIMITS)) {
    const value = source[key] === undefined ? DEFAULT_LIMITS[key] : source[key]
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) {
      throw new RangeError(`dsh-prompt-library: limit "${key}" must be a positive integer`)
    }
    if ((key === 'titleTimeoutMs' || key === 'selectorTimeoutMs') && value > MAX_TIMER_DELAY_MS) {
      throw new RangeError(`dsh-prompt-library: limit "${key}" must not exceed ${MAX_TIMER_DELAY_MS}`)
    }
    result[key] = value
  }
  return Object.freeze(result)
}

/**
 * Resolve the DSH home directory: explicit config, then `DSH_HOME`, then
 * `~/.dsh`. A blank value is treated as absent.
 *
 * @param {string | undefined} configured `config.home`
 * @returns {string}
 */
export function resolveHome(configured) {
  if (typeof configured === 'string' && configured.trim() !== '') return configured
  const env = process.env.DSH_HOME
  if (typeof env === 'string' && env.trim() !== '') return env
  return join(homedir(), '.dsh')
}
