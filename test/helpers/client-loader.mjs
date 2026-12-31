import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { createMiniReact } from './mini-react.mjs'

/**
 * Load client.js under a fake window.__ModuleLoader__ with the minimal React
 * runtime. Returns the exported api, the runtime and the raw captured module
 * definition so tests can assert the loader contract.
 */
export async function loadClientModule(options = {}) {
  const path = fileURLToPath(new URL('../../client.js', import.meta.url))
  const code = await readFile(path, 'utf8')
  let captured
  const listeners = new Map()
  const windowObject = {
    __ModuleLoader__: { load(definition) { captured = definition } },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set())
      listeners.get(type).add(fn)
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn)
    },
    ...options.window,
  }
  // eslint-disable-next-line no-new-func
  new Function('window', 'module', code)(windowObject, { exports: {} })
  if (captured === undefined) throw new Error('client.js did not call window.__ModuleLoader__.load')
  const { React, ReactDOM, mount } = createMiniReact()
  const api = captured.factory(name => {
    if (name === 'react') return React
    if (name === 'react-dom') return ReactDOM
    throw new Error(`unexpected require(${name})`)
  })
  const emitWindow = (type, event) => {
    for (const fn of [...(listeners.get(type) ?? [])]) fn(event)
  }
  return { api, React, ReactDOM, mount, definition: captured, code, window: windowObject, listeners, emitWindow }
}
