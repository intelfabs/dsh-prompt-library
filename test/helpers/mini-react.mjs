/**
 * Minimal hook-capable React stand-in for DOM-free client component tests.
 * Supports createElement, Fragment, useState (incl. functional updaters),
 * useEffect (deps, cleanup before re-run and on unmount), useRef, useMemo,
 * useCallback, nested stateful child components, and a ReactDOM.createPortal
 * fake that preserves its container for assertions.
 * Re-renders are scheduled on the microtask queue so tests settle with awaits.
 */
const FRAGMENT = Symbol.for('react.fragment')

export function createMiniReact() {
  let current = null
  const portalCalls = []

  class HookInstance {
    constructor(Component, props, parent = null, path = 'root') {
      this.Component = Component
      this.props = props
      this.parent = parent
      this.path = path
      this.root = parent ? parent.root : this
      this.hooks = []
      this.children = new Map()
      this.nextChildren = null
      this.tree = null
      this.unmounted = false
      this.scheduled = false
      this.renderCount = 0
    }

    renderSelf(effects) {
      if (this.unmounted) return this.tree
      const ctx = { hooks: this.hooks, index: 0, effects: [], instance: this }
      const previous = current
      current = ctx
      let raw
      try {
        raw = this.Component(this.props)
      } finally {
        current = previous
      }
      this.nextChildren = new Map()
      const expanded = this.expandNode(raw, 'root', effects)
      for (const [key, child] of this.children) {
        if (!this.nextChildren.has(key)) child.unmount()
      }
      this.children = this.nextChildren
      this.nextChildren = null
      this.tree = expanded
      this.renderCount += 1
      for (const item of ctx.effects) effects.push({ instance: this, index: item.index, effect: item.effect })
      return expanded
    }

    expandNode(node, path, effects) {
      if (node === null || node === undefined || node === false || node === true) return node
      if (typeof node === 'string' || typeof node === 'number') return node
      if (Array.isArray(node)) {
        return node.map((child, index) => this.expandNode(child, path + '.' + index, effects))
      }
      if (typeof node !== 'object') return node
      if (node.__plPortal === true) {
        return {
          __plPortal: true,
          container: node.container,
          key: node.key,
          children: this.expandNode(node.children, path + '.portal', effects),
        }
      }
      if (node.type === FRAGMENT) {
        return this.expandNode(node.props && node.props.children, path + '.fragment', effects)
      }
      if (typeof node.type === 'function') {
        const keyPart = node.props && node.props.key !== undefined
          ? 'k:' + String(node.props.key)
          : ''
        const key = path + '|' + keyPart + '|' + String(node.type.name || 'component')
        let child = this.children.get(key)
        if (!child || child.Component !== node.type) {
          if (child) child.unmount()
          child = new HookInstance(node.type, node.props ?? {}, this, key)
        }
        child.props = node.props ?? {}
        this.nextChildren.set(key, child)
        return child.renderSelf(effects)
      }
      const originalProps = node.props ?? {}
      if (!Object.prototype.hasOwnProperty.call(originalProps, 'children')) return node
      const children = this.expandNode(originalProps.children, path + '.c', effects)
      if (children === originalProps.children) return node
      return { type: node.type, props: { ...originalProps, children } }
    }

    render() {
      if (this.unmounted) return this.tree
      const effects = []
      const tree = this.renderSelf(effects)
      this.tree = tree
      this.attachRefs(tree)
      flushEffects(effects)
      return tree
    }

    attachRefs(node) {
      if (!node || typeof node !== 'object') return
      if (Array.isArray(node)) {
        for (const child of node) this.attachRefs(child)
        return
      }
      if (node.__plPortal === true) {
        this.attachRefs(node.children)
        return
      }
      if (typeof node.type === 'function') return
      const ref = node.props?.ref
      if (ref && typeof ref === 'object') {
        if (!ref.current || typeof ref.current !== 'object') {
          ref.current = { isConnected: true }
        }
        const target = ref.current
        if (typeof target.focus !== 'function') {
          target.focus = function focus() { target.focusCalls = (target.focusCalls || 0) + 1 }
        }
        if (typeof target.select !== 'function') {
          target.select = function select() { target.selectCalls = (target.selectCalls || 0) + 1 }
        }
        if (typeof target.blur !== 'function') {
          target.blur = function blur() { target.blurCalls = (target.blurCalls || 0) + 1 }
        }
      }
      this.attachRefs(node.props?.children)
    }

    scheduleRender() {
      const root = this.root
      if (root.unmounted || root.scheduled) return
      root.scheduled = true
      queueMicrotask(() => {
        root.scheduled = false
        if (!root.unmounted) root.render()
      })
    }

    setProps(props) {
      this.props = props
      return this.root.render()
    }

    unmount() {
      if (this.unmounted) return
      this.unmounted = true
      for (const child of this.children.values()) child.unmount()
      this.children.clear()
      for (const hook of this.hooks) {
        if (hook && typeof hook.cleanup === 'function') {
          try { hook.cleanup() } catch { /* ignore */ }
          hook.cleanup = undefined
        }
      }
    }
  }

  function flushEffects(list) {
    for (const item of list) {
      const { instance, index, effect } = item
      if (instance.unmounted) continue
      const hook = instance.hooks[index]
      if (hook && typeof hook.cleanup === 'function') {
        try { hook.cleanup() } catch { /* ignore */ }
        hook.cleanup = undefined
      }
      const cleanup = effect()
      if (hook) hook.cleanup = typeof cleanup === 'function' ? cleanup : undefined
    }
  }

  const React = {
    Fragment: FRAGMENT,
    createElement(type, props, ...children) {
      let value
      if (children.length === 0) value = props && props.children !== undefined ? props.children : undefined
      else if (children.length === 1) value = children[0]
      else value = children
      return { type, props: { ...(props ?? {}), children: value } }
    },
    useState(initial) {
      const ctx = current
      if (!ctx) throw new Error('useState outside render')
      const i = ctx.index++
      if (!(i in ctx.hooks)) ctx.hooks[i] = { value: typeof initial === 'function' ? initial() : initial }
      const hook = ctx.hooks[i]
      const instance = ctx.instance
      const setState = next => {
        const value = typeof next === 'function' ? next(hook.value) : next
        if (Object.is(value, hook.value)) return
        hook.value = value
        instance.scheduleRender()
      }
      return [hook.value, setState]
    },
    useRef(initial) {
      const ctx = current
      if (!ctx) throw new Error('useRef outside render')
      const i = ctx.index++
      if (!(i in ctx.hooks)) ctx.hooks[i] = { current: initial }
      return ctx.hooks[i]
    },
    useMemo(fn, deps) {
      const ctx = current
      if (!ctx) throw new Error('useMemo outside render')
      const i = ctx.index++
      const prev = ctx.hooks[i]
      if (prev && deps && prev.deps && deps.length === prev.deps.length
        && deps.every((dep, k) => Object.is(dep, prev.deps[k]))) {
        return prev.value
      }
      const value = fn()
      ctx.hooks[i] = { value, deps }
      return value
    },
    useCallback(fn, deps) {
      return React.useMemo(() => fn, deps)
    },
    useEffect(effect, deps) {
      const ctx = current
      if (!ctx) throw new Error('useEffect outside render')
      const i = ctx.index++
      const prev = ctx.hooks[i]
      const changed = !prev || deps === undefined || !prev.deps || prev.deps.length !== deps.length
        || deps.some((dep, k) => !Object.is(dep, prev.deps[k]))
      if (changed) {
        ctx.hooks[i] = { deps, cleanup: prev ? prev.cleanup : undefined }
        ctx.effects.push({ index: i, effect })
      }
    },
  }

  const ReactDOM = {
    createPortal(children, container, key) {
      portalCalls.push({ children, container, key })
      return { __plPortal: true, children, container, key }
    },
    calls: { portals: portalCalls },
  }

  return {
    React,
    ReactDOM,
    mount(Component, props = {}) {
      const instance = new HookInstance(Component, props, null, 'root')
      instance.render()
      return instance
    },
  }
}

/** Expand vnodes/arrays/functions (stateless subcomponents) depth-first. */
export function visit(node, callback) {
  if (node === null || node === undefined || node === false || node === true) return
  if (Array.isArray(node)) {
    for (const child of node) visit(child, callback)
    return
  }
  if (typeof node === 'string' || typeof node === 'number') return
  if (typeof node !== 'object') return
  if (node.__plPortal === true) {
    callback(node)
    visit(node.children, callback)
    return
  }
  if (node.type === FRAGMENT) {
    visit(node.props?.children, callback)
    return
  }
  if (typeof node.type === 'function') {
    const rendered = node.type(node.props ?? {})
    visit(rendered, callback)
    return
  }
  callback(node)
  visit(node.props?.children, callback)
}

export function findAll(tree, predicate) {
  const out = []
  visit(tree, node => { if (predicate(node)) out.push(node) })
  return out
}

export function find(tree, predicate) {
  return findAll(tree, predicate)[0]
}

export function textOf(node) {
  let text = ''
  const walk = child => {
    if (child === null || child === undefined || child === false || child === true) return
    if (Array.isArray(child)) { for (const item of child) walk(item); return }
    if (typeof child === 'string' || typeof child === 'number') { text += String(child); return }
    if (typeof child !== 'object') return
    if (child.__plPortal === true) { walk(child.children); return }
    if (child.type === FRAGMENT) { walk(child.props?.children); return }
    if (typeof child.type === 'function') { walk(child.type(child.props ?? {})); return }
    walk(child.props?.children)
  }
  walk(node)
  return text
}

export function serialize(node) {
  const escape = text => String(text)
    .replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;')
  const render = child => {
    if (child === null || child === undefined || child === false || child === true) return ''
    if (typeof child === 'string' || typeof child === 'number') return escape(child)
    if (Array.isArray(child)) return child.map(render).join('')
    if (typeof child !== 'object') return ''
    if (child.__plPortal === true) return render(child.children)
    if (child.type === FRAGMENT) return render(child.props?.children)
    if (typeof child.type === 'function') return render(child.type(child.props ?? {}))
    const props = child.props ?? {}
    const attrs = Object.entries(props)
      .filter(([key, value]) => key !== 'children' && key !== 'ref' && !key.startsWith('on')
        && typeof value !== 'function' && value !== undefined && value !== null && value !== false)
      .map(([key, value]) => {
        const name = key === 'className' ? 'class' : key
        return value === true ? ` ${name}` : ` ${name}="${escape(value)}"`
      })
      .join('')
    return `<${child.type}${attrs}>${render(props.children)}</${child.type}>`
  }
  return render(node)
}

/** Invoke a vnode's handler with a DOM-ish synthetic event. */
export function makeEvent(overrides = {}) {
  const calls = { stopPropagation: 0, preventDefault: 0 }
  const event = {
    key: undefined,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    shiftKey: false,
    target: {},
    currentTarget: {},
    ...overrides,
    stopPropagation() { calls.stopPropagation += 1; if (overrides.stopPropagation) overrides.stopPropagation() },
    preventDefault() { calls.preventDefault += 1; if (overrides.preventDefault) overrides.preventDefault() },
  }
  return { event, calls }
}

export async function settle(rounds = 8) {
  for (let i = 0; i < rounds; i += 1) await Promise.resolve()
  await new Promise(resolve => setTimeout(resolve, 0))
  for (let i = 0; i < rounds; i += 1) await Promise.resolve()
}
