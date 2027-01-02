/* global window, document, fetch, navigator */
/**
 * dsh-prompt-library — browser half.
 *
 * Plain-JS module-loader bundle (no JSX, no build step, `react` + `react-dom`).
 * Registers:
 *  - a one-click sparkle bookmark action in `conversation.chat.assistant-actions`
 *  - a `prompt` fence layer in `conversation.chat.markdown.fence`
 *  - a Prompt Library tab type + body in the right sidebar
 *  - a compact Prompts launcher + quick-open dialog in `conversation.input.right`
 * All of them share one client store that talks to the host's same-origin routes
 * under `/plugins/dsh-prompt-library`.
 */
window.__ModuleLoader__.load({
  id: '@intelfabs/dsh-prompt-library',
  factory(require) {
    const React = require('react')
    const ReactDOM = require('react-dom')
    const h = React.createElement
    const { useCallback, useEffect, useMemo, useRef, useState } = React

    /* ------------------------------------------------------------ constants -- */

    const ID = 'dsh-prompt-library'
    const KIND = 'prompt-library'
    const NS = 'dsh-prompt-library'
    const ROUTE = '/plugins/dsh-prompt-library'
    const SLOT_ACTION = 'conversation.chat.assistant-actions'
    const SLOT_FENCE = 'conversation.chat.markdown.fence'
    const SLOT_TAB = 'sidebar.right.pane.tab'
    const SLOT_LAUNCHER = 'conversation.input.right'
    const STORE_CORRUPT = 'store-corrupt'
    const DEFAULT_LIMITS = { maxPrompts: 500, maxBodyChars: 50000, maxTitleChars: 60 }
    const POLL_INTERVAL_MS = 1000
    const TOAST_MS = 2000
    const STATUS_MS = 2400
    const ERROR_STATUS_MS = 4000

    /* ----------------------------------------------------------- dictionaries -- */

    const en = {
      'tab.title': 'Prompt Library',
      'tab.guideDescription': 'Saved prompts, ready to search and reuse in any chat.',
      'save.tooltip': 'Save to Prompt Library',
      'save.saved': 'Saved to Prompt Library',
      'save.saving': 'Saving…',
      'save.savedToast': 'Saved to Prompt Library',
      'save.savedPromptToast': 'Saved prompt to Prompt Library',
      'save.savedFullReplyToast': 'Saved full reply to Prompt Library',
      'save.fenceTooltip': 'Save this prompt to Prompt Library',
      'save.fenceSaved': 'Prompt saved',
      'save.failed': 'Could not save this prompt',
      'save.messageGone': 'That reply is no longer available to save.',
      'save.emptyMessage': 'That reply has no text to save.',
      'save.emptyBody': 'There is nothing to save.',
      'save.tooLong': 'This text is too long to save.',
      'save.limitReached': 'Prompt Library is full. Delete a prompt before saving another.',
      'save.corrupt': 'Prompt Library storage needs attention. Nothing was changed.',
      'save.duplicate': 'Already in the Prompt Library',
      'save.offline': 'Could not reach the Prompt Library.',
      'tabUi.countLabel': '{count} saved prompts',
      'tabUi.search': 'Search titles and prompts',
      'tabUi.searchLabel': 'Search prompts',
      'tabUi.refresh': 'Refresh prompt library',
      'tabUi.loading': 'Loading prompts…',
      'tabUi.emptyTitle': 'Your Prompt Library is waiting for a spark',
      'tabUi.emptyBody': 'Tap the little sparkle beside any finished reply, or add a prompt of your own.',
      'tabUi.emptyHint': 'Saved replies stay on this computer, even if you uninstall the plugin.',
      'tabUi.noResults': 'No prompts match “{query}”.',
      'tabUi.clearSearch': 'Clear search',
      'tabUi.insert': 'Insert into composer',
      'tabUi.insertLabel': 'Use prompt: {title}',
      'tabUi.edit': 'Edit',
      'tabUi.regenerate': 'Regenerate title',
      'tabUi.delete': 'Delete',
      'tabUi.confirmQuestion': 'Delete this prompt?',
      'tabUi.confirmDelete': 'Delete prompt',
      'tabUi.cancel': 'Cancel',
      'tabUi.saveEdit': 'Save',
      'tabUi.editingTitle': 'Edit prompt title',
      'tabUi.titlePlaceholder': 'Name this prompt',
      'tabUi.editingBody': 'Edit prompt body',
      'tabUi.charCount': '{count} / {max}',
      'tabUi.naming': 'Naming…',
      'tabUi.namingLabel': 'Naming this prompt…',
      'tabUi.fallback': 'Fallback',
      'tabUi.fallbackHint': 'Automatic naming failed. Use Regenerate title to retry.',
      'tabUi.fromSession': 'From session {session}',
      'tabUi.fromBlock': 'Saved from a prompt block',
      'tabUi.inserted': 'Inserted into the composer',
      'tabUi.copied': 'Copied prompt to clipboard',
      'tabUi.copyFailed': 'Could not reach the composer or clipboard',
      'tabUi.insertFailed': 'Could not insert this prompt',
      'tabUi.editSaved': 'Prompt updated — naming it again',
      'tabUi.editSavedTitle': 'Prompt updated — title saved',
      'tabUi.editSavedBody': 'Prompt updated',
      'tabUi.editUnchanged': 'No changes — title kept',
      'tabUi.namingStarted': 'Naming it again…',
      'tabUi.deleted': 'Prompt deleted',
      'tabUi.deleteFailed': 'Could not delete this prompt',
      'tabUi.regenerateFailed': 'Could not regenerate the title',
      'tabUi.loadFailed': 'Could not load the Prompt Library.',
      'tabUi.refreshFailed': 'Could not refresh the Prompt Library.',
      'tabUi.corruptTitle': 'Prompt Library storage needs attention',
      'tabUi.corruptBody': 'prompts.v1.json is damaged, so nothing was changed. Repair or move the file, then try again.',
      'tabUi.retry': 'Try again',
      'tabUi.saveFailed': 'Could not save changes',
      'tabUi.tooLong': 'This prompt is too long ({count} / {max}).',
      'tabUi.titleTooLong': 'This title is too long ({count} / {max}).',
      'tabUi.blank': 'A prompt cannot be blank.',
      'tabUi.titleBlank': 'A title cannot be blank.',
      'tabUi.duplicate': 'That prompt already exists in the library.',
      'tabUi.limitReached': 'Prompt Library is full. Delete a prompt before saving another.',
      'tabUi.offline': 'Could not reach the Prompt Library.',
      'tabUi.notFound': 'This prompt no longer exists.',
      'tabUi.sourceBlock': 'Prompt block',
      'tabUi.sourceMessage': 'Reply',
      'tabUi.addPrompt': 'Add prompt',
      'tabUi.addTitle': 'Add a prompt',
      'tabUi.addBody': 'Prompt body',
      'tabUi.addPlaceholder': 'Write a reusable prompt…',
      'tabUi.addSave': 'Save',
      'tabUi.adding': 'Saving…',
      'tabUi.added': 'Prompt added to the library',
      'dialog.title': 'Prompt Library',
      'dialog.close': 'Close Prompt Library',
      'launcher.label': 'Prompts',
      'launcher.ariaLabel': 'Prompts ({count} saved)',
      'launcher.tooltip': 'Open Prompt Library',
    }

    const zh = {
      'tab.title': '提示词库',
      'tab.guideDescription': '保存的提示词，随时搜索并在任意对话中复用。',
      'save.tooltip': '保存到提示词库',
      'save.saved': '已保存到提示词库',
      'save.saving': '保存中…',
      'save.savedToast': '已保存到提示词库',
      'save.savedPromptToast': '已保存提示词到提示词库',
      'save.savedFullReplyToast': '已将完整回复保存到提示词库',
      'save.fenceTooltip': '将此提示词保存到提示词库',
      'save.fenceSaved': '提示词已保存',
      'save.failed': '无法保存此提示词',
      'save.messageGone': '这条回复已无法保存。',
      'save.emptyMessage': '这条回复没有可保存的文本。',
      'save.emptyBody': '没有可保存的内容。',
      'save.tooLong': '内容过长，无法保存。',
      'save.limitReached': '提示词库已满，请先删除一条再保存。',
      'save.corrupt': '提示词库存储需要处理，未做任何改动。',
      'save.duplicate': '提示词库中已有这条提示词',
      'save.offline': '无法连接提示词库。',
      'tabUi.countLabel': '已保存 {count} 条提示词',
      'tabUi.search': '搜索标题和提示词',
      'tabUi.searchLabel': '搜索提示词',
      'tabUi.refresh': '刷新提示词库',
      'tabUi.loading': '正在加载提示词…',
      'tabUi.emptyTitle': '提示词库正等着第一颗小星光',
      'tabUi.emptyBody': '点击任意已完成回复旁的小星光，或自己添加一条提示词。',
      'tabUi.emptyHint': '保存的回复留在这台电脑上，卸载插件也不会丢失。',
      'tabUi.noResults': '没有匹配“{query}”的提示词。',
      'tabUi.clearSearch': '清除搜索',
      'tabUi.insert': '插入输入框',
      'tabUi.insertLabel': '使用提示词：{title}',
      'tabUi.edit': '编辑',
      'tabUi.regenerate': '重新生成标题',
      'tabUi.delete': '删除',
      'tabUi.confirmQuestion': '删除这条提示词？',
      'tabUi.confirmDelete': '删除提示词',
      'tabUi.cancel': '取消',
      'tabUi.saveEdit': '保存',
      'tabUi.editingTitle': '编辑提示词标题',
      'tabUi.titlePlaceholder': '给这条提示词命名',
      'tabUi.editingBody': '编辑提示词正文',
      'tabUi.charCount': '{count} / {max}',
      'tabUi.naming': '命名中…',
      'tabUi.namingLabel': '正在为这条提示词命名…',
      'tabUi.fallback': '备用标题',
      'tabUi.fallbackHint': '自动命名失败，可点击“重新生成标题”重试。',
      'tabUi.fromSession': '来自会话 {session}',
      'tabUi.fromBlock': '从提示词代码块保存',
      'tabUi.inserted': '已插入输入框',
      'tabUi.copied': '已将提示词复制到剪贴板',
      'tabUi.copyFailed': '无法连接输入框或剪贴板',
      'tabUi.insertFailed': '无法插入这条提示词',
      'tabUi.editSaved': '提示词已更新，正在重新命名',
      'tabUi.editSavedTitle': '提示词已更新，标题已保存',
      'tabUi.editSavedBody': '提示词已更新',
      'tabUi.editUnchanged': '内容未变化，保留原标题',
      'tabUi.namingStarted': '正在重新命名…',
      'tabUi.deleted': '提示词已删除',
      'tabUi.deleteFailed': '无法删除这条提示词',
      'tabUi.regenerateFailed': '无法重新生成标题',
      'tabUi.loadFailed': '无法加载提示词库。',
      'tabUi.refreshFailed': '无法刷新提示词库。',
      'tabUi.corruptTitle': '提示词库存储需要处理',
      'tabUi.corruptBody': 'prompts.v1.json 已损坏，因此没有改动它。请修复或移走该文件后重试。',
      'tabUi.retry': '重试',
      'tabUi.saveFailed': '无法保存修改',
      'tabUi.tooLong': '提示词过长（{count} / {max}）。',
      'tabUi.titleTooLong': '标题过长（{count} / {max}）。',
      'tabUi.blank': '提示词不能为空。',
      'tabUi.titleBlank': '标题不能为空。',
      'tabUi.duplicate': '提示词库里已经有这条提示词了。',
      'tabUi.limitReached': '提示词库已满，请先删除一条再保存。',
      'tabUi.offline': '无法连接提示词库。',
      'tabUi.notFound': '这条提示词已不存在。',
      'tabUi.sourceBlock': '提示词代码块',
      'tabUi.sourceMessage': '回复',
      'tabUi.addPrompt': '添加提示词',
      'tabUi.addTitle': '添加提示词',
      'tabUi.addBody': '提示词正文',
      'tabUi.addPlaceholder': '写一条可复用的提示词…',
      'tabUi.addSave': '保存',
      'tabUi.adding': '保存中…',
      'tabUi.added': '提示词已添加到词库',
      'dialog.title': '提示词库',
      'dialog.close': '关闭提示词库',
      'launcher.label': '提示词',
      'launcher.ariaLabel': '提示词（已保存 {count} 条）',
      'launcher.tooltip': '打开提示词库',
    }

    function interpolate(template, params) {
      if (!params) return template
      return String(template).replace(/\{(\w+)\}/g, (match, name) => (
        Object.prototype.hasOwnProperty.call(params, name) && params[name] !== undefined && params[name] !== null
          ? String(params[name])
          : match
      ))
    }

    function translateDict(dict, key, params) {
      const template = dict && Object.prototype.hasOwnProperty.call(dict, key) ? dict[key] : key
      return interpolate(template, params)
    }

    function makeT(localeId) {
      const dict = String(localeId || '').toLowerCase().indexOf('zh') === 0 ? zh : en
      return function translate(key, params) { return translateDict(dict, key, params) }
    }

    const defaultT = makeT('en')

    /* ---------------------------------------------------------------- basics -- */

    function normalizeNewlines(text) {
      return String(text === undefined || text === null ? '' : text).replace(/\r\n?/g, '\n')
    }

    function countChars(text) {
      return Array.from(String(text === undefined || text === null ? '' : text)).length
    }

    function makeSnippet(body, max) {
      const limit = Number.isFinite(max) && max > 0 ? max : 160
      const text = normalizeNewlines(body).replace(/\s+/g, ' ').trim()
      const chars = Array.from(text)
      if (chars.length <= limit) return text
      return chars.slice(0, Math.max(0, limit - 1)).join('').trimEnd() + '…'
    }

    function shortSessionId(id) {
      const raw = String(id === undefined || id === null ? '' : id)
      const stripped = raw.indexOf('session-') === 0 ? raw.slice(8) : raw
      if (stripped === '') return '?'
      return stripped.length > 8 ? stripped.slice(0, 8) : stripped
    }

    function isoTime(ms) {
      if (!Number.isFinite(ms)) return undefined
      try { return new Date(ms).toISOString() } catch { return undefined }
    }

    function formatTimestamp(ms) {
      if (!Number.isFinite(ms)) return ''
      const date = new Date(ms)
      if (Number.isNaN(date.getTime())) return ''
      try {
        return new Intl.DateTimeFormat(undefined, {
          month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit',
        }).format(date)
      } catch {
        return isoTime(ms) || ''
      }
    }

    function unrefTimer(timer) {
      if (timer && typeof timer.unref === 'function') timer.unref()
      return timer
    }

    /* ------------------------------------------------------------------- url -- */

    function appRoot(baseURI) {
      const uri = baseURI !== undefined
        ? baseURI
        : (typeof document !== 'undefined' && document && document.baseURI ? document.baseURI : 'http://localhost/')
      try {
        const base = new URL(uri)
        let pathname = base.pathname
        if (!pathname.endsWith('/')) pathname = pathname.slice(0, pathname.lastIndexOf('/') + 1)
        return pathname
      } catch {
        return '/'
      }
    }

    function apiUrl(relative, baseURI) {
      const root = appRoot(baseURI).replace(/\/+$/, '')
      return root + ROUTE + '/' + String(relative).replace(/^\/+/, '')
    }

    /* ------------------------------------------------------------------- api -- */

    function isPromptLike(prompt) {
      return Boolean(prompt) && typeof prompt === 'object' && typeof prompt.id === 'string' && typeof prompt.body === 'string'
    }

    function badResponseError() {
      const error = new Error('Unexpected response from Prompt Library')
      error.name = 'PromptLibraryError'
      error.code = 'bad-response'
      error.status = 0
      return error
    }

    function createApi(options) {
      const opts = options || {}
      const baseURI = opts.baseURI
      const fetchImpl = opts.fetchImpl || function defaultFetch(url, init) { return fetch(url, init) }

      async function request(method, relative, body) {
        const headers = { Accept: 'application/json' }
        const init = { method, credentials: 'same-origin', cache: 'no-store', headers }
        if (body !== undefined) {
          headers['Content-Type'] = 'application/json'
          init.body = JSON.stringify(body)
        }
        let response
        try {
          response = await fetchImpl(apiUrl(relative, baseURI), init)
        } catch (cause) {
          const error = new Error(cause && cause.message ? cause.message : 'Network request failed')
          error.name = 'PromptLibraryError'
          error.code = 'network'
          error.status = 0
          error.cause = cause
          throw error
        }
        let payload = null
        try { payload = await response.json() } catch { payload = null }
        const failed = response.ok !== true || (payload !== null && payload && payload.ok === false)
        if (failed) {
          const message = payload && typeof payload.error === 'string' && payload.error !== ''
            ? payload.error
            : 'HTTP ' + String(response.status)
          const error = new Error(message)
          error.name = 'PromptLibraryError'
          error.status = response.status
          if (payload && typeof payload.code === 'string') error.code = payload.code
          if (payload && typeof payload.existingId === 'string') error.existingId = payload.existingId
          throw error
        }
        if (payload === null || typeof payload !== 'object') throw badResponseError()
        return payload
      }

      return {
        list: function list() { return request('GET', 'prompts') },
        createMessage: function createMessage(ids) {
          return request('POST', 'prompts', { sessionId: ids.sessionId, messageId: ids.messageId })
        },
        createBlock: function createBlock(input) {
          return request('POST', 'prompts', {
            sessionId: input.sessionId,
            block: { lang: input.lang, code: input.code },
          })
        },
        add: function add(body) {
          return request('POST', 'prompts', { body })
        },
        update: function update(id, changes) {
          const patch = typeof changes === 'string' ? { body: changes } : (changes || {})
          return request('PATCH', 'prompts/' + encodeURIComponent(id), patch)
        },
        remove: function remove(id) {
          return request('DELETE', 'prompts/' + encodeURIComponent(id))
        },
        regenerate: function regenerate(id) {
          return request('POST', 'prompts/' + encodeURIComponent(id) + '/title', {})
        },
      }
    }

    /* ---------------------------------------------------------------- select -- */

    function sortPrompts(list) {
      return (Array.isArray(list) ? list.slice() : []).filter(isPromptLike).sort((a, b) => {
        const ac = Number.isFinite(a.createdAt) ? a.createdAt : 0
        const bc = Number.isFinite(b.createdAt) ? b.createdAt : 0
        if (bc !== ac) return bc - ac
        return a.id < b.id ? -1 : a.id > b.id ? 1 : 0
      })
    }

    function upsertPrompt(list, prompt) {
      if (!isPromptLike(prompt)) return Array.isArray(list) ? list.slice() : []
      const source = Array.isArray(list) ? list : []
      const index = source.findIndex((item) => item && item.id === prompt.id)
      const next = index === -1 ? source.concat([prompt]) : source.map((item, i) => (i === index ? prompt : item))
      return sortPrompts(next)
    }

    function removePrompt(list, id) {
      return (Array.isArray(list) ? list : []).filter((item) => !(item && item.id === id))
    }

    function findSavedMessage(prompts, sessionId, messageId) {
      if (!Array.isArray(prompts) || typeof sessionId !== 'string' || typeof messageId !== 'string') return null
      for (const prompt of prompts) {
        const source = prompt && prompt.source
        if (source && source.kind === 'message' && source.sessionId === sessionId && source.messageId === messageId) return prompt
      }
      return null
    }

    function hasSavedMessage(prompts, sessionId, messageId) {
      return findSavedMessage(prompts, sessionId, messageId) !== null
    }

    function findSavedBlock(prompts, sessionId, code) {
      if (!Array.isArray(prompts) || typeof sessionId !== 'string') return null
      const normalized = normalizeNewlines(code)
      for (const prompt of prompts) {
        const source = prompt && prompt.source
        if (source && source.kind === 'block' && source.sessionId === sessionId && prompt.body === normalized) return prompt
      }
      return null
    }

    function hasSavedBlock(prompts, sessionId, code) {
      return findSavedBlock(prompts, sessionId, code) !== null
    }

    function matchesQuery(prompt, query) {
      const needle = String(query === undefined || query === null ? '' : query).trim().toLowerCase()
      if (needle === '') return true
      if (!prompt || typeof prompt !== 'object') return false
      const source = prompt.source && typeof prompt.source === 'object' ? prompt.source : {}
      const fields = [prompt.title, prompt.body, source.sessionId, source.messageId]
      for (const field of fields) {
        if (typeof field === 'string' && field.toLowerCase().indexOf(needle) !== -1) return true
      }
      return false
    }

    function filterPrompts(prompts, query) {
      const list = Array.isArray(prompts) ? prompts : []
      const needle = String(query === undefined || query === null ? '' : query).trim()
      if (needle === '') return list.slice()
      return list.filter((prompt) => matchesQuery(prompt, needle))
    }

    function messageKey(sessionId, messageId) {
      return 'm:' + String(sessionId === undefined || sessionId === null ? '' : sessionId) + ':' + String(messageId === undefined || messageId === null ? '' : messageId)
    }

    function blockKey(sessionId, normalizedCode) {
      return 'b:' + String(sessionId === undefined || sessionId === null ? '' : sessionId) + ':' + normalizeNewlines(normalizedCode)
    }

    function addKey(normalizedBody) {
      return 'add:' + normalizeNewlines(normalizedBody)
    }

    function normalizeSavedAs(value, fallback) {
      return value === 'prompt' || value === 'full-reply' ? value : fallback
    }

    function withoutSavedAs(prompt) {
      if (!prompt || typeof prompt !== 'object' || !Object.prototype.hasOwnProperty.call(prompt, 'savedAs')) return prompt
      const record = { ...prompt }
      delete record.savedAs
      return record
    }

    /** Mirror the host's single-line normalization for title drafts. */
    function normalizeManualTitle(title) {
      return String(title === undefined || title === null ? '' : title)
        .replace(/[\s\u0000-\u001f\u007f]+/gu, ' ')
        .trim()
    }

    /* ----------------------------------------------------------------- store -- */

    function isCorruptError(error) {
      return Boolean(error && error.code === STORE_CORRUPT)
    }

    function normalizeLimits(raw, prev) {
      const base = prev && typeof prev === 'object' ? prev : DEFAULT_LIMITS
      const out = { ...DEFAULT_LIMITS }
      const keys = ['maxPrompts', 'maxBodyChars', 'maxTitleChars']
      for (const key of keys) {
        const fromRaw = raw && Number.isFinite(Number(raw[key])) ? Number(raw[key]) : NaN
        const fromBase = Number.isFinite(Number(base[key])) ? Number(base[key]) : DEFAULT_LIMITS[key]
        out[key] = Number.isFinite(fromRaw) ? fromRaw : fromBase
      }
      return out
    }

    function omitKey(map, key) {
      if (!map || !Object.prototype.hasOwnProperty.call(map, key)) return map || {}
      const next = { ...map }
      delete next[key]
      return next
    }

    function hasPendingTitle(list) {
      return Array.isArray(list) && list.some((prompt) => prompt && prompt.titleState === 'pending')
    }

    function createPromptStore(options) {
      const opts = options || {}
      const api = opts.api || createApi(opts)
      const pollIntervalMs = Number.isFinite(opts.pollIntervalMs) && opts.pollIntervalMs > 0 ? opts.pollIntervalMs : POLL_INTERVAL_MS
      const setT = opts.setTimeoutImpl || function defaultSetT(fn, ms) { return unrefTimer(setTimeout(fn, ms)) }
      const clearT = opts.clearTimeoutImpl || function defaultClearT(timer) { clearTimeout(timer) }
      const listeners = new Set()
      let state = {
        status: 'idle',
        prompts: [],
        limits: { ...DEFAULT_LIMITS },
        count: 0,
        error: null,
        code: null,
        corrupt: false,
        refreshing: false,
        pendingKeys: {},
      }
      let started = false
      let disposed = false
      let loadPromise = null
      let pollTimer = null
      const inflight = new Map()

      function emit() {
        for (const listener of Array.from(listeners)) {
          try { listener() } catch { /* a broken subscriber must not strand the rest */ }
        }
      }

      function patch(next) {
        state = { ...state, ...next }
        emit()
      }

      function clearPoll() {
        if (pollTimer !== null) {
          try { clearT(pollTimer) } catch { /* ignore */ }
          pollTimer = null
        }
      }

      function reconcilePolling() {
        if (disposed || state.corrupt || !hasPendingTitle(state.prompts)) { clearPoll(); return }
        if (pollTimer !== null || loadPromise !== null) return
        pollTimer = setT(function onPollTick() {
          pollTimer = null
          if (disposed || state.corrupt || !hasPendingTitle(state.prompts)) return
          void load({ silent: true })
        }, pollIntervalMs)
      }

      function corruptPatch(error) {
        if (!isCorruptError(error)) return {}
        clearPoll()
        return {
          status: 'error',
          corrupt: true,
          error: error && error.message ? error.message : 'Prompt Library storage is damaged',
          code: STORE_CORRUPT,
          refreshing: false,
        }
      }

      function load(loadOptions) {
        const silent = Boolean(loadOptions && loadOptions.silent === true)
        if (disposed) return Promise.resolve(state)
        if (loadPromise !== null) return loadPromise
        if (!started) started = true
        if (!silent) {
          if (state.status === 'ready') patch({ refreshing: true })
          else patch({ status: 'loading', refreshing: true })
        } else if (state.status === 'ready') {
          patch({ refreshing: true })
        }
        loadPromise = (async function runLoad() {
          try {
            const payload = await api.list()
            const prompts = sortPrompts((payload && Array.isArray(payload.prompts) ? payload.prompts : []).map(withoutSavedAs))
            state = {
              ...state,
              status: 'ready',
              prompts,
              count: prompts.length,
              limits: normalizeLimits(payload && payload.limits, state.limits),
              error: null,
              code: null,
              corrupt: false,
              refreshing: false,
            }
            emit()
          } catch (error) {
            const corrupt = isCorruptError(error)
            if (corrupt) {
              clearPoll()
              state = {
                ...state,
                status: 'error',
                corrupt: true,
                error: error && error.message ? error.message : 'Prompt Library storage is damaged',
                code: STORE_CORRUPT,
                refreshing: false,
              }
              emit()
            } else if (!silent || state.status === 'idle' || state.status === 'loading') {
              state = {
                ...state,
                status: 'error',
                error: error && error.message ? error.message : 'Request failed',
                code: error && typeof error.code === 'string' ? error.code : null,
                refreshing: false,
              }
              emit()
            } else if (state.refreshing) {
              state = { ...state, refreshing: false }
              emit()
            }
          } finally {
            loadPromise = null
            reconcilePolling()
          }
          return state
        })()
        return loadPromise
      }

      function refresh(refreshOptions) {
        return load({ silent: Boolean(refreshOptions && refreshOptions.silent === true) })
      }

      function subscribe(listener) {
        if (typeof listener !== 'function') return function noop() {}
        listeners.add(listener)
        if (!started && !disposed) {
          started = true
          void load()
        }
        return function unsubscribe() { listeners.delete(listener) }
      }

      function trackOp(key, run, onSuccess) {
        if (inflight.has(key)) return inflight.get(key)
        state = { ...state, pendingKeys: { ...state.pendingKeys, [key]: true } }
        emit()
        const promise = (async function runTracked() {
          try {
            const payload = await run()
            const result = onSuccess(payload)
            state = { ...state, pendingKeys: omitKey(state.pendingKeys, key) }
            emit()
            reconcilePolling()
            return result
          } catch (error) {
            state = { ...state, pendingKeys: omitKey(state.pendingKeys, key), ...corruptPatch(error) }
            emit()
            reconcilePolling()
            throw error
          } finally {
            inflight.delete(key)
          }
        })()
        inflight.set(key, promise)
        return promise
      }

      function applyPrompt(prompt) {
        const next = upsertPrompt(state.prompts, withoutSavedAs(prompt))
        state = { ...state, prompts: next, count: next.length }
        return next
      }

      function saveMessage(sessionId, messageId) {
        const existing = findSavedMessage(state.prompts, sessionId, messageId)
        if (existing) {
          reconcilePolling()
          return Promise.resolve({
            ok: true,
            prompt: withoutSavedAs(existing),
            created: false,
            deduped: true,
            alreadySaved: true,
            savedAs: 'full-reply',
          })
        }
        const key = messageKey(sessionId, messageId)
        return trackOp(key, function run() {
          return api.createMessage({ sessionId, messageId })
        }, function onSaved(payload) {
          const raw = payload && payload.prompt
          if (!isPromptLike(raw)) throw badResponseError()
          const prompt = withoutSavedAs(raw)
          applyPrompt(prompt)
          return {
            ok: true,
            prompt,
            created: payload.created === true,
            deduped: payload.deduped === true,
            savedAs: normalizeSavedAs(payload.savedAs, 'full-reply'),
          }
        })
      }

      function saveBlock(sessionId, lang, code) {
        const normalized = normalizeNewlines(code)
        const existing = findSavedBlock(state.prompts, sessionId, normalized)
        if (existing) {
          reconcilePolling()
          return Promise.resolve({
            ok: true,
            prompt: withoutSavedAs(existing),
            created: false,
            deduped: true,
            alreadySaved: true,
            savedAs: 'prompt',
          })
        }
        const key = blockKey(sessionId, normalized)
        const blockLang = typeof lang === 'string' && lang.trim() !== '' ? lang : 'prompt'
        return trackOp(key, function run() {
          return api.createBlock({ sessionId, lang: blockLang, code: typeof code === 'string' ? code : '' })
        }, function onSaved(payload) {
          const raw = payload && payload.prompt
          if (!isPromptLike(raw)) throw badResponseError()
          const prompt = withoutSavedAs(raw)
          applyPrompt(prompt)
          return {
            ok: true,
            prompt,
            created: payload.created === true,
            deduped: payload.deduped === true,
            savedAs: normalizeSavedAs(payload.savedAs, 'prompt'),
          }
        })
      }

      function addPrompt(body) {
        const rawBody = typeof body === 'string' ? body : (body === undefined || body === null ? '' : String(body))
        const normalized = normalizeNewlines(rawBody)
        const key = addKey(normalized)
        return trackOp(key, function run() {
          return api.add(rawBody)
        }, function onSaved(payload) {
          const raw = payload && payload.prompt
          if (!isPromptLike(raw)) throw badResponseError()
          const prompt = withoutSavedAs(raw)
          applyPrompt(prompt)
          return {
            ok: true,
            prompt,
            created: payload.created === true,
            deduped: payload.deduped === true,
            savedAs: 'prompt',
          }
        })
      }

      function editPrompt(id, changes) {
        const patch = typeof changes === 'string' ? { body: changes } : (changes || {})
        return trackOp('edit:' + id, function run() {
          return api.update(id, patch)
        }, function onSaved(payload) {
          const raw = payload && payload.prompt
          if (!isPromptLike(raw)) throw badResponseError()
          const prompt = withoutSavedAs(raw)
          applyPrompt(prompt)
          return prompt
        })
      }

      function regenerateTitle(id) {
        return trackOp('title:' + id, function run() {
          return api.regenerate(id)
        }, function onSaved(payload) {
          const raw = payload && payload.prompt
          if (!isPromptLike(raw)) throw badResponseError()
          const prompt = withoutSavedAs(raw)
          applyPrompt(prompt)
          return prompt
        })
      }

      function deletePrompt(id) {
        return trackOp('delete:' + id, function run() {
          return api.remove(id)
        }, function onDeleted(payload) {
          const next = removePrompt(state.prompts, id)
          state = { ...state, prompts: next, count: next.length }
          return { ok: true, id: payload && typeof payload.id === 'string' ? payload.id : id }
        })
      }

      function dispose() {
        disposed = true
        clearPoll()
        listeners.clear()
      }

      return {
        getState: function getState() { return state },
        subscribe,
        isStarted: function isStarted() { return started },
        load,
        refresh,
        saveMessage,
        saveBlock,
        addPrompt,
        editPrompt,
        regenerateTitle,
        deletePrompt,
        dispose,
      }
    }

    let sharedStore = null

    function getSharedStore() {
      if (sharedStore === null) sharedStore = createPromptStore({})
      return sharedStore
    }

    function disposeSharedStore(expected) {
      if (sharedStore === null) return
      if (expected !== undefined && sharedStore !== expected) return
      try { sharedStore.dispose() } catch { /* ignore */ }
      sharedStore = null
    }

    /* ------------------------------------------------------------- error text -- */

    function saveErrorText(error, t) {
      const code = error && error.code
      if (code === 'message-not-found') return t('save.messageGone')
      if (code === 'empty-message') return t('save.emptyMessage')
      if (code === 'empty-body') return t('save.emptyBody')
      if (code === 'body-too-long') return t('save.tooLong')
      if (code === 'limit-reached') return t('save.limitReached')
      if (code === STORE_CORRUPT) return t('save.corrupt')
      if (code === 'duplicate') return t('save.duplicate')
      if (code === 'network') return t('save.offline')
      if (code === 'invalid-block') return t('save.failed')
      return t('save.failed')
    }

    function actionErrorText(error, t, fallbackKey, params) {
      const code = error && error.code
      if (code === 'duplicate') return t('tabUi.duplicate')
      if (code === 'empty-body') return t('tabUi.blank')
      if (code === 'body-too-long') return t('tabUi.tooLong', params || {})
      if (code === 'empty-title') return t('tabUi.titleBlank')
      if (code === 'title-too-long') return t('tabUi.titleTooLong', params || {})
      if (code === 'prompt-not-found') return t('tabUi.notFound')
      if (code === STORE_CORRUPT) return t('tabUi.corruptBody')
      if (code === 'limit-reached') return t('tabUi.limitReached')
      if (code === 'network') return t('tabUi.offline')
      return t(fallbackKey)
    }

    /* --------------------------------------------------------------- insertion -- */

    async function copyToClipboard(text, clipboard) {
      try {
        if (!clipboard || typeof clipboard.writeText !== 'function') return { ok: false, method: null, error: 'clipboard' }
        await clipboard.writeText(text)
        return { ok: true, method: 'clipboard' }
      } catch {
        return { ok: false, method: null, error: 'clipboard' }
      }
    }

    /**
     * Insert prompt text into the composer at the retained caret without ever
     * submitting: actions face first, scoped insert-text event second, clipboard last.
     */
    async function insertPrompt(clientCtxArg, sessionId, body, env) {
      const ctx = clientCtxArg || null
      const environment = env || {}
      const text = String(body === undefined || body === null ? '' : body)
      const clipboard = environment.clipboard !== undefined
        ? environment.clipboard
        : (typeof navigator !== 'undefined' && navigator ? navigator.clipboard : undefined)
      let span = null
      if (ctx) {
        let scope = null
        let input = null
        try {
          if (ctx.sessions && typeof ctx.sessions.scope === 'function') scope = ctx.sessions.scope(sessionId)
        } catch { scope = null }
        if (scope) {
          try {
            if (ctx.conversation && ctx.conversation.input && typeof ctx.conversation.input.for === 'function') {
              input = ctx.conversation.input.for(scope)
            }
          } catch { input = null }
          if (input && input.actions && typeof input.actions.captureInsertion === 'function' && typeof input.actions.insertText === 'function') {
            let captured = null
            try { captured = input.actions.captureInsertion() } catch { captured = null }
            if (captured !== null && captured !== undefined) {
              let applied = false
              try { applied = input.actions.insertText(text, captured) === true } catch { applied = false }
              span = captured
              if (applied) {
                try { if (typeof input.focus === 'function') input.focus() } catch { /* focus is best effort */ }
                return { ok: true, method: 'composer' }
              }
            }
          }
          if (span === null && input && input.state && typeof input.state.getSnapshot === 'function') {
            try {
              const snap = input.state.getSnapshot()
              if (snap && typeof snap.draft === 'string' && Number.isFinite(snap.draftRev)) {
                span = { start: snap.draft.length, end: snap.draft.length, draftRev: snap.draftRev }
              }
            } catch { span = null }
          }
          try {
            if (typeof scope.bail === 'function') {
              const request = span === null ? { text, span: undefined } : { text, span }
              const applied = scope.bail('slash/input-insert-text', request) === true
              if (applied) {
                try { if (input && typeof input.focus === 'function') input.focus() } catch { /* focus is best effort */ }
                return { ok: true, method: 'command' }
              }
            }
          } catch { /* fall through to clipboard */ }
        }
      }
      return copyToClipboard(text, clipboard)
    }

    /* ------------------------------------------------------------- icon glyphs -- */

    // Supplied bookmark + two-sparkle mark. The source coordinates are not a
    // fixed canvas: with the 2px bookmark stroke the artwork spans x 3..21 and
    // y 1..23. This square viewBox centres those bounds with 0.5 units of room
    // on every side, so every instance scales the complete mark without clipping.
    const BOOKMARK_VIEW_BOX = '0.5 0.5 23 23'
    const BOOKMARK_PATH = 'M20 12L20 20.9983C20 21.7895 19.1248 22.2673 18.4592 21.8395L12.8111 18.8514C12.317 18.5338 11.683 18.5338 11.1889 18.8514L5.5408 21.8395C4.8752 22.2673 4 21.7895 4 20.9983L4 5C4 3.3431 5.3431 2 7 2L10 2'
    const BOOKMARK_SPARKLES_PATH = 'M17.5492 1.3739L18.1373 2.8648C18.3173 3.3213 18.6787 3.6827 19.1352 3.8627L20.6261 4.4508C20.8518 4.5397 21 4.7576 21 5C21 5.2424 20.8518 5.4603 20.6261 5.5492L19.1352 6.1373C18.6787 6.3173 18.3173 6.6787 18.1373 7.1352L17.5492 8.6261C17.4603 8.8518 17.2424 9 17 9C16.7576 9 16.5397 8.8518 16.4508 8.6261L15.8627 7.1352C15.6827 6.6787 15.3213 6.3173 14.8648 6.1373L13.3739 5.5492C13.1482 5.4603 13 5.2424 13 5C13 4.7576 13.1482 4.5397 13.3739 4.4508L14.8648 3.8627C15.3213 3.6827 15.6827 3.3213 15.8627 2.8648L16.4508 1.3739C16.5397 1.1482 16.7576 1 17 1C17.2424 1 17.4603 1.1482 17.5492 1.3739ZM10.3433 8.7337L10.7108 9.6655C10.8233 9.9508 11.0492 10.1767 11.3345 10.2892L12.2663 10.6567C12.4074 10.7123 12.5 10.8485 12.5 11C12.5 11.1515 12.4074 11.2877 12.2663 11.3433L11.3345 11.7108C11.0492 11.8233 10.8233 12.0492 10.7108 12.3345L10.3433 13.2663C10.2877 13.4074 10.1515 13.5 10 13.5C9.8485 13.5 9.7123 13.4074 9.6567 13.2663L9.2892 12.3345C9.1767 12.0492 8.9508 11.8233 8.6655 11.7108L7.7337 11.3433C7.5926 11.2877 7.5 11.1515 7.5 11C7.5 10.8485 7.5926 10.7123 7.7337 10.6567L8.6655 10.2892C8.9508 10.1767 9.1767 9.9508 9.2892 9.6655L9.6567 8.7337C9.7123 8.5926 9.8485 8.5 10 8.5C10.1515 8.5 10.2877 8.5926 10.3433 8.7337Z'

    function BookmarkSparkleIcon(props) {
      const saved = props.saved === true
      const busy = props.busy === true
      const size = props.size || 16
      const cls = 'pl-icon pl-brand-mark' + (saved ? ' is-saved' : '') + (busy ? ' is-busy' : '') + (props.className ? ' ' + props.className : '')
      const svgProps = {
        className: cls,
        viewBox: BOOKMARK_VIEW_BOX,
        width: size,
        height: size,
        'aria-hidden': 'true',
        focusable: 'false',
      }
      return h('svg', svgProps,
        h('path', {
          className: 'pl-bookmark-outline', d: BOOKMARK_PATH, fill: 'none', stroke: 'currentColor',
          strokeWidth: 2, strokeLinecap: 'round', strokeLinejoin: 'round',
        }),
        h('path', {
          className: 'pl-bookmark-sparkles', d: BOOKMARK_SPARKLES_PATH, fill: 'currentColor', stroke: 'none',
        }))
    }

    function RefreshGlyph() {
      return h('svg', {
        className: 'pl-refresh-glyph', viewBox: '0 0 20 20', width: 15, height: 15,
        'aria-hidden': 'true', focusable: 'false',
      },
        h('path', {
          d: 'M16.1 10a6.1 6.1 0 1 1-1.79-4.31', fill: 'none', stroke: 'currentColor',
          strokeWidth: 1.5, strokeLinecap: 'round',
        }),
        h('path', {
          d: 'M16.2 3.5v3.6h-3.6', fill: 'none', stroke: 'currentColor',
          strokeWidth: 1.5, strokeLinecap: 'round', strokeLinejoin: 'round',
        }))
    }

    function WarnGlyph() {
      return h('svg', {
        className: 'pl-warn-glyph', viewBox: '0 0 20 20', width: 15, height: 15,
        'aria-hidden': 'true', focusable: 'false',
      },
        h('circle', { cx: 10, cy: 10, r: 7.2, fill: 'none', stroke: 'currentColor', strokeWidth: 1.4 }),
        h('path', { d: 'M10 6.1v4.7', fill: 'none', stroke: 'currentColor', strokeWidth: 1.6, strokeLinecap: 'round' }),
        h('circle', { cx: 10, cy: 13.6, r: 0.95, fill: 'currentColor' }))
    }

    /* --------------------------------------------------------------- store hook -- */

    function useStoreState(store) {
      const [snapshot, setSnapshot] = useState(function initial() { return store.getState() })
      useEffect(function subscribeStore() {
        let active = true
        const sync = function sync() { if (active) setSnapshot(store.getState()) }
        sync()
        const off = store.subscribe(sync)
        return function cleanup() {
          active = false
          if (typeof off === 'function') off()
        }
      }, [store])
      return snapshot
    }

    /* ----------------------------------------------------------- save action -- */

    function SavePromptAction(props) {
      const t = typeof props.t === 'function' ? props.t : defaultT
      const store = props.store || getSharedStore()
      const sessionId = props.sessionId
      const messageId = props.messageId
      const state = useStoreState(store)
      const [busyLocal, setBusyLocal] = useState(false)
      const [toast, setToast] = useState(null)
      const [savedAs, setSavedAs] = useState(null)
      const toastTimer = useRef(null)

      useEffect(function toastCleanup() {
        return function cleanup() {
          if (toastTimer.current !== null) {
            try { clearTimeout(toastTimer.current) } catch { /* ignore */ }
            toastTimer.current = null
          }
        }
      }, [])

      const prompts = state && Array.isArray(state.prompts) ? state.prompts : []
      const saved = useMemo(function memoSaved() {
        return findSavedMessage(prompts, sessionId, messageId) !== null
      }, [prompts, sessionId, messageId])
      const corrupt = Boolean(state && state.corrupt === true)
      const key = messageKey(sessionId, messageId)
      const pendingKeys = state && state.pendingKeys ? state.pendingKeys : null
      const busy = busyLocal || Boolean(pendingKeys && pendingKeys[key])

      const showToast = useCallback(function showToast(text, kind, savedAsValue) {
        if (toastTimer.current !== null) {
          try { clearTimeout(toastTimer.current) } catch { /* ignore */ }
        }
        setToast({ text, kind, savedAs: savedAsValue || null })
        const timer = unrefTimer(setTimeout(function clearToast() {
          toastTimer.current = null
          setToast(null)
        }, TOAST_MS))
        toastTimer.current = timer
      }, [])

      const onClick = useCallback(function onClick(event) {
        if (event && typeof event.stopPropagation === 'function') event.stopPropagation()
        if (saved || busy) return
        if (corrupt) { showToast(t('save.corrupt'), 'error'); return }
        if (sessionId === undefined || sessionId === null || sessionId === '' || messageId === undefined || messageId === null || messageId === '') {
          showToast(t('save.failed'), 'error')
          return
        }
        setBusyLocal(true)
        void (async function runSave() {
          try {
            const result = await store.saveMessage(sessionId, messageId)
            const kind = result && result.savedAs === 'prompt' ? 'prompt' : 'full-reply'
            setSavedAs(kind)
            showToast(t(kind === 'prompt' ? 'save.savedPromptToast' : 'save.savedFullReplyToast'), 'success', kind)
          } catch (error) {
            showToast(saveErrorText(error, t), 'error')
          } finally {
            setBusyLocal(false)
          }
        })()
      }, [saved, busy, corrupt, sessionId, messageId, store, t, showToast])

      const label = saved ? t('save.saved') : (busy ? t('save.saving') : t('save.tooltip'))
      return h('span', { className: 'pl-action-wrap' },
        h('button', {
          type: 'button',
          className: 'pl-action' + (saved ? ' is-saved' : '') + (busy ? ' is-busy' : ''),
          'data-pl-save-button': '1',
          'data-pl-saved': saved ? '1' : '0',
          'data-pl-saved-as': savedAs || undefined,
          'data-pl-busy': busy ? '1' : '0',
          'data-pl-message-id': String(messageId === undefined || messageId === null ? '' : messageId),
          'aria-label': label,
          title: label,
          'aria-disabled': saved || corrupt ? 'true' : undefined,
          'aria-busy': busy ? 'true' : undefined,
          'data-action-ongoing': busy ? '' : undefined,
          onClick,
        }, h(BookmarkSparkleIcon, { saved, busy })),
        toast
          ? h('span', {
              className: 'pl-action-toast' + (toast.kind === 'error' ? ' is-error' : ''),
              role: 'status',
              'aria-live': toast.kind === 'error' ? 'assertive' : 'polite',
              'data-pl-toast': '1',
              'data-pl-toast-kind': toast.kind || 'info',
              'data-pl-saved-as': toast.savedAs || undefined,
              title: toast.text,
            }, toast.text)
          : null)
    }

    /* ------------------------------------------------------------ fence layer -- */

    function PromptFenceLayer(props) {
      const t = typeof props.t === 'function' ? props.t : defaultT
      const store = props.store || getSharedStore()
      const sessionId = props.sessionId
      const code = typeof props.code === 'string' ? props.code : ''
      const streaming = props.streaming === true
      const normalized = normalizeNewlines(code)
      const hidden = streaming || normalized.trim() === ''
      const state = useStoreState(store)
      const [busyLocal, setBusyLocal] = useState(false)
      const [toast, setToast] = useState(null)
      const timerRef = useRef(null)

      useEffect(function toastCleanup() {
        return function cleanup() {
          if (timerRef.current !== null) {
            try { clearTimeout(timerRef.current) } catch { /* ignore */ }
            timerRef.current = null
          }
        }
      }, [])

      const prompts = state && Array.isArray(state.prompts) ? state.prompts : []
      const saved = useMemo(function memoSaved() {
        return !hidden && findSavedBlock(prompts, sessionId, normalized) !== null
      }, [hidden, prompts, sessionId, normalized])
      const corrupt = Boolean(state && state.corrupt === true)
      const key = blockKey(sessionId, normalized)
      const pendingKeys = state && state.pendingKeys ? state.pendingKeys : null
      const busy = busyLocal || Boolean(pendingKeys && pendingKeys[key])

      const showToast = useCallback(function showToast(text, kind) {
        if (timerRef.current !== null) {
          try { clearTimeout(timerRef.current) } catch { /* ignore */ }
        }
        setToast({ text, kind })
        const timer = unrefTimer(setTimeout(function clearToast() {
          timerRef.current = null
          setToast(null)
        }, TOAST_MS))
        timerRef.current = timer
      }, [])

      const onSave = useCallback(function onSave(event) {
        if (event && typeof event.stopPropagation === 'function') event.stopPropagation()
        if (saved || busy) return
        if (corrupt) { showToast(t('save.corrupt'), 'error'); return }
        if (sessionId === undefined || sessionId === null || sessionId === '') {
          showToast(t('save.failed'), 'error')
          return
        }
        setBusyLocal(true)
        void (async function runSave() {
          try {
            await store.saveBlock(sessionId, 'prompt', code)
            showToast(t('save.savedToast'), 'success')
          } catch (error) {
            showToast(saveErrorText(error, t), 'error')
          } finally {
            setBusyLocal(false)
          }
        })()
      }, [saved, busy, corrupt, sessionId, code, store, t, showToast])

      if (hidden) return props.children

      const label = saved ? t('save.saved') : (busy ? t('save.saving') : t('save.tooltip'))
      const aria = saved ? t('save.saved') : (busy ? t('save.saving') : t('save.fenceTooltip'))
      const tooltip = saved ? t('save.saved') : (busy ? t('save.saving') : t('save.tooltip'))
      return h('div', { className: 'pl-fence', 'data-pl-fence': 'prompt' },
        h('div', { className: 'pl-fence-body' }, props.children),
        h('div', { className: 'pl-fence-bar' },
          toast
            ? h('span', {
                className: 'pl-fence-toast' + (toast.kind === 'error' ? ' is-error' : ''),
                role: 'status',
                'aria-live': toast.kind === 'error' ? 'assertive' : 'polite',
                'data-pl-toast': '1',
                'data-pl-toast-kind': toast.kind || 'info',
                title: toast.text,
              }, toast.text)
            : null,
          h('button', {
            type: 'button',
            className: 'pl-pill' + (saved ? ' is-saved' : '') + (busy ? ' is-busy' : ''),
            'data-pl-fence-save': '1',
            'data-pl-fence-saved': saved ? '1' : '0',
            'data-pl-fence-busy': busy ? '1' : '0',
            'aria-label': aria,
            title: tooltip,
            'aria-disabled': saved || corrupt ? 'true' : undefined,
            'aria-busy': busy ? 'true' : undefined,
            onClick: onSave,
          },
            h(BookmarkSparkleIcon, { saved, busy, size: 14 }),
            h('span', { className: 'pl-pill-label' }, label))))
    }

    /* -------------------------------------------------------------- tab helpers -- */

    function readTabVisible(useTabInfo) {
      if (typeof useTabInfo !== 'function') return true
      try {
        const info = useTabInfo()
        if (!info || !info.tab) return true
        return info.tab.visible !== false
      } catch {
        return true
      }
    }

    function isPendingKey(state, key) {
      return Boolean(state && state.pendingKeys && state.pendingKeys[key])
    }

    function renderPromptMeta(prompt, t) {
      const created = Number.isFinite(prompt.createdAt) ? prompt.createdAt : (Number.isFinite(prompt.updatedAt) ? prompt.updatedAt : null)
      const source = prompt.source && typeof prompt.source === 'object' ? prompt.source : null
      const sourceSession = source && typeof source.sessionId === 'string' && source.sessionId !== '' ? source.sessionId : null
      const kind = source && (source.kind === 'message' || source.kind === 'block') ? source.kind : null

      const timeEl = created !== null
        ? h('time', { className: 'pl-time', dateTime: isoTime(created) }, formatTimestamp(created))
        : null

      let sourceEl = null
      if (sourceSession !== null) {
        const fullTitle = source && typeof source.messageId === 'string' && source.messageId !== ''
          ? sourceSession + ' · ' + source.messageId
          : sourceSession
        sourceEl = h('span', { className: 'pl-source', title: fullTitle },
          t('tabUi.fromSession', { session: shortSessionId(sourceSession) }))
      } else if (source && source.kind === 'block') {
        sourceEl = h('span', { className: 'pl-source' }, t('tabUi.fromBlock'))
      }

      let kindEl = null
      if (kind === 'block') kindEl = h('span', { className: 'pl-kind' }, t('tabUi.sourceBlock'))
      else if (kind === 'message') kindEl = h('span', { className: 'pl-kind' }, t('tabUi.sourceMessage'))

      return h('div', { className: 'pl-meta' }, timeEl, sourceEl, kindEl)
    }

    /* ----------------------------------------------------------- shared panel -- */

    function PromptLibraryPanel(props) {
      const t = typeof props.t === 'function' ? props.t : defaultT
      const store = props.store || getSharedStore()
      const sessionId = props.sessionId
      const variant = props.variant === 'dialog' ? 'dialog' : 'tab'
      const visible = props.visible !== undefined ? props.visible === true : true
      const onInserted = typeof props.onInserted === 'function' ? props.onInserted : null
      const state = useStoreState(store)

      const [query, setQuery] = useState('')
      const [adding, setAdding] = useState(false)
      const [addDraft, setAddDraft] = useState('')
      const [addError, setAddError] = useState(null)
      const [savingAdd, setSavingAdd] = useState(false)
      const [editingId, setEditingId] = useState(null)
      const [draft, setDraft] = useState('')
      const [titleDraft, setTitleDraft] = useState('')
      const [editError, setEditError] = useState(null)
      const [savingEdit, setSavingEdit] = useState(false)
      const [confirmId, setConfirmId] = useState(null)
      const [status, setStatus] = useState(null)
      const ownSearchRef = useRef(null)
      const searchRef = props.searchRef || ownSearchRef
      const addBodyRef = useRef(null)
      const statusTimer = useRef(null)

      const focusSearchIfDialog = useCallback(function focusSearchIfDialog() {
        if (variant !== 'dialog') return
        const node = searchRef.current
        if (node && typeof node.focus === 'function') {
          try { node.focus() } catch { /* focus is best effort */ }
        }
      }, [variant, searchRef])

      const prompts = state && Array.isArray(state.prompts) ? state.prompts : []
      const limits = state && state.limits && typeof state.limits === 'object' ? state.limits : DEFAULT_LIMITS
      const maxBodyChars = Number.isFinite(limits.maxBodyChars) ? limits.maxBodyChars : DEFAULT_LIMITS.maxBodyChars
      const maxTitleChars = Number.isFinite(limits.maxTitleChars) ? limits.maxTitleChars : DEFAULT_LIMITS.maxTitleChars
      const corrupt = Boolean(state && state.corrupt === true)
      const statusName = state && state.status ? state.status : 'idle'
      const storeError = state && state.error ? String(state.error) : null
      const refreshing = Boolean(state && state.refreshing === true)
      const trimmedQuery = query.trim()
      const filtered = useMemo(function memoFiltered() {
        return filterPrompts(prompts, query)
      }, [prompts, query])
      const total = prompts.length
      const countText = trimmedQuery !== '' ? String(filtered.length) + ' / ' + String(total) : String(total)
      const addChars = countChars(addDraft)
      const addOverLimit = addChars > maxBodyChars

      useEffect(function statusCleanup() {
        return function cleanup() {
          if (statusTimer.current !== null) {
            try { clearTimeout(statusTimer.current) } catch { /* ignore */ }
            statusTimer.current = null
          }
        }
      }, [])

      useEffect(function focusAddBody() {
        if (!adding) return
        const node = addBodyRef.current
        if (node && typeof node.focus === 'function') {
          try { node.focus() } catch { /* focus is best effort */ }
        }
      }, [adding])

      const showStatus = useCallback(function showStatus(text, tone) {
        if (statusTimer.current !== null) {
          try { clearTimeout(statusTimer.current) } catch { /* ignore */ }
        }
        const isError = tone === 'error'
        setStatus({ text, tone: isError ? 'error' : 'info' })
        const timer = unrefTimer(setTimeout(function clearStatus() {
          statusTimer.current = null
          setStatus(null)
        }, isError ? ERROR_STATUS_MS : STATUS_MS))
        statusTimer.current = timer
      }, [])

      // Opening (or re-showing) the tab quietly refreshes so titles made elsewhere land here.
      useEffect(function refreshOnVisible() {
        if (!visible) return undefined
        void store.refresh({ silent: true })
        return undefined
      }, [visible, store])

      // `/` focuses the search box while the tab is visible and no editable element owns the key.
      useEffect(function slashShortcut() {
        if (!visible || typeof window === 'undefined' || typeof window.addEventListener !== 'function') return undefined
        const onKeyDown = function onKeyDown(event) {
          if (!event || event.defaultPrevented || event.key !== '/') return
          if (event.ctrlKey || event.metaKey || event.altKey) return
          const target = event.target
          if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT' || target.isContentEditable === true)) return
          const input = searchRef.current
          if (!input || typeof input.focus !== 'function') return
          if (typeof event.preventDefault === 'function') event.preventDefault()
          try {
            input.focus()
            if (typeof input.select === 'function') input.select()
          } catch { /* focus is best effort */ }
        }
        window.addEventListener('keydown', onKeyDown)
        return function cleanup() {
          try { window.removeEventListener('keydown', onKeyDown) } catch { /* ignore */ }
        }
      }, [visible])

      useEffect(function exitOnCorrupt() {
        if (!corrupt) return
        setEditingId(null)
        setDraft('')
        setTitleDraft('')
        setEditError(null)
        setSavingEdit(false)
        setConfirmId(null)
      }, [corrupt])

      useEffect(function pruneStaleState() {
        if (editingId !== null && !prompts.some(function has(p) { return p && p.id === editingId })) {
          setEditingId(null)
          setDraft('')
          setTitleDraft('')
          setEditError(null)
          setSavingEdit(false)
        }
        if (confirmId !== null && !prompts.some(function has(p) { return p && p.id === confirmId })) {
          setConfirmId(null)
        }
      }, [prompts, editingId, confirmId])

      const onRefresh = useCallback(function onRefresh() {
        void store.refresh()
      }, [store])

      const clearSearch = useCallback(function clearSearch() {
        setQuery('')
        const input = searchRef.current
        if (input && typeof input.focus === 'function') {
          try { input.focus() } catch { /* ignore */ }
        }
      }, [])

      const onSearchChange = useCallback(function onSearchChange(event) {
        setQuery(event && event.target ? event.target.value : '')
      }, [])

      const onSearchKeyDown = useCallback(function onSearchKeyDown(event) {
        if (!event || event.key !== 'Escape') return
        if (query === '') return
        if (typeof event.preventDefault === 'function') event.preventDefault()
        if (typeof event.stopPropagation === 'function') event.stopPropagation()
        setQuery('')
        const target = event.currentTarget || event.target
        if (target && typeof target.blur === 'function') target.blur()
      }, [query])

      const beginAdd = useCallback(function beginAdd() {
        if (corrupt || adding) return
        if (editingId !== null) {
          setEditingId(null)
          setDraft('')
          setTitleDraft('')
          setEditError(null)
          setSavingEdit(false)
        }
        setConfirmId(null)
        setAdding(true)
        setAddError(null)
        setSavingAdd(false)
      }, [corrupt, adding, editingId])

      const cancelAdd = useCallback(function cancelAdd() {
        if (savingAdd) return
        setAdding(false)
        setAddDraft('')
        setAddError(null)
        setSavingAdd(false)
        focusSearchIfDialog()
      }, [savingAdd, focusSearchIfDialog])

      const saveAdd = useCallback(function saveAdd() {
        if (savingAdd || corrupt) return
        const value = addDraft
        const chars = countChars(value)
        if (value.trim() === '') {
          setAddError(t('tabUi.blank'))
          return
        }
        if (chars > maxBodyChars) {
          setAddError(t('tabUi.tooLong', { count: chars, max: maxBodyChars }))
          return
        }
        setSavingAdd(true)
        setAddError(null)
        void (async function runAdd() {
          try {
            await store.addPrompt(value)
            setSavingAdd(false)
            setAdding(false)
            setAddDraft('')
            setAddError(null)
            showStatus(t('tabUi.added'))
            focusSearchIfDialog()
          } catch (error) {
            setSavingAdd(false)
            setAddError(actionErrorText(error, t, 'tabUi.saveFailed', { count: chars, max: maxBodyChars }))
          }
        })()
      }, [savingAdd, corrupt, addDraft, maxBodyChars, store, t, showStatus, focusSearchIfDialog])

      const beginEdit = useCallback(function beginEdit(prompt) {
        if (corrupt) return
        setEditingId(prompt.id)
        setDraft(typeof prompt.body === 'string' ? prompt.body : '')
        setTitleDraft(typeof prompt.title === 'string' ? prompt.title : '')
        setEditError(null)
        setSavingEdit(false)
        setConfirmId(null)
      }, [corrupt])

      const cancelEdit = useCallback(function cancelEdit() {
        setEditingId(null)
        setDraft('')
        setTitleDraft('')
        setEditError(null)
        setSavingEdit(false)
        focusSearchIfDialog()
      }, [focusSearchIfDialog])

      const saveEdit = useCallback(function saveEdit(prompt) {
        if (savingEdit || corrupt) return
        const value = draft
        const chars = countChars(value)
        const nextTitle = normalizeManualTitle(titleDraft)
        const titleChars = countChars(nextTitle)
        if (value.trim() === '') { setEditError(t('tabUi.blank')); return }
        if (chars > maxBodyChars) { setEditError(t('tabUi.tooLong', { count: chars, max: maxBodyChars })); return }
        if (nextTitle === '') { setEditError(t('tabUi.titleBlank')); return }
        if (titleChars > maxTitleChars) { setEditError(t('tabUi.titleTooLong', { count: titleChars, max: maxTitleChars })); return }
        const bodyChanged = value !== prompt.body
        const titleChanged = nextTitle !== prompt.title
        if (!bodyChanged && !titleChanged) {
          setEditingId(null)
          setDraft('')
          setTitleDraft('')
          setEditError(null)
          showStatus(t('tabUi.editUnchanged'))
          return
        }
        const patch = {}
        if (bodyChanged) patch.body = value
        if (titleChanged) patch.title = nextTitle
        setSavingEdit(true)
        setEditError(null)
        void (async function runEdit() {
          try {
            const updated = await store.editPrompt(prompt.id, patch)
            setSavingEdit(false)
            setEditingId(null)
            setDraft('')
            setTitleDraft('')
            setEditError(null)
            if (updated && updated.titleState === 'pending') showStatus(t('tabUi.editSaved'))
            else if (titleChanged) showStatus(t('tabUi.editSavedTitle'))
            else showStatus(t('tabUi.editSavedBody'))
          } catch (error) {
            setSavingEdit(false)
            const code = error && error.code
            if (code === 'duplicate') setEditError(t('tabUi.duplicate'))
            else if (code === 'body-too-long') setEditError(t('tabUi.tooLong', { count: chars, max: maxBodyChars }))
            else if (code === 'empty-body') setEditError(t('tabUi.blank'))
            else if (code === 'title-too-long') setEditError(t('tabUi.titleTooLong', { count: countChars(normalizeManualTitle(titleDraft)), max: maxTitleChars }))
            else if (code === 'empty-title') setEditError(t('tabUi.titleBlank'))
            else if (code === 'prompt-not-found') {
              setEditingId(null)
              setDraft('')
              setTitleDraft('')
              showStatus(t('tabUi.notFound'), 'error')
            } else if (code === STORE_CORRUPT) {
              showStatus(t('tabUi.corruptBody'), 'error')
            } else {
              setEditError(actionErrorText(error, t, 'tabUi.saveFailed'))
            }
          }
        })()
      }, [savingEdit, corrupt, draft, titleDraft, maxBodyChars, maxTitleChars, store, t, showStatus])

      const regenerate = useCallback(function regenerate(prompt) {
        if (corrupt || prompt.titleState === 'pending') return
        if (isPendingKey(state, 'title:' + prompt.id)) return
        void (async function runRegenerate() {
          try {
            await store.regenerateTitle(prompt.id)
            showStatus(t('tabUi.namingStarted'))
          } catch (error) {
            showStatus(actionErrorText(error, t, 'tabUi.regenerateFailed'), 'error')
          }
        })()
      }, [corrupt, state, store, t, showStatus])

      const askDelete = useCallback(function askDelete(prompt) {
        if (corrupt) return
        if (editingId === prompt.id) cancelEdit()
        setConfirmId(prompt.id)
      }, [corrupt, editingId, cancelEdit])

      const confirmDelete = useCallback(function confirmDelete(prompt) {
        if (corrupt || isPendingKey(state, 'delete:' + prompt.id)) return
        void (async function runDelete() {
          try {
            await store.deletePrompt(prompt.id)
            setConfirmId(function clear(current) { return current === prompt.id ? null : current })
            if (editingId === prompt.id) cancelEdit()
            showStatus(t('tabUi.deleted'))
            focusSearchIfDialog()
          } catch (error) {
            showStatus(actionErrorText(error, t, 'tabUi.deleteFailed'), 'error')
          }
        })()
      }, [corrupt, state, editingId, cancelEdit, store, t, showStatus, focusSearchIfDialog])

      const insert = useCallback(function insert(prompt) {
        if (corrupt) return
        void (async function runInsert() {
          const result = await insertPrompt(clientCtx, sessionId, prompt.body)
          if (result && result.ok) {
            showStatus(result.method === 'clipboard' ? t('tabUi.copied') : t('tabUi.inserted'), 'info')
            if (onInserted) onInserted(result)
          } else {
            showStatus(result && result.error === 'clipboard' ? t('tabUi.copyFailed') : t('tabUi.insertFailed'), 'error')
          }
        })()
      }, [corrupt, sessionId, t, showStatus, onInserted])

      const onRootKeyDown = useCallback(function onRootKeyDown(event) {
        if (!event || event.key !== 'Escape') return
        if (confirmId !== null) {
          if (typeof event.preventDefault === 'function') event.preventDefault()
          if (typeof event.stopPropagation === 'function') event.stopPropagation()
          setConfirmId(null)
          focusSearchIfDialog()
          return
        }
        if (editingId !== null) {
          if (typeof event.preventDefault === 'function') event.preventDefault()
          if (typeof event.stopPropagation === 'function') event.stopPropagation()
          cancelEdit()
          return
        }
        if (adding) {
          if (typeof event.preventDefault === 'function') event.preventDefault()
          if (typeof event.stopPropagation === 'function') event.stopPropagation()
          if (!savingAdd) cancelAdd()
        }
      }, [confirmId, editingId, adding, savingAdd, cancelEdit, cancelAdd, focusSearchIfDialog])

      const onEditorKeyDown = useCallback(function onEditorKeyDown(event, prompt) {
        if (!event) return
        if (event.key === 'Escape') {
          if (typeof event.preventDefault === 'function') event.preventDefault()
          if (typeof event.stopPropagation === 'function') event.stopPropagation()
          cancelEdit()
          return
        }
        if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
          if (typeof event.preventDefault === 'function') event.preventDefault()
          if (typeof event.stopPropagation === 'function') event.stopPropagation()
          saveEdit(prompt)
        }
      }, [cancelEdit, saveEdit])

      const onAddBodyKeyDown = useCallback(function onAddBodyKeyDown(event) {
        if (!event) return
        if (event.key === 'Escape') {
          if (typeof event.preventDefault === 'function') event.preventDefault()
          if (typeof event.stopPropagation === 'function') event.stopPropagation()
          if (!savingAdd) cancelAdd()
          return
        }
        if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
          if (typeof event.preventDefault === 'function') event.preventDefault()
          if (typeof event.stopPropagation === 'function') event.stopPropagation()
          saveAdd()
        }
      }, [savingAdd, cancelAdd, saveAdd])

      function renderCard(prompt) {
        const p = prompt
        const pendingTitle = p.titleState === 'pending'
        const fallbackTitle = p.titleState === 'fallback'
        const isEditing = editingId === p.id
        const isConfirm = confirmId === p.id
        const titleValue = pendingTitle
          ? t('tabUi.naming')
          : (typeof p.title === 'string' && p.title !== '' ? p.title : t('tabUi.naming'))

        const titleEl = pendingTitle
          ? h('span', {
              className: 'pl-title pl-title-pending',
              'data-pl-title': '1',
              'data-pl-title-pending': '1',
              'aria-label': t('tabUi.namingLabel'),
            },
              h(BookmarkSparkleIcon, { className: 'pl-naming-sparkle', size: 12 }),
              h('span', { className: 'pl-naming', 'aria-hidden': 'true' }, t('tabUi.naming')),
              h('span', { className: 'pl-dots', 'aria-hidden': 'true' }, h('i', { key: 'a' }), h('i', { key: 'b' }), h('i', { key: 'c' })),
              h('span', { className: 'pl-sr' }, t('tabUi.namingLabel')))
          : h('span', {
              className: 'pl-title',
              'data-pl-title': '1',
              'data-pl-title-fallback': fallbackTitle ? '1' : undefined,
            }, titleValue)

        const badge = fallbackTitle
          ? h('span', { className: 'pl-badge', title: t('tabUi.fallbackHint'), 'aria-label': t('tabUi.fallbackHint') },
              h('i', { className: 'pl-badge-dot', 'aria-hidden': 'true' }),
              t('tabUi.fallback'))
          : null

        const insertLabel = t('tabUi.insertLabel', { title: titleValue })
        const editBusy = isPendingKey(state, 'edit:' + p.id) || (isEditing && savingEdit)
        const regenPending = pendingTitle || isPendingKey(state, 'title:' + p.id)
        const deleteBusy = isPendingKey(state, 'delete:' + p.id)
        const draftChars = isEditing ? countChars(draft) : 0
        const titleChars = isEditing ? countChars(normalizeManualTitle(titleDraft)) : 0
        const bodyOverLimit = isEditing && draftChars > maxBodyChars
        const titleOverLimit = isEditing && titleChars > maxTitleChars
        const inlineError = isEditing
          ? (editError
              || (titleOverLimit ? t('tabUi.titleTooLong', { count: titleChars, max: maxTitleChars }) : null)
              || (bodyOverLimit ? t('tabUi.tooLong', { count: draftChars, max: maxBodyChars }) : null))
          : null

        const main = isEditing
          ? h('div', { className: 'pl-title-row pl-static-title' }, titleEl, badge)
          : h('button', {
              type: 'button',
              className: 'pl-card-main',
              'data-pl-insert': '1',
              'aria-label': insertLabel,
              title: insertLabel,
              'aria-disabled': corrupt ? 'true' : undefined,
              onClick: function onInsert(event) {
                if (event && typeof event.stopPropagation === 'function') event.stopPropagation()
                insert(p)
              },
            },
              h('span', { className: 'pl-title-row' }, titleEl, badge),
              h('span', { className: 'pl-snippet' }, makeSnippet(p.body)))

        const editor = isEditing
          ? h('div', { className: 'pl-editor', 'data-pl-editor': '1' },
              h('div', { className: 'pl-title-field' },
                h('div', { className: 'pl-field-head' },
                  h('label', {
                    className: 'pl-field-label',
                    htmlFor: 'pl-edit-title-' + variant + '-' + p.id,
                  }, t('tabUi.editingTitle')),
                  h('span', {
                    className: 'pl-title-char-count' + (titleOverLimit ? ' is-over' : ''),
                    'data-pl-title-char-count': '1',
                  }, t('tabUi.charCount', { count: titleChars, max: maxTitleChars }))),
                h('input', {
                  id: 'pl-edit-title-' + variant + '-' + p.id,
                  type: 'text',
                  className: 'pl-title-input',
                  'data-pl-edit-title': '1',
                  'aria-label': t('tabUi.editingTitle'),
                  'aria-invalid': titleOverLimit ? 'true' : undefined,
                  placeholder: t('tabUi.titlePlaceholder'),
                  value: titleDraft,
                  spellCheck: false,
                  autoComplete: 'off',
                  onChange: function onTitleDraftChange(event) {
                    setTitleDraft(event && event.target ? event.target.value : '')
                    if (editError) setEditError(null)
                  },
                  onKeyDown: function onTitleKeyDown(event) { onEditorKeyDown(event, p) },
                })),
              h('textarea', {
                className: 'pl-textarea',
                'data-pl-edit-body': '1',
                'aria-label': t('tabUi.editingBody'),
                value: draft,
                rows: 5,
                spellCheck: false,
                autoComplete: 'off',
                onChange: function onDraftChange(event) {
                  setDraft(event && event.target ? event.target.value : '')
                  if (editError) setEditError(null)
                },
                onKeyDown: function onKeyDown(event) { onEditorKeyDown(event, p) },
              }),
              h('div', { className: 'pl-editor-bar' },
                h('span', {
                  className: 'pl-char-count' + (bodyOverLimit ? ' is-over' : ''),
                  'data-pl-char-count': '1',
                }, t('tabUi.charCount', { count: draftChars, max: maxBodyChars })),
                inlineError ? h('span', { className: 'pl-inline-error', role: 'alert', 'data-pl-edit-error': '1' }, inlineError) : null,
                h('button', {
                  type: 'button',
                  className: 'pl-btn is-primary',
                  'data-pl-save-edit': '1',
                  disabled: savingEdit || corrupt,
                  'aria-busy': savingEdit ? 'true' : undefined,
                  onClick: function onSaveEdit(event) {
                    if (event && typeof event.stopPropagation === 'function') event.stopPropagation()
                    saveEdit(p)
                  },
                }, t('tabUi.saveEdit')),
                h('button', {
                  type: 'button',
                  className: 'pl-btn is-quiet',
                  'data-pl-cancel-edit': '1',
                  disabled: savingEdit,
                  onClick: function onCancelEdit(event) {
                    if (event && typeof event.stopPropagation === 'function') event.stopPropagation()
                    cancelEdit()
                  },
                }, t('tabUi.cancel'))))
          : null

        const actions = h('div', { className: 'pl-actions' },
          h('button', {
            type: 'button',
            className: 'pl-btn pl-btn-sm',
            'data-pl-edit': '1',
            disabled: corrupt || isEditing || editBusy,
            onClick: function onEdit(event) {
              if (event && typeof event.stopPropagation === 'function') event.stopPropagation()
              beginEdit(p)
            },
          }, t('tabUi.edit')),
          h('button', {
            type: 'button',
            className: 'pl-btn pl-btn-sm',
            'data-pl-regenerate': '1',
            'aria-label': t('tabUi.regenerate'),
            title: t('tabUi.regenerate'),
            disabled: corrupt || regenPending,
            'aria-busy': regenPending ? 'true' : undefined,
            onClick: function onRegenerate(event) {
              if (event && typeof event.stopPropagation === 'function') event.stopPropagation()
              regenerate(p)
            },
          }, t('tabUi.regenerate')),
          h('button', {
            type: 'button',
            className: 'pl-btn pl-btn-sm is-danger-quiet',
            'data-pl-delete': '1',
            disabled: corrupt || deleteBusy,
            onClick: function onDelete(event) {
              if (event && typeof event.stopPropagation === 'function') event.stopPropagation()
              askDelete(p)
            },
          }, t('tabUi.delete')))

        const confirm = isConfirm
          ? h('div', { className: 'pl-confirm', 'data-pl-confirm': '1', role: 'group', 'aria-label': t('tabUi.confirmQuestion') },
              h('span', { className: 'pl-confirm-text' }, t('tabUi.confirmQuestion')),
              h('button', {
                type: 'button',
                className: 'pl-btn is-danger',
                'data-pl-confirm-delete': '1',
                disabled: deleteBusy || corrupt,
                'aria-busy': deleteBusy ? 'true' : undefined,
                onClick: function onConfirm(event) {
                  if (event && typeof event.stopPropagation === 'function') event.stopPropagation()
                  confirmDelete(p)
                },
              }, t('tabUi.confirmDelete')),
              h('button', {
                type: 'button',
                className: 'pl-btn is-quiet',
                'data-pl-cancel-delete': '1',
                onClick: function onCancel(event) {
                  if (event && typeof event.stopPropagation === 'function') event.stopPropagation()
                  setConfirmId(null)
                  focusSearchIfDialog()
                },
              }, t('tabUi.cancel')))
          : null

        return h('li', {
          key: p.id,
          className: 'pl-card' + (isEditing ? ' is-editing' : '') + (pendingTitle ? ' is-naming' : '') + (isConfirm ? ' is-confirming' : ''),
          'data-pl-card': '1',
          'data-pl-id': p.id,
        }, main, editor, renderPromptMeta(p, t), actions, confirm)
      }

      let content = null
      if (statusName === 'error' && !corrupt) {
        content = h('div', { className: 'pl-state pl-error', role: 'alert', 'data-pl-error': '1' },
          h('p', { className: 'pl-state-title' }, t('tabUi.loadFailed')),
          storeError ? h('p', { className: 'pl-state-detail' }, storeError) : null,
          h('button', { type: 'button', className: 'pl-btn', 'data-pl-retry': '1', onClick: onRefresh }, t('tabUi.retry')))
      } else if (corrupt && prompts.length === 0) {
        content = null
      } else if ((statusName === 'idle' || statusName === 'loading') && prompts.length === 0) {
        content = h('div', { className: 'pl-state pl-loading', 'data-pl-loading': '1', role: 'status' },
          h('span', { className: 'pl-spinner', 'aria-hidden': 'true' }),
          h('span', null, t('tabUi.loading')))
      } else if (prompts.length === 0) {
        content = h('div', { className: 'pl-empty', 'data-pl-empty': '1' },
          h('div', { className: 'pl-empty-art', 'aria-hidden': 'true' }, h(BookmarkSparkleIcon, { saved: false, size: 28 })),
          h('h3', { className: 'pl-empty-title' }, t('tabUi.emptyTitle')),
          h('p', { className: 'pl-empty-body' }, t('tabUi.emptyBody')),
          h('p', { className: 'pl-empty-hint' }, t('tabUi.emptyHint')),
          h('button', {
            type: 'button',
            className: 'pl-btn is-primary pl-empty-add',
            'data-pl-add-empty': '1',
            disabled: corrupt || adding,
            onClick: beginAdd,
          }, t('tabUi.addPrompt')))
      } else if (filtered.length === 0) {
        content = h('div', { className: 'pl-state pl-noresults', 'data-pl-noresults': '1' },
          h('p', { className: 'pl-state-title' }, t('tabUi.noResults', { query: trimmedQuery })),
          h('button', { type: 'button', className: 'pl-btn', 'data-pl-clear-search': '1', onClick: clearSearch }, t('tabUi.clearSearch')))
      } else {
        content = h('ul', { className: 'pl-list', role: 'list' }, filtered.map(renderCard))
      }

      const addForm = adding
        ? h('section', {
            className: 'pl-add-form',
            'data-pl-add-form': '1',
            'aria-label': t('tabUi.addTitle'),
          },
            h('div', { className: 'pl-add-title' }, t('tabUi.addTitle')),
            h('textarea', {
              className: 'pl-textarea pl-add-textarea',
              'data-pl-add-body': '1',
              ref: addBodyRef,
              value: addDraft,
              rows: 4,
              placeholder: t('tabUi.addPlaceholder'),
              'aria-label': t('tabUi.addBody'),
              spellCheck: false,
              autoComplete: 'off',
              disabled: savingAdd,
              onChange: function onAddDraftChange(event) {
                setAddDraft(event && event.target ? event.target.value : '')
                if (addError) setAddError(null)
              },
              onKeyDown: onAddBodyKeyDown,
            }),
            h('div', { className: 'pl-add-bar' },
              h('span', {
                className: 'pl-char-count' + (addOverLimit ? ' is-over' : ''),
                'data-pl-add-count': '1',
              }, t('tabUi.charCount', { count: addChars, max: maxBodyChars })),
              addError
                ? h('span', {
                    className: 'pl-inline-error',
                    role: 'alert',
                    'data-pl-add-error': '1',
                  }, addError)
                : null,
              h('div', { className: 'pl-add-actions' },
                h('button', {
                  type: 'button',
                  className: 'pl-btn is-quiet pl-add-cancel',
                  'data-pl-add-cancel': '1',
                  disabled: savingAdd,
                  onClick: function onCancelAdd(event) {
                    if (event && typeof event.stopPropagation === 'function') event.stopPropagation()
                    cancelAdd()
                  },
                }, t('tabUi.cancel')),
                h('button', {
                  type: 'button',
                  className: 'pl-btn is-primary pl-add-save',
                  'data-pl-add-save': '1',
                  disabled: savingAdd || corrupt,
                  'aria-busy': savingAdd ? 'true' : undefined,
                  onClick: function onSaveAdd(event) {
                    if (event && typeof event.stopPropagation === 'function') event.stopPropagation()
                    saveAdd()
                  },
                }, savingAdd ? t('tabUi.adding') : t('tabUi.addSave')))))
        : null

      return h('div', {
        className: 'pl-root' + (variant === 'dialog' ? ' pl-panel-dialog' : ''),
        'data-pl-tab': '1',
        ...(variant === 'dialog' ? { 'data-pl-panel': 'dialog' } : {}),
        onKeyDown: onRootKeyDown,
      },
        h('header', { className: 'pl-head' },
          h('div', { className: 'pl-head-top' },
            h('div', { className: 'pl-brand' },
              h(BookmarkSparkleIcon, { className: 'pl-brand-logo', size: 18 }),
              variant === 'tab' ? h('h2', { className: 'pl-heading' }, t('tab.title')) : null),
            h('span', {
              className: 'pl-count',
              'data-pl-count': '1',
              'aria-label': t('tabUi.countLabel', { count: total }),
              title: t('tabUi.countLabel', { count: total }),
            }, countText),
            h('button', {
              type: 'button',
              className: 'pl-btn pl-btn-sm pl-add-btn',
              'data-pl-add': '1',
              'aria-expanded': adding ? 'true' : 'false',
              disabled: corrupt || adding,
              onClick: beginAdd,
            }, t('tabUi.addPrompt')),
            h('button', {
              type: 'button',
              className: 'pl-icon-btn' + (refreshing ? ' is-refreshing' : ''),
              'data-pl-refresh': '1',
              'aria-label': t('tabUi.refresh'),
              title: t('tabUi.refresh'),
              'aria-busy': refreshing ? 'true' : undefined,
              onClick: onRefresh,
            }, h(RefreshGlyph))),
          h('div', { className: 'pl-search-row' },
            h('input', {
              type: 'search',
              className: 'pl-search',
              'data-pl-search': '1',
              ref: searchRef,
              value: query,
              placeholder: t('tabUi.search'),
              'aria-label': t('tabUi.searchLabel'),
              autoComplete: 'off',
              spellCheck: false,
              onChange: onSearchChange,
              onKeyDown: onSearchKeyDown,
            }),
            h('kbd', { className: 'pl-kbd', 'aria-hidden': 'true' }, '/'))),
        corrupt
          ? h('div', { className: 'pl-banner pl-corrupt', role: 'alert', 'data-pl-corrupt': '1' },
              h('div', { className: 'pl-banner-title' }, h(WarnGlyph), t('tabUi.corruptTitle')),
              h('p', { className: 'pl-banner-body' }, t('tabUi.corruptBody')),
              storeError ? h('p', { className: 'pl-banner-detail' }, storeError) : null,
              h('button', { type: 'button', className: 'pl-btn', 'data-pl-retry': '1', onClick: onRefresh }, t('tabUi.retry')))
          : null,
        h('div', { className: 'pl-body' }, addForm, content),
        h('div', {
          className: 'pl-status' + (status && status.tone === 'error' ? ' is-error' : ''),
          role: 'status',
          'aria-live': 'polite',
          'data-pl-tab-status': '1',
        }, status ? status.text : ''))
    }

    function PromptLibraryTab(props) {
      const visible = readTabVisible(props.useTabInfo)
      return h(PromptLibraryPanel, { ...props, variant: 'tab', visible })
    }

    /* -------------------------------------------------------- quick-open dialog -- */

    let dialogSeq = 0

    function trapDialogTab(event, container, fallback) {
      if (!event || event.key !== 'Tab') return
      if (container && typeof container.querySelectorAll === 'function') {
        let focusable = []
        try {
          focusable = Array.from(container.querySelectorAll(
            'button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [href], [tabindex]:not([tabindex="-1"])',
          )).filter(function usable(node) { return node && node.disabled !== true })
        } catch { focusable = [] }
        if (focusable.length > 0) {
          const first = focusable[0]
          const last = focusable[focusable.length - 1]
          const active = typeof document !== 'undefined' && document ? document.activeElement : null
          let inside = false
          try {
            inside = Boolean(active && typeof container.contains === 'function' && container.contains(active))
          } catch { inside = false }
          if (event.shiftKey) {
            if (active === first || !inside) {
              if (typeof event.preventDefault === 'function') event.preventDefault()
              if (last && typeof last.focus === 'function') last.focus()
            }
          } else if (active === last || !inside) {
            if (typeof event.preventDefault === 'function') event.preventDefault()
            if (first && typeof first.focus === 'function') first.focus()
          }
          return
        }
      }
      if (fallback && typeof fallback.focus === 'function') {
        if (typeof event.preventDefault === 'function') event.preventDefault()
        try { fallback.focus() } catch { /* focus is best effort */ }
      }
    }

    function PromptLibraryDialog(props) {
      const t = typeof props.t === 'function' ? props.t : defaultT
      const store = props.store || getSharedStore()
      const sessionId = props.sessionId
      const onClose = typeof props.onClose === 'function' ? props.onClose : function noop() {}
      const triggerRef = props.triggerRef || null
      const suppressReturnFocusRef = props.suppressReturnFocusRef || null
      const titleIdRef = useRef(null)
      if (titleIdRef.current === null) {
        dialogSeq += 1
        titleIdRef.current = 'pl-dialog-title-' + String(dialogSeq)
      }
      const searchRef = useRef(null)
      const dialogRef = useRef(null)

      useEffect(function dialogFocusLifecycle() {
        const search = searchRef.current
        if (search && typeof search.focus === 'function') {
          try { search.focus() } catch { /* focus is best effort */ }
        }
        return function restoreTriggerFocus() {
          if (suppressReturnFocusRef && suppressReturnFocusRef.current) return
          const trigger = triggerRef && triggerRef.current
          if (trigger && typeof trigger.focus === 'function' && trigger.isConnected !== false) {
            try { trigger.focus() } catch { /* focus is best effort */ }
          }
        }
      }, [])

      useEffect(function dialogDocumentKeys() {
        if (typeof document === 'undefined' || !document || typeof document.addEventListener !== 'function') return undefined
        const onDocumentKeyDown = function onDocumentKeyDown(event) {
          if (!event || event.defaultPrevented) return
          if (event.key === 'Escape') {
            onClose()
            return
          }
          if (event.key !== 'Tab') return
          const container = dialogRef.current
          const active = document.activeElement
          if (container && typeof container.contains === 'function' && active && !container.contains(active)) {
            if (typeof event.preventDefault === 'function') event.preventDefault()
            const target = (searchRef.current && typeof searchRef.current.focus === 'function')
              ? searchRef.current
              : (typeof container.focus === 'function' ? container : null)
            if (target) {
              try { target.focus() } catch { /* focus is best effort */ }
            }
          }
        }
        document.addEventListener('keydown', onDocumentKeyDown)
        return function cleanup() {
          try {
            if (typeof document.removeEventListener === 'function') document.removeEventListener('keydown', onDocumentKeyDown)
          } catch { /* ignore */ }
        }
      }, [onClose])

      const onKeyDown = useCallback(function onDialogKeyDown(event) {
        if (!event) return
        if (event.key === 'Escape') {
          if (typeof event.preventDefault === 'function') event.preventDefault()
          if (typeof event.stopPropagation === 'function') event.stopPropagation()
          onClose()
          return
        }
        if (event.key === 'Tab') {
          const container = event.currentTarget && typeof event.currentTarget.querySelectorAll === 'function'
            ? event.currentTarget
            : dialogRef.current
          trapDialogTab(event, container, searchRef.current)
        }
      }, [onClose])

      const onBackdrop = useCallback(function onBackdropEvent(event) {
        if (!event) return
        const target = event.target
        const current = event.currentTarget
        if (target !== undefined && target !== null && target === current) {
          onClose()
          return
        }
        if (target && target.props && target.props['data-pl-dialog-backdrop'] === '1') {
          onClose()
          return
        }
        // DOM-less event fakes often omit target/currentTarget; a default click
        // on the backdrop should still read as clicking the backdrop itself.
        const isUnknownNode = function isUnknownNode(node) {
          return !node || (typeof node === 'object'
            && node.props === undefined
            && typeof node.tagName !== 'string'
            && typeof node.nodeType !== 'number'
            && Object.keys(node).length === 0)
        }
        const currentUnknown = isUnknownNode(current)
        const targetUnknown = isUnknownNode(target)
        if (currentUnknown && targetUnknown) onClose()
      }, [onClose])

      const onInserted = useCallback(function onDialogInserted() {
        if (suppressReturnFocusRef) suppressReturnFocusRef.current = true
        onClose()
      }, [suppressReturnFocusRef, onClose])

      if (typeof document === 'undefined' || !document || !document.body) return null

      const backdrop = h('div', {
        className: 'pl-dialog-backdrop',
        'data-pl-dialog-backdrop': '1',
        onMouseDown: function onBackdropMouseDown(event) {
          // Close on click, not mousedown, so the pointer-up/click cannot land
          // on the page underneath after the dialog unmounts. Prevent the
          // backdrop itself from stealing focus before that click.
          if (event && event.target === event.currentTarget && typeof event.preventDefault === 'function') {
            event.preventDefault()
          }
        },
        onClick: onBackdrop,
      },
        h('div', {
          className: 'pl-dialog',
          role: 'dialog',
          'aria-modal': 'true',
          'aria-labelledby': titleIdRef.current,
          'data-pl-dialog': '1',
          ref: dialogRef,
          tabIndex: -1,
          onKeyDown,
        },
          h('header', { className: 'pl-dialog-head' },
            h('h2', { id: titleIdRef.current, className: 'pl-dialog-title' }, t('dialog.title')),
            h('button', {
              type: 'button',
              className: 'pl-icon-btn pl-dialog-close',
              'data-pl-dialog-close': '1',
              'aria-label': t('dialog.close'),
              title: t('dialog.close'),
              onClick: onClose,
            }, h('span', { className: 'pl-close-glyph', 'aria-hidden': 'true' }, '×'))),
          h(PromptLibraryPanel, {
            t,
            store,
            sessionId,
            variant: 'dialog',
            visible: true,
            searchRef,
            onInserted,
          })))

      return ReactDOM.createPortal(backdrop, document.body)
    }

    function PromptLibraryLauncher(props) {
      const t = typeof props.t === 'function' ? props.t : defaultT
      const store = props.store || getSharedStore()
      const sessionId = props.plSessionId !== undefined && props.plSessionId !== null
        ? props.plSessionId
        : (props.sessionId !== undefined && props.sessionId !== null
          ? props.sessionId
          : (props.session && props.session.sessionId))
      const state = useStoreState(store)
      const [open, setOpen] = useState(false)
      const triggerRef = useRef(null)
      const suppressReturnFocusRef = useRef(false)
      const prompts = state && Array.isArray(state.prompts) ? state.prompts : []
      const count = state && Number.isFinite(state.count) ? state.count : prompts.length

      const openDialog = useCallback(function openDialog() {
        suppressReturnFocusRef.current = false
        setOpen(true)
      }, [])
      const closeDialog = useCallback(function closeDialog() {
        setOpen(false)
      }, [])

      return h('span', { className: 'pl-launcher-wrap' },
        h('button', {
          type: 'button',
          ref: triggerRef,
          className: 'pl-launcher',
          'data-pl-launcher': '1',
          'aria-haspopup': 'dialog',
          'aria-expanded': open ? 'true' : 'false',
          'aria-label': t('launcher.ariaLabel', { count }),
          title: t('launcher.tooltip'),
          onClick: openDialog,
        },
          h(BookmarkSparkleIcon, { className: 'pl-launcher-glyph', size: 15 }),
          h('span', { className: 'pl-launcher-label' }, t('launcher.label')),
          h('span', {
            className: 'pl-launcher-count',
            'data-pl-launcher-count': '1',
            'aria-hidden': 'true',
          }, String(count))),
        open
          ? h(PromptLibraryDialog, {
              t,
              store,
              sessionId,
              triggerRef,
              suppressReturnFocusRef,
              onClose: closeDialog,
            })
          : null)
    }

    /* --------------------------------------------------------------- tab type -- */

    function buildTabDefinition(t) {
      const translate = typeof t === 'function' ? t : defaultT
      return {
        id: ID,
        kind: KIND,
        priority: 'extension',
        title: function title() { return translate('tab.title') },
        guide: [{
          id: 'prompt-library',
          order: 40,
          title: function guideTitle() { return translate('tab.title') },
          description: function guideDescription() { return translate('tab.guideDescription') },
        }],
      }
    }

    /* -------------------------------------------------------------------- css -- */

    const CSS = `
.pl-sr{position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap;border:0}
.pl-root{display:flex;flex-direction:column;height:100%;min-height:0;min-width:0;container-type:inline-size;position:relative;color:var(--dsw-alias-label-primary,inherit);font-size:13px;line-height:1.45}
.pl-head{flex:none;display:flex;flex-direction:column;gap:8px;padding:10px 12px 8px;border-bottom:1px solid var(--dsw-alias-border-l1,rgba(127,127,127,.16))}
.pl-head-top{display:flex;align-items:center;gap:8px;min-width:0}
.pl-brand{display:flex;align-items:center;gap:6px;min-width:0;flex:1 1 auto}
.pl-icon{display:block;flex:none}
.pl-brand-mark{color:#ea580c}
.pl-brand-logo{flex:none}
body[data-ds-dark-theme] .pl-brand-mark{color:#ff9a52}
.pl-heading{margin:0;font-size:14px;font-weight:600;line-height:20px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.pl-count{display:inline-flex;align-items:center;justify-content:center;flex:none;min-width:20px;height:18px;padding:0 6px;border-radius:999px;background:var(--dsw-alias-interactive-bg-hover,rgba(127,127,127,.12));color:var(--dsw-alias-label-secondary,inherit);font-size:11px;line-height:16px;font-variant-numeric:tabular-nums;white-space:nowrap}
.pl-icon-btn{appearance:none;display:inline-flex;align-items:center;justify-content:center;flex:none;width:28px;height:28px;padding:0;border:1px solid transparent;border-radius:var(--dsw-radius-sm,8px);background:transparent;color:var(--dsw-alias-label-tertiary,inherit);cursor:pointer;transition:background .12s ease,color .12s ease}
.pl-icon-btn:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(127,127,127,.12));color:var(--dsw-alias-label-primary,inherit)}
.pl-icon-btn:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary,#4d6bfe);outline-offset:1px}
.pl-icon-btn[aria-busy="true"] .pl-refresh-glyph{animation:pl-spin .9s linear infinite}
.pl-search-row{position:relative;display:flex;align-items:center}
.pl-search{width:100%;box-sizing:border-box;border:1px solid var(--dsw-alias-border-l2,rgba(127,127,127,.28));background:var(--dsw-specific-input-major,var(--dsw-alias-bg-layer-2,rgba(127,127,127,.06)));color:inherit;border-radius:var(--dsw-radius-sm,8px);padding:6px 30px 6px 10px;font:inherit;font-size:12.5px;line-height:18px;outline:none;min-width:0}
.pl-search::placeholder{color:var(--dsw-alias-label-tertiary,inherit)}
.pl-search:focus{border-color:var(--dsw-alias-border-accent,var(--dsw-alias-label-accent,#6384ff));box-shadow:0 0 0 2px color-mix(in srgb,var(--dsw-alias-border-accent,#6384ff) 22%,transparent)}
.pl-kbd{position:absolute;right:8px;color:var(--dsw-alias-label-tertiary,inherit);border:1px solid var(--dsw-alias-border-l2,rgba(127,127,127,.28));border-radius:4px;padding:0 5px;font-size:11px;line-height:16px;pointer-events:none}
.pl-body{flex:1 1 auto;min-height:0;overflow:auto;overscroll-behavior:contain;display:flex;flex-direction:column}
.pl-list{list-style:none;margin:0;padding:10px 10px 14px;display:flex;flex-direction:column;gap:8px}
.pl-card{position:relative;display:flex;flex-direction:column;gap:6px;min-width:0;padding:10px;border-radius:var(--dsw-radius-md,12px);border:1px solid var(--dsw-alias-border-l1,rgba(127,127,127,.16));background:var(--dsw-specific-input-major,var(--dsw-alias-bg-layer-2,rgba(127,127,127,.05)));transition:border-color .14s ease,background .14s ease}
.pl-card:hover{border-color:var(--dsw-alias-border-l2,rgba(127,127,127,.3))}
.pl-card.is-editing{border-color:var(--dsw-alias-border-l2,rgba(127,127,127,.34));background:var(--dsw-alias-bg-layer-1,var(--dsw-alias-bg-base,transparent))}
.pl-card-main{appearance:none;display:flex;flex-direction:column;align-items:stretch;gap:4px;width:100%;min-width:0;margin:0;padding:0;border:none;border-radius:6px;background:transparent;color:inherit;font:inherit;text-align:left;cursor:pointer}
.pl-card-main:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary,#4d6bfe);outline-offset:2px}
.pl-card-main[aria-disabled="true"]{cursor:default}
.pl-title-row{display:flex;align-items:center;flex-wrap:wrap;gap:4px 6px;min-width:0}
.pl-static-title{padding:0}
.pl-title{display:inline-block;min-width:0;max-width:100%;font-size:13px;font-weight:600;line-height:19px;color:var(--dsw-alias-label-primary,inherit);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;vertical-align:bottom}
.pl-title-pending{display:inline-flex;align-items:center;gap:4px;color:var(--dsw-alias-label-secondary,inherit);font-weight:500}
.pl-naming-sparkle{flex:none;transform-box:fill-box;transform-origin:center;animation:pl-pulse 1.6s ease-in-out infinite}
.pl-naming{display:inline}
.pl-dots{display:inline-flex;align-items:center;gap:2px;margin-left:3px}
.pl-dots i{display:inline-block;width:3px;height:3px;border-radius:50%;background:currentColor;opacity:.25;animation:pl-dot 1.1s ease-in-out infinite}
.pl-dots i:nth-child(2){animation-delay:.16s}
.pl-dots i:nth-child(3){animation-delay:.32s}
.pl-snippet{display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;overflow:hidden;font-size:12px;line-height:1.5;color:var(--dsw-alias-label-secondary,inherit);overflow-wrap:anywhere}
.pl-badge{display:inline-flex;align-items:center;gap:4px;flex:none;padding:0 6px;border:1px solid var(--dsw-alias-border-l1,rgba(127,127,127,.2));border-radius:999px;font-size:10.5px;line-height:16px;color:var(--dsw-alias-label-tertiary,inherit);white-space:nowrap}
.pl-badge-dot{display:inline-block;width:5px;height:5px;border-radius:50%;background:var(--dsw-alias-state-warn-primary,#f0a020);opacity:.85}
.pl-meta{display:flex;align-items:center;flex-wrap:wrap;gap:3px 8px;min-width:0;font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary,inherit)}
.pl-time{white-space:nowrap;font-variant-numeric:tabular-nums}
.pl-source{min-width:0;max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.pl-kind{flex:none;padding:0 5px;border:1px solid var(--dsw-alias-border-l2,rgba(127,127,127,.26));border-radius:999px;font-size:10px;line-height:15px;white-space:nowrap}
.pl-actions{display:flex;align-items:center;flex-wrap:wrap;gap:4px}
.pl-btn{appearance:none;display:inline-flex;align-items:center;justify-content:center;gap:4px;padding:3px 8px;border:1px solid var(--dsw-alias-border-l2,rgba(127,127,127,.28));border-radius:var(--dsw-radius-sm,8px);background:transparent;color:var(--dsw-alias-label-secondary,inherit);font:inherit;font-size:11.5px;line-height:16px;white-space:nowrap;cursor:pointer;transition:background .12s ease,color .12s ease,border-color .12s ease}
.pl-btn:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover,rgba(127,127,127,.12));color:var(--dsw-alias-label-primary,inherit)}
.pl-btn:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary,#4d6bfe);outline-offset:1px}
.pl-btn:disabled{opacity:.45;cursor:default}
.pl-btn.is-primary{background:var(--dsw-alias-interactive-bg-accent,var(--dsw-alias-state-business-primary,#3d6fe0));border-color:transparent;color:var(--dsw-alias-label-on-color,#fff)}
.pl-btn.is-primary:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-accent,var(--dsw-alias-state-business-primary,#3d6fe0));color:var(--dsw-alias-label-on-color,#fff);filter:brightness(1.06)}
.pl-btn.is-danger{background:var(--dsw-alias-state-error-primary,#e5484d);border-color:transparent;color:var(--dsw-alias-label-on-color,#fff)}
.pl-btn.is-danger:hover:not(:disabled){background:var(--dsw-alias-state-error-primary,#e5484d);color:var(--dsw-alias-label-on-color,#fff);filter:brightness(1.06)}
.pl-btn.is-quiet{border-color:transparent;background:transparent}
.pl-btn.is-danger-quiet:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover-danger,rgba(229,72,77,.14));color:var(--dsw-alias-state-error-primary,#e5484d)}
.pl-confirm{display:flex;align-items:center;flex-wrap:wrap;gap:6px;padding:7px 8px;border-radius:var(--dsw-radius-sm,8px);border:1px solid color-mix(in srgb,var(--dsw-alias-state-error-primary,#e5484d) 26%,transparent);background:color-mix(in srgb,var(--dsw-alias-state-error-primary,#e5484d) 8%,transparent);animation:pl-slide-in .16s ease-out}
.pl-confirm-text{flex:1 1 100%;font-size:12px;font-weight:500;line-height:17px;color:var(--dsw-alias-label-primary,inherit)}
.pl-editor{display:flex;flex-direction:column;gap:6px;animation:pl-slide-in .16s ease-out}
.pl-title-field{display:flex;flex-direction:column;gap:4px}
.pl-field-head{display:flex;align-items:center;justify-content:space-between;gap:8px}
.pl-field-label{font-size:11.5px;font-weight:600;line-height:16px;color:var(--dsw-alias-label-secondary,inherit)}
.pl-title-char-count{font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary,inherit);font-variant-numeric:tabular-nums}
.pl-title-char-count.is-over{color:var(--dsw-alias-state-error-primary,#e5484d)}
.pl-title-input{width:100%;box-sizing:border-box;padding:6px 8px;border:1px solid var(--dsw-alias-border-l2,rgba(127,127,127,.28));border-radius:var(--dsw-radius-sm,8px);background:var(--dsw-alias-bg-base,#fff);color:inherit;font:inherit;font-size:12.5px;line-height:18px;outline:none}
.pl-title-input::placeholder{color:var(--dsw-alias-label-tertiary,inherit)}
.pl-title-input:focus{border-color:var(--dsw-alias-border-accent,var(--dsw-alias-label-accent,#6384ff));box-shadow:0 0 0 2px color-mix(in srgb,var(--dsw-alias-border-accent,#6384ff) 22%,transparent)}
.pl-title-input[aria-invalid="true"]{border-color:var(--dsw-alias-state-error-primary,#e5484d)}
.pl-textarea{width:100%;box-sizing:border-box;min-height:92px;resize:vertical;padding:7px 8px;border:1px solid var(--dsw-alias-border-l2,rgba(127,127,127,.28));border-radius:var(--dsw-radius-sm,8px);background:var(--dsw-alias-bg-base,#fff);color:inherit;font:inherit;font-size:12.5px;line-height:1.5;outline:none}
.pl-textarea:focus{border-color:var(--dsw-alias-border-accent,var(--dsw-alias-label-accent,#6384ff));box-shadow:0 0 0 2px color-mix(in srgb,var(--dsw-alias-border-accent,#6384ff) 22%,transparent)}
.pl-editor-bar{display:flex;align-items:center;flex-wrap:wrap;gap:6px}
.pl-char-count{margin-right:auto;font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary,inherit);font-variant-numeric:tabular-nums}
.pl-char-count.is-over{color:var(--dsw-alias-state-error-primary,#e5484d)}
.pl-inline-error{flex:1 1 100%;font-size:11.5px;line-height:16px;color:var(--dsw-alias-state-error-primary,#e5484d);overflow-wrap:anywhere}
.pl-empty-add{margin-top:4px}
.pl-add-btn{padding:3px 7px}
.pl-add-form{flex:none;display:flex;flex-direction:column;gap:6px;margin:10px 10px 0;padding:9px 10px;border:1px solid var(--dsw-alias-border-l2,rgba(127,127,127,.3));border-radius:var(--dsw-radius-md,12px);background:var(--dsw-alias-bg-layer-1,var(--dsw-alias-bg-base,transparent));animation:pl-slide-in .16s ease-out}
.pl-add-title{font-size:12px;font-weight:600;line-height:18px;color:var(--dsw-alias-label-primary,inherit)}
.pl-add-textarea{min-height:76px}
.pl-add-bar{display:flex;align-items:center;flex-wrap:wrap;gap:6px}
.pl-add-bar .pl-char-count{margin-right:0}
.pl-add-bar .pl-inline-error{flex:1 1 100%;order:3}
.pl-add-actions{display:flex;align-items:center;gap:4px;margin-left:auto}
.pl-empty{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:8px;min-height:100%;box-sizing:border-box;max-width:420px;margin:0 auto;padding:28px 22px;text-align:center}
.pl-empty-art{display:flex;align-items:center;justify-content:center;width:52px;height:52px;margin-bottom:2px;border-radius:16px;background:color-mix(in srgb,#ea580c 12%,transparent);color:#ea580c}
body[data-ds-dark-theme] .pl-empty-art{background:color-mix(in srgb,#ff9a52 14%,transparent);color:#ff9a52}
.pl-empty-title{margin:0;font-size:14px;font-weight:600;line-height:20px;color:var(--dsw-alias-label-primary,inherit)}
.pl-empty-body{margin:0;font-size:12px;line-height:1.6;color:var(--dsw-alias-label-secondary,inherit)}
.pl-empty-hint{margin:2px 0 0;font-size:11px;line-height:1.5;color:var(--dsw-alias-label-tertiary,inherit)}
.pl-state{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:8px;min-height:120px;padding:26px 20px;text-align:center;font-size:12px;line-height:1.5;color:var(--dsw-alias-label-secondary,inherit)}
.pl-state-title{margin:0;font-size:12.5px;font-weight:500;line-height:18px;color:var(--dsw-alias-label-primary,inherit);overflow-wrap:anywhere}
.pl-state-detail{margin:0;max-width:100%;font-size:11px;line-height:1.5;color:var(--dsw-alias-label-tertiary,inherit);overflow-wrap:anywhere}
.pl-body .pl-error{margin:10px;border:1px solid color-mix(in srgb,var(--dsw-alias-state-error-primary,#e5484d) 24%,transparent);border-radius:var(--dsw-radius-sm,8px);background:color-mix(in srgb,var(--dsw-alias-state-error-primary,#e5484d) 7%,transparent)}
.pl-body .pl-error .pl-state-title{color:var(--dsw-alias-state-error-primary,#e5484d)}
.pl-spinner{display:inline-block;width:12px;height:12px;border-radius:50%;border:2px solid var(--dsw-alias-border-l2,rgba(127,127,127,.3));border-top-color:var(--dsw-alias-state-business-primary,#4d6bfe);animation:pl-spin .8s linear infinite}
.pl-banner{flex:none;display:flex;flex-direction:column;gap:5px;margin:10px 10px 0;padding:9px 10px;border-radius:var(--dsw-radius-sm,8px);font-size:12px;line-height:1.5;color:var(--dsw-alias-label-primary,inherit)}
.pl-banner-title{display:flex;align-items:center;gap:6px;font-weight:600}
.pl-banner-body,.pl-banner-detail{margin:0;color:var(--dsw-alias-label-secondary,inherit);overflow-wrap:anywhere}
.pl-banner-detail{font-family:var(--ds-font-family-code,monospace);font-size:11px;color:var(--dsw-alias-label-tertiary,inherit)}
.pl-banner .pl-btn{align-self:flex-start;margin-top:2px}
.pl-corrupt{border:1px solid color-mix(in srgb,var(--dsw-alias-state-warn-primary,#f0a020) 38%,transparent);background:color-mix(in srgb,var(--dsw-alias-state-warn-primary,#f0a020) 11%,transparent)}
.pl-corrupt .pl-banner-title{color:var(--dsw-alias-state-warn-label,var(--dsw-alias-state-warn-primary,#b26a00))}
.pl-warn-glyph{flex:none}
.pl-status{flex:none;padding:0 12px;font-size:11.5px;line-height:1.5;color:var(--dsw-alias-label-secondary,inherit);transition:padding .16s ease}
.pl-status:not(:empty){padding:7px 12px;border-top:1px solid var(--dsw-alias-border-l1,rgba(127,127,127,.16));background:var(--dsw-alias-bg-layer-2,rgba(127,127,127,.04));animation:pl-slide-in .18s ease-out}
.pl-status.is-error:not(:empty){color:var(--dsw-alias-state-error-primary,#e5484d)}
.pl-action-wrap{position:relative;display:inline-flex;align-items:center;flex:none}
.pl-action{display:inline-flex;align-items:center;justify-content:center;flex:none;width:calc(28px + var(--dsh-content-font-delta,0px));height:calc(28px + var(--dsh-content-font-delta,0px));padding:6px;border:none;border-radius:var(--dsw-radius-sm,8px);background:transparent;color:var(--dsw-alias-label-tertiary);cursor:pointer;transition:background .14s ease,color .14s ease,transform .14s ease}
.pl-action svg{display:block;flex:none;width:calc(16px + var(--dsh-content-font-delta,0px));height:calc(16px + var(--dsh-content-font-delta,0px));overflow:visible}
@media (hover:hover){.pl-action:hover:not(.is-saved){background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-secondary)}}
.pl-action:focus-visible{outline:2px solid var(--dsw-alias-label-accent,var(--dsw-alias-state-business-primary,#4d6bfe));outline-offset:1px}
.pl-action.is-saved{color:var(--dsw-alias-label-accent,var(--dsw-alias-interactive-bg-accent,#4d6bfe));cursor:default}
.pl-action.is-busy{cursor:progress}
.pl-action[aria-disabled="true"]{cursor:default}
.pl-action.is-saved svg,.pl-pill.is-saved svg{animation:pl-pop .32s cubic-bezier(.34,1.56,.64,1)}
.pl-icon.is-saved .pl-bookmark-outline{fill:currentColor;fill-opacity:.2}
.pl-icon.is-busy .pl-bookmark-sparkles{transform-box:fill-box;transform-origin:center;animation:pl-pulse .9s ease-in-out infinite}
.pl-action-toast{position:absolute;right:0;bottom:calc(100% + 6px);z-index:30;display:inline-block;width:max-content;max-width:min(240px,70vw);padding:5px 9px;border-radius:var(--dsw-radius-sm,8px);background:var(--dsw-alias-tooltip-bg,#2b2c2f);color:var(--dsw-alias-tooltip-label,#fff);font-size:11.5px;line-height:16px;overflow-wrap:anywhere;pointer-events:none;box-shadow:0 6px 18px rgba(0,0,0,.18);animation:pl-toast-in .18s ease-out}
.pl-action-toast.is-error{background:var(--dsw-alias-state-error-primary,#e5484d);color:var(--dsw-alias-label-on-color,#fff);animation:pl-toast-in .18s ease-out,pl-shake .28s ease-in-out .18s}
.pl-fence{position:relative;display:block;min-width:0;padding-bottom:30px}
.pl-fence-body{min-width:0}
.pl-fence-bar{position:absolute;right:6px;bottom:0;display:flex;align-items:center;gap:8px;max-width:calc(100% - 12px)}
.pl-fence-toast{min-width:0;font-size:11.5px;line-height:16px;color:var(--dsw-alias-label-secondary,inherit);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;animation:pl-toast-in .18s ease-out}
.pl-fence-toast.is-error{color:var(--dsw-alias-state-error-primary,#e5484d)}
.pl-pill{appearance:none;display:inline-flex;align-items:center;gap:5px;flex:none;height:24px;padding:0 9px 0 7px;border:1px solid var(--dsw-alias-border-l2,rgba(127,127,127,.28));border-radius:999px;background:var(--dsw-alias-bg-layer-1,var(--dsw-alias-bg-base,#fff));color:var(--dsw-alias-label-secondary,inherit);font:inherit;font-size:11.5px;line-height:16px;white-space:nowrap;cursor:pointer;box-shadow:0 1px 2px rgba(0,0,0,.06);transition:background .14s ease,color .14s ease,border-color .14s ease}
.pl-pill svg{display:block;flex:none;width:14px;height:14px;overflow:visible}
@media (hover:hover){.pl-pill:hover:not(.is-saved){background:var(--dsw-alias-interactive-bg-hover,rgba(127,127,127,.12));color:var(--dsw-alias-label-primary,inherit);border-color:var(--dsw-alias-border-accent,rgba(99,132,255,.55))}}
.pl-pill.is-saved{color:var(--dsw-alias-label-accent,var(--dsw-alias-interactive-bg-accent,#4d6bfe));border-color:color-mix(in srgb,var(--dsw-alias-label-accent,var(--dsw-alias-interactive-bg-accent,#4d6bfe)) 40%,transparent);cursor:default}
.pl-pill.is-busy{cursor:progress}
.pl-pill[aria-disabled="true"]{cursor:default}
.pl-pill:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary,#4d6bfe);outline-offset:2px}
.pl-launcher-wrap{display:inline-flex;align-items:center;flex:none;min-width:0}
.pl-launcher{appearance:none;display:inline-flex;align-items:center;gap:4px;height:calc(28px + var(--dsh-content-font-delta,0px));padding:0 7px;border:1px solid transparent;border-radius:var(--dsw-radius-sm,8px);background:transparent;color:var(--dsw-alias-label-secondary,inherit);font:inherit;font-size:calc(12px + var(--dsh-content-font-delta,0px));line-height:16px;white-space:nowrap;cursor:pointer;transition:background .14s ease,color .14s ease,border-color .14s ease}
.pl-launcher:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(127,127,127,.12));color:var(--dsw-alias-label-primary,inherit)}
.pl-launcher:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary,#4d6bfe);outline-offset:1px}
.pl-launcher-glyph{display:block;flex:none}
.pl-launcher-label{display:inline}
.pl-launcher-count{display:inline-flex;align-items:center;justify-content:center;min-width:16px;height:16px;padding:0 4px;border-radius:999px;background:var(--dsw-alias-interactive-bg-hover,rgba(127,127,127,.12));color:var(--dsw-alias-label-tertiary,inherit);font-size:10px;line-height:16px;font-variant-numeric:tabular-nums}
.pl-dialog-backdrop{position:fixed;inset:0;z-index:2147483000;display:flex;align-items:center;justify-content:center;padding:20px;background:rgba(9,9,11,.45);animation:pl-fade-in .14s ease-out}
.pl-dialog{display:flex;flex-direction:column;width:min(680px,100%);max-height:min(84vh,760px);min-height:0;border:1px solid var(--dsw-alias-border-l2,rgba(127,127,127,.3));border-radius:var(--dsw-radius-lg,16px);background:var(--dsw-alias-bg-overlay,var(--dsw-alias-bg-layer-1,var(--dsw-alias-bg-base,#fff)));color:var(--dsw-alias-label-primary,inherit);box-shadow:0 18px 48px rgba(0,0,0,.28);overflow:hidden;animation:pl-dialog-in .16s ease-out;outline:none}
.pl-dialog-head{flex:none;display:flex;align-items:center;gap:8px;padding:10px 12px 8px 14px;border-bottom:1px solid var(--dsw-alias-border-l1,rgba(127,127,127,.16))}
.pl-dialog-title{margin:0;flex:1 1 auto;min-width:0;font-size:14px;font-weight:600;line-height:20px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.pl-dialog-close{font-size:18px;line-height:1}
.pl-close-glyph{display:block;font-size:18px;line-height:18px}
.pl-panel-dialog{flex:1 1 auto;height:auto;min-height:0}
.pl-panel-dialog .pl-head{padding-top:8px}
@keyframes pl-spin{to{transform:rotate(360deg)}}
@keyframes pl-pulse{0%,100%{opacity:.45;transform:scale(.86)}50%{opacity:1;transform:scale(1)}}
@keyframes pl-dot{0%,80%,100%{opacity:.25;transform:translateY(0)}40%{opacity:.95;transform:translateY(-2px)}}
@keyframes pl-pop{0%{transform:scale(.72)}55%{transform:scale(1.12)}100%{transform:scale(1)}}
@keyframes pl-toast-in{from{opacity:0;transform:translateY(4px) scale(.96)}to{opacity:1;transform:translateY(0) scale(1)}}
@keyframes pl-slide-in{from{opacity:0;transform:translateY(-3px)}to{opacity:1;transform:translateY(0)}}
@keyframes pl-fade-in{from{opacity:0}to{opacity:1}}
@keyframes pl-dialog-in{from{opacity:0;transform:translateY(8px) scale(.985)}to{opacity:1;transform:translateY(0) scale(1)}}
@keyframes pl-shake{0%,100%{translate:0}25%{translate:-2px 0}75%{translate:2px 0}}
@container (max-width:360px){
.pl-head{padding:8px 8px 6px}
.pl-list{padding:8px 8px 12px}
.pl-card{padding:8px}
.pl-kind{display:none}
.pl-heading{font-size:13px}
.pl-status{padding-left:8px;padding-right:8px}
.pl-status:not(:empty){padding-left:8px;padding-right:8px}
}
@media (max-width:640px){
.pl-dialog-backdrop{padding:0;align-items:flex-end}
.pl-dialog{width:100%;max-height:92vh;border-radius:16px 16px 0 0;border-left:none;border-right:none;border-bottom:none;padding-bottom:env(safe-area-inset-bottom,0px)}
.pl-dialog-head{padding:12px 10px 8px 14px}
.pl-add-form{margin:8px 8px 0}
.pl-empty-add,.pl-add-save,.pl-add-cancel,.pl-dialog-close,.pl-launcher{min-height:36px}
}
@media (prefers-reduced-motion:reduce){
.pl-root *,.pl-action-wrap *,.pl-launcher-wrap *,.pl-dialog-backdrop,.pl-dialog,.pl-dialog *{transition:none!important;animation:none!important;scroll-behavior:auto!important}
.pl-action-toast,.pl-status:not(:empty),.pl-confirm,.pl-editor,.pl-fence-toast{animation:none!important;transform:none!important}
.pl-brand-mark,.pl-naming-sparkle,.pl-dots i,.pl-spinner,.pl-refresh-glyph{animation:none!important;transform:none!important}
.pl-dots i{opacity:.6}
.pl-spinner{opacity:.8}
.pl-action-toast{translate:none!important}
}
`

    function injectCss() {
      if (typeof document === 'undefined' || !document || !document.head) return function noop() {}
      const selector = 'style[data-dsh-plugin="' + ID + '"]'
      const existing = typeof document.querySelector === 'function' ? document.querySelector(selector) : null
      if (existing !== null && existing !== undefined) return function noop() {}
      if (typeof document.createElement !== 'function') return function noop() {}
      const tag = document.createElement('style')
      tag.setAttribute('data-dsh-plugin', ID)
      tag.textContent = CSS
      document.head.appendChild(tag)
      return function removeStyle() {
        try {
          if (tag && typeof tag.remove === 'function') tag.remove()
          else if (document.head && typeof document.head.removeChild === 'function') document.head.removeChild(tag)
        } catch { /* ignore */ }
      }
    }

    /* ------------------------------------------------------------------ apply -- */

    let clientCtx = null

    function apply(ctx) {
      clientCtx = ctx

      ctx.effect(function styleEffect() { return injectCss() }, 'dsh-prompt-library: styles')

      const boundT = ctx.locale && typeof ctx.locale.bind === 'function' ? ctx.locale.bind(NS) : defaultT

      ctx.effect(function localeEffect() {
        return ctx.locale.register(NS, { en, zh })
      }, 'dsh-prompt-library: locale dictionaries')

      ctx.effect(function tabTypeEffect() {
        return ctx.sidebarRightTabs.register(buildTabDefinition(boundT))
      }, 'dsh-prompt-library: sidebar tab type')

      ctx.slots.inject(SLOT_ACTION, function registerAction() {
        return ctx.slots.register({
          name: SLOT_ACTION,
          id: 'save-prompt',
          order: 30,
          locale: NS,
        }, SavePromptAction)
      })

      ctx.slots.inject(SLOT_FENCE, function registerFence() {
        return ctx.slots.register({
          name: SLOT_FENCE,
          key: 'prompt',
          id: 'dsh-prompt-library/fence',
          order: 10,
          locale: NS,
        }, PromptFenceLayer)
      })

      ctx.slots.inject(SLOT_TAB, function registerTabBody() {
        return ctx.slots.register({
          name: SLOT_TAB,
          key: ID,
          locale: NS,
        }, PromptLibraryTab)
      })

      ctx.slots.inject(SLOT_LAUNCHER, function registerLauncher() {
        return ctx.slots.register({
          name: SLOT_LAUNCHER,
          id: 'prompt-library-launcher',
          order: 900,
          locale: NS,
          inject: function injectLauncher(sessionId) { return { plSessionId: sessionId } },
        }, PromptLibraryLauncher)
      })

      ctx.effect(function lifecycleEffect() {
        const store = getSharedStore()
        const hasWindow = typeof window !== 'undefined' && window && typeof window.addEventListener === 'function'
        const hasDocument = typeof document !== 'undefined' && document && typeof document.addEventListener === 'function'
        const onFocus = function onFocus() {
          if (!store.isStarted()) return
          void store.refresh({ silent: true })
        }
        const onVisibility = function onVisibility() {
          if (typeof document === 'undefined' || !document) return
          if (document.visibilityState === 'visible') onFocus()
        }
        if (hasWindow) window.addEventListener('focus', onFocus)
        if (hasDocument) document.addEventListener('visibilitychange', onVisibility)
        return function cleanup() {
          try { if (hasWindow) window.removeEventListener('focus', onFocus) } catch { /* ignore */ }
          try { if (hasDocument) document.removeEventListener('visibilitychange', onVisibility) } catch { /* ignore */ }
          disposeSharedStore(store)
          if (clientCtx === ctx) clientCtx = null
        }
      }, 'dsh-prompt-library: client lifecycle')
    }

    /* -------------------------------------------------------------------- api -- */

    const api = {
      apply,
      inject: ['slots', 'locale', 'sidebarRightTabs', 'sidebarRight', 'sessions', 'conversation'],
    }

    // DOM-free handles for offline tests; no runtime path reads them.
    api.__internals = {
      ID, KIND, NS, ROUTE,
      SLOT_ACTION, SLOT_FENCE, SLOT_TAB, SLOT_LAUNCHER,
      DEFAULT_LIMITS, POLL_INTERVAL_MS, TOAST_MS, STATUS_MS, ERROR_STATUS_MS,
      en, zh,
      EN: en, ZH: zh,
      CSS,
      appRoot, apiUrl, createApi,
      createPromptStore, getSharedStore, disposeSharedStore, useStoreState,
      normalizeNewlines, normalizeManualTitle, countChars, makeSnippet, formatTimestamp, shortSessionId, isoTime, unrefTimer,
      sortPrompts, upsertPrompt, removePrompt,
      findSavedMessage, hasSavedMessage, findSavedBlock, hasSavedBlock,
      matchesQuery, filterPrompts,
      messageKey, blockKey, addKey, normalizeSavedAs, withoutSavedAs,
      interpolate, translateDict, makeT, defaultT,
      saveErrorText, actionErrorText,
      insertPrompt, copyToClipboard,
      buildTabDefinition,
      injectCss,
      BOOKMARK_VIEW_BOX, BOOKMARK_PATH, BOOKMARK_SPARKLES_PATH,
      BookmarkSparkleIcon, RefreshGlyph, WarnGlyph,
      SavePromptAction, PromptFenceLayer, PromptLibraryTab,
      PromptLibraryPanel, PromptLibraryDialog, PromptLibraryLauncher,
    }

    return api
  },
})
