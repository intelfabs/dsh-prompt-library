# Changelog

## 0.1.0

- One-click sparkle/bookmark action on finalized assistant replies with text:
  saves immediately, shows a success morph/toast, and avoids duplicates.
- Host-side Markdown resolution from `(sessionId, messageId)` using DSH session
  persistence; a whole-reply single fenced block is stored by its inner
  content only.
- Stretch included: `conversation.chat.markdown.fence` layer for finalized
  ` ```prompt ` blocks with a pill that saves only that block.
- Automatic titles through a bound `prompt-title` auxiliary task
  (`AuxiliaryModel.bindSlot`, default `auxiliary` + `lowest`) with the
  `auxiliary-model-prompt-title` preference row and no custom model picker.
  Pending → ready/fallback states, deterministic fallback, sanitized 60-char
  titles, timeout/cancellation handling, edit-triggered re-naming, and
  pending-title resume after restart.
- New right-sidebar **Prompt Library** tab with search, pending **Naming…**
  placeholder, fallback marker, timestamp/source, caret insertion without
  sending, clipboard fallback, body-only editing, regenerate-title button, and
  inline delete confirmation.
- Crash-safe `$DSH_HOME/dsh-prompt-library/prompts.v1.json` store with atomic
  writes, serialized mutations, content-hash dedupe, bounds, and fail-closed
  corruption handling. Prompts persist across uninstall/reinstall.
