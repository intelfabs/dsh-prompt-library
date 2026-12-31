/**
 * dsh-prompt-library — host half.
 *
 * Saves finalized replies (or an explicitly supplied `prompt` fence block)
 * into a crash-safe local library, then titles them asynchronously through a
 * DSH auxiliary-model task. All browser traffic uses same-origin routes on the
 * host's existing webServer.
 */
import { join } from 'node:path'
import { AuxiliaryModel } from '@deepseek-ai/dsh-auxiliary-model'
import { createPromptStore } from './lib/store.js'
import { createMessageResolver } from './lib/messages.js'
import { createTitleService } from './lib/titles.js'
import { createPromptSelector } from './lib/selector.js'
import { createRoutes, ROUTE_PREFIX } from './lib/routes.js'
import { DEFAULT_LIMITS, normalizeLimits, resolveHome } from './lib/limits.js'

/** Cordis plugin name; matches the plugin row id in cordis.patch.yml. */
export const name = 'dsh-prompt-library'

/** Localized auxiliary task label shown on the plugin's settings page. */
const PROMPT_TITLE_LABEL = {
  en: 'Prompt titles',
  zh: '提示词标题',
  ja: 'プロンプトのタイトル',
  de: 'Prompt-Titel',
  es: 'Títulos de prompts',
  fr: 'Titres des prompts',
  pt: 'Títulos de prompts',
  ru: 'Заголовки промптов',
}

/** Localized auxiliary task label for the multi-candidate selection task. */
const PROMPT_EXTRACT_LABEL = {
  en: 'Prompt selection',
  zh: '提示词选择',
  ja: 'プロンプトの選択',
  de: 'Prompt-Auswahl',
  es: 'Selección de prompts',
  fr: 'Sélection des prompts',
  pt: 'Seleção de prompts',
  ru: 'Выбор промпта',
}

/**
 * @param {object} ctx Cordis host context
 * @param {{home?: string, stateDir?: string, filePath?: string, limits?: object}} [config]
 */
export function apply(ctx, config = {}) {
  const home = resolveHome(config.home)
  const limits = normalizeLimits({ ...DEFAULT_LIMITS, ...(config.limits ?? {}) })
  const stateDir = config.stateDir ?? join(home, 'dsh-prompt-library')

  // The task shares Settings -> Models' auxiliary default and gets the normal
  // auxiliary-model-prompt-title preference row inserted by the bundle patch.
  const slot = AuxiliaryModel.bindSlot(ctx, {
    id: 'prompt-title',
    defaultModel: 'auxiliary',
    defaultEffort: 'lowest',
    label: PROMPT_TITLE_LABEL,
  })

  // Second task: when a reply offers several candidate prompts, the
  // auxiliary model only picks one candidate id (never writes prompt text).
  const selectorSlot = AuxiliaryModel.bindSlot(ctx, {
    id: 'prompt-extract',
    defaultModel: 'auxiliary',
    defaultEffort: 'lowest',
    label: PROMPT_EXTRACT_LABEL,
  })

  const store = createPromptStore({ stateDir, filePath: config.filePath, limits })
  const resolver = createMessageResolver({ ctx, limits })
  const titles = createTitleService({ ctx, store, slot, limits })
  const selector = createPromptSelector({ ctx, slot: selectorSlot, limits })
  const routes = createRoutes({ store, titles, resolver, selector, limits })

  ctx.effect(() => {
    void titles.start().catch((error) => {
      // Corruption is surfaced by routes; a startup failure must not take the host down.
      try { ctx.logger?.warn?.(`dsh-prompt-library: title queue did not start: ${error instanceof Error ? error.message : String(error)}`) } catch { /* logging must not break activation */ }
    })
    return () => { titles.dispose() }
  }, 'dsh-prompt-library: title queue')

  ctx.inject(['webServer'], (webCtx) => {
    webCtx.effect(() => webCtx.webServer.register({
      kind: 'prefix',
      path: ROUTE_PREFIX,
      handler: (req, res) => routes.handle(req, res),
    }), 'dsh-prompt-library: same-origin routes')
  })

  return {
    home,
    stateDir,
    filePath: store.filePath,
    limits,
    slot,
    selectorSlot,
    selector,
    store,
    titles,
    routes,
  }
}
