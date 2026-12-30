/**
 * Test-only module resolution for DSH runtime packages.
 *
 * The plugin declares `@deepseek-ai/dsh-auxiliary-model` and
 * `@deepseek-ai/dsh-llm` as optional peer dependencies: inside DSH they are
 * supplied by the host runtime's module resolution, not installed into the
 * plugin directory. Plain `node --test` from the workspace therefore cannot
 * resolve those bare specifiers on its own. This helper registers a
 * synchronous Node module hook (Node >= 22.15 / 24) that maps the two DSH
 * packages to the installed DeepSeek Harness runtime, without installing
 * anything and without touching package.json.
 *
 * Tests must import host modules with dynamic `await import()` AFTER this
 * module has been evaluated (static imports are resolved before evaluation).
 */
import { registerHooks } from 'node:module'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const DEFAULT_RUNTIME_NODE_MODULES = [
  process.env.DSH_RUNTIME_NODE_MODULES,
  'C:\\Users\\fungk\\AppData\\Local\\Programs\\DeepSeek Harness\\resources\\app\\dsh\\node_modules',
  join(process.env.LOCALAPPDATA ?? '', 'Programs', 'DeepSeek Harness', 'resources', 'app', 'dsh', 'node_modules'),
].filter(Boolean)

export const RUNTIME_NODE_MODULES = DEFAULT_RUNTIME_NODE_MODULES.find(candidate =>
  existsSync(join(candidate, '@deepseek-ai', 'dsh-llm', 'package.json')),
)

const PACKAGE_ENTRY = {
  '@deepseek-ai/dsh-llm': ['lib', 'index.js'],
  '@deepseek-ai/dsh-auxiliary-model': ['lib', 'index.js'],
  '@deepseek-ai/dsh-auxiliary-model/slot': ['lib', 'slot.js'],
}

if (RUNTIME_NODE_MODULES) {
  registerHooks({
    resolve(specifier, context, nextResolve) {
      const entry = PACKAGE_ENTRY[specifier]
      if (entry !== undefined) {
        return {
          url: pathToFileURL(join(RUNTIME_NODE_MODULES, '@deepseek-ai', specifier.split('/')[1], ...entry)).href,
          shortCircuit: true,
        }
      }
      return nextResolve(specifier, context)
    },
  })
}

/** Dynamic-import a workspace-relative host module (after this helper ran). */
export function importWorkspace(relativePath) {
  return import(new URL(`../../${relativePath}`, import.meta.url).href)
}
