/**
 * Loads the host modules by their contract file names and locates pure helper
 * exports without baking in an implementation detail the contract leaves open.
 * Missing files or exports throw (never skip).
 */
import './dsh-resolve.mjs'

export async function loadHostModules() {
  const [limits, store, messages, titles, titlesFormat, routes] = await Promise.all([
    import('../../lib/limits.js'),
    import('../../lib/store.js'),
    import('../../lib/messages.js'),
    import('../../lib/titles.js'),
    import('../../lib/titles-format.js'),
    import('../../lib/routes.js'),
  ])
  return { limits, store, messages, titles, titlesFormat, routes }
}

export function requireExport(modules, name) {
  for (const [label, mod] of Object.entries(modules)) {
    if (mod && typeof mod[name] !== 'undefined') return mod[name]
  }
  throw new Error(`required host export "${name}" was not found in lib/*.js`)
}

export function normalizeError(error) {
  return {
    code: error?.code,
    message: error?.message ?? String(error),
    status: error?.status,
    existingId: error?.existingId,
  }
}
