# Changelog

## 0.3.0

- Editable titles: **Edit** now opens a title field above the prompt body.
  User-authored titles are saved atomically with `titleState:"ready"` and
  `titleSource:"user"`, survive later body-only edits, and supersede any
  in-flight automatic naming job. `PATCH /prompts/:id` accepts `title`,
  `body`, or both; title validation returns `empty-title` / `title-too-long`.
  **Regenerate title** remains the explicit action that replaces a custom
  title with a fresh auxiliary-model result.
- Shared orange brand mark: every plugin-owned logo surface now renders the
  supplied bookmark-and-two-sparkles artwork through one
  `BookmarkSparkleIcon` component. The fitted square `viewBox`
  (`0.5 0.5 23 23`) is derived from the stroke-expanded bounds. The mark is
  orange in light and dark themes, including saved and busy states. The
  package `icon.svg` uses the same artwork on an orange tile.

## 0.2.2

- Fix deterministic extraction for prompt-labelled sections that begin with a
  closed fenced block: the fence's inner content is saved and trailing usage
  notes or explanations are excluded, even without an ATX heading. A narrow
  set of standalone bold explanation headings also closes an unfenced non-ATX
  labelled section.
- Align the client module-loader id with the scoped package name
  (`@intelfabs/dsh-prompt-library`) so the browser half activates after install.

## 0.2.0

- Sparkle save now extracts reusable prompt content automatically:
  a whole-reply single fence (unchanged), a unique explicit `prompt` fence
  anywhere in the reply, or a unique clearly prompt-labelled section.
  Ambiguous prompt-cued candidates use a **separate** auxiliary task,
  **Prompt selection** (`prompt-extract`), which may return only a local
  candidate id or `whole`. Invalid output, unavailability, failure, or timeout
  falls back to saving the whole reply; model-written prose is never stored.
  `POST /prompts` responses return a non-persisted `savedAs` indication
  (`prompt` or `full-reply`), and the save toast reports which happened.
- Titles infer their dominant natural language from the stored prompt body
  only, ignoring code, commands, URLs, paths, and UI locale. The title model
  receives an explicit target language; a confidently wrong-language title is
  retried once and then settles to the deterministic body-derived fallback.
- Manual prompts: **Add prompt** in the library header and empty state opens an
  inline body-only form with validation, Save/Cancel, draft preservation on
  error, and no title field. `POST /prompts {"body":"..."}` stores the prompt
  with `source: null`, dedupes/limits it, and titles it automatically.
- Composer quick-open: a compact **Prompts** button with the live count in
  `conversation.input.right` opens a searchable modal dialog/sheet through a
  document portal, backed by the same shared library component and store as
  the sidebar tab. It supports Add and every card action; inserting targets
  the current session's composer and closes the dialog. Escape, backdrop, and
  Close restore focus to the trigger.
- `prompts.v1.json` stays at envelope version `1` with the exact previous
  record fields and source kinds (`null`, `message`, `block`); no storage
  migration is required.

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
