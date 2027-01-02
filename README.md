# dsh-prompt-library

**A small, charming Prompt Library for DeepSeek Harness.** Tap the sparkle
bookmark beside any finished reply, and a reusable prompt lands in a
searchable library reachable from the right sidebar or a compact **Prompts**
button in the composer. You can also add a prompt body manually. The name is
handled automatically by a DSH auxiliary-model task, and you can replace it
with your own title at any time. **Regenerate title** remains available
whenever you want a fresh automatic suggestion.

Targets **DeepSeek Harness 0.4.x** only.

Published on npm as **`@intelfabs/dsh-prompt-library`**.

## What it does

- **One-click save with honest extraction.** Every finalized assistant reply
  with text gets a small bookmark-and-sparkle action beside copy, feedback,
  and branch. One click saves immediately; there is no chooser dialog, form,
  or title field. The button shows its saved state and a short toast. That
  toast distinguishes **a prompt was saved** from **the full reply was saved**
  so nothing is silently lost.
- **Deterministic extraction, optional selection.** For a reply action the
  browser sends only `(sessionId, messageId)`. The host resolves the finalized
  Markdown from DSH's session persistence and deterministically extracts:
  - an entire reply that is one fenced block (existing behavior, any fence);
  - the unique explicit `` ```prompt `` fence, even amid surrounding prose;
  - the unique clearly prompt-labelled section (for example `Prompt:`,
    `**Prompt:**`, `## Prompt`, plus localized labels). A section that begins
    with a closed fenced block takes only that block's inner content and
    ignores any explanation after the closing fence; otherwise it ends at the
    next same/higher heading or prompt label, or a standalone bold explanation
    heading such as `**How to use it**` once body text has started.
  Multiple explicit prompts or ambiguous prompt-cued candidates are resolved
  by a **separate** auxiliary task named **Prompt selection** (task id
  `prompt-extract`). That model receives candidate ids and bounded candidate
  text and may return only one listed id or `whole`. The parser is strict, so
  model-written replacement text is never accepted. If there is no clear
  candidate, no model is available, or selection fails, times out, or returns
  anything invalid, the **whole reply** is saved. Clicking the sparkle still
  always saves something usable.
- **Prompt fence pills (stretch, included).** Finalized `` ```prompt `` blocks
  in a reply get the same sparkle pill. Saving from a pill sends that block's
  validated text, and only the block is stored. While a fence is streaming,
  the pill is not offered.
- **Titles from the auxiliary task path.** A new prompt is persisted
  immediately with `titleState: "pending"`, then titled asynchronously.
  The task is declared with:

  ```js
  AuxiliaryModel.bindSlot(ctx, {
    id: 'prompt-title',
    defaultModel: 'auxiliary',
    defaultEffort: 'lowest',
    label: { en: 'Prompt titles', zh: '提示词标题' },
  })
  ```

  The bundle patch also inserts the
  `auxiliary-model-prompt-title` row using
  `@deepseek-ai/dsh-auxiliary-model/slot`. On the plugin's settings page you
  get the normal task controls: follow the shared auxiliary model from
  **Settings → Models**, use the primary model, or pin an exact
  provider/model and reasoning effort. There is no custom model picker.

  The selector is declared the same way as a second task:

  ```js
  AuxiliaryModel.bindSlot(ctx, {
    id: 'prompt-extract',
    defaultModel: 'auxiliary',
    defaultEffort: 'lowest',
    label: { en: 'Prompt selection', zh: '提示词选择' },
  })
  ```

  with preference row `auxiliary-model-prompt-extract`. It only runs for
  ambiguous candidates; every non-success outcome falls back to saving the
  whole reply.

  The title call mirrors DSH's session-title LLM policy:
  `slot.resolve(...)` → `ctx.llm.prepareCall(...)` → streamed response via
  `BlockAssembler`, with `purpose: "prompt-title"`, a 15-second timeout, a
  128-token cap, an explicit target language derived from the stored body
  (ignoring code, commands, URLs, and UI locale), and a 60-character
  sanitized limit. If the model returns a confidently wrong language, the job
  retries once with the same target and then falls back to the deterministic
  body-derived title. Failures/timeouts never lose or block the prompt; a
  fallback title can be retried with the **Regenerate title** button.
- **Manual add.** The header and empty state offer **Add prompt**. It opens an
  inline body-only form with validation and Save/Cancel. There is no title
  field: the body is stored with `source: null` and titled automatically.
  The resulting title is editable afterwards like any other title. Duplicate,
  over-limit, and other errors keep the draft so nothing is lost.
- **Prompt Library tab.** A right-sidebar tab type, **Prompt Library**
  (`prompt-library`), lists prompts newest first with search across title,
  body, and source session. Pending titles show an animated **Naming…**
  placeholder; settled titles show the generated or fallback title, a snippet,
  timestamp, and source session. The same library panel handles Add, edit,
  regenerate, and delete.
- **Quick-open from the composer.** A compact **Prompts** button with the live
  prompt count sits in the composer's right tool row. It opens a searchable
  library dialog/sheet rendered through a document portal (matching
  `dsh-scheduled-message`'s slot + portal pattern) backed by the same shared
  library component and store. It supports Add and every card action.
  Inserting targets the current session's composer and closes the dialog on
  success. Escape, backdrop click, and Close dismiss it and return focus to
  the trigger.
- **Insert without sending.** Click a card or press Enter on it to insert the
  body into the current composer at the retained caret. It never submits the
  message. If the composer isn't reachable, the body is copied to the
  clipboard instead.
- **Edit title and body, regenerate title, delete with confirmation.** **Edit**
  opens a title field above the body editor. Saving your own title marks it as
  user-authored; later body-only edits keep it instead of overwriting it.
  Leaving the title untouched on an automatic prompt keeps the existing
  body-edit re-naming flow. **Regenerate title** explicitly replaces either an
  automatic or custom title with a fresh auxiliary-model result. Delete asks
  for an inline confirmation first.
- **One orange bookmark-sparkle mark.** The conversation save action, prompt
  fence pill, sidebar and popup header, footer **Prompts** button, and empty
  state all use the same supplied bookmark-and-two-sparkles artwork. It is
  orange in both themes (`#ea580c` light, `#ff9a52` dark) and uses a fitted
  square viewBox calculated from the stroke-expanded artwork bounds.
- **Crash-safe local storage.** `$DSH_HOME/dsh-prompt-library/prompts.v1.json`
  is written atomically with serialized mutations, content-hash dedupe,
  bounded body length and prompt count. A damaged file is reported clearly
  and never silently overwritten. Uninstalling the plugin does not delete
  saved prompts; reinstalling brings them back.

## Install

### Desktop (Settings → Plugins)

1. Open **Settings → Plugins**.
2. Choose **Add plugin** and select the packed `.tgz` (or the package folder).
3. Refresh the page. Open the right sidebar and choose **Prompt Library**
   from the add control or guide.

### CLI

```sh
dsh plugin --profile <name> add @intelfabs/dsh-prompt-library
```

Or install a local tarball:

```sh
dsh plugin --profile <name> add ./intelfabs-dsh-prompt-library-0.3.0.tgz
```

For example, from the folder containing this package:

```sh
npm pack
dsh plugin --profile web add ./intelfabs-dsh-prompt-library-0.3.0.tgz
```

After installation, reload the page. If DSH reports `restart-required`,
restart that surface once.

To remove the plugin:

```sh
dsh plugin --profile <name> remove @intelfabs/dsh-prompt-library
```

Saved prompts stay at `$DSH_HOME/dsh-prompt-library/prompts.v1.json` and are
available again after reinstalling. Delete that file yourself only if you
intend to clear the library.

## Using the library

| Action | How |
| --- | --- |
| Save a reply | Click the sparkle bookmark in the finalized reply's action row. One click saves immediately. |
| Save one block | In a finalized `` ```prompt `` block, click its pill. The block's text is saved, not the whole reply. |
| Open the library | Click the compact **Prompts** button in the composer, or use the right sidebar add control/guide and choose **Prompt Library**. |
| Add a prompt | Choose **Add prompt** in the library header or empty state, type the body, then Save. No title is entered. |
| Search | Type in the search box, or press `/` while the tab is visible. `Esc` clears. |
| Insert into the composer | Click a prompt card's main area or press Enter on it. The body lands at the caret in the current composer and is **not** sent. |
| Copy when no composer | Click the card anyway. If the current composer cannot be reached, the body is copied to the clipboard and the tab says so. |
| Edit | **Edit** opens an inline title field and body editor. Change either or both, then Save (or Ctrl/Cmd+Enter). Editing only the body of an automatic prompt requeues naming; a custom title is kept on later body edits. Esc cancels. |
| Regenerate a title | **Regenerate title** (also `Retry title` after fallback) sets the prompt back to pending and asks the auxiliary task again. It replaces a custom title only when you explicitly choose it. |
| Delete | **Delete** reveals an inline "Delete this prompt?" confirmation; choose **Delete prompt** or **Cancel**. |

## Automatic titles

### Settings

The plugin registers no model picker of its own. The shared default lives at
**Settings → Models → Auxiliary models**. The task-specific override lives on
the plugin's settings page (Plugins → **dsh-prompt-library** → **Prompt
titles**). The preference row id is `auxiliary-model-prompt-title`, inserted
by this bundle's `cordis.patch.yml` with name
`@deepseek-ai/dsh-auxiliary-model/slot`.

The second task, **Prompt selection**, has preference row id
`auxiliary-model-prompt-extract` and its own row on the same settings page.
It only chooses between already-extracted candidates (or `whole`); if it is
unavailable or fails, the full reply is saved without blocking the click.

Choosing **Use primary model** on either task makes resolution ask for a
conversation primary model. Background title and selection jobs have no
conversation attached, so that override resolves to the deterministic fallback
(or whole-reply fallback for selection) unless the shared automatic candidate
is available. For generated titles/selection, keep the task following the
shared auxiliary selection (the default) or pin an explicit provider/model.

### States

| State | Meaning | Library display |
| --- | --- | --- |
| `pending` | Saved and persisted; title job queued or running. | Animated **Naming…** placeholder. |
| `ready` | Auxiliary task returned a valid title that passed sanitization, or the user saved a custom title (`titleSource: "user"`). | The generated or custom title. |
| `fallback` | Task failed, timed out, returned unusable output, or no route was available. The prompt is still saved in full. | Deterministic title derived from the body, plus a subtle **Fallback** marker and retry button. |

Editing only the body of an automatically titled prompt requeues naming.
Body-only edits keep a user-authored title, and editing the title saves it as
`ready` with `titleSource: "user"`. **Regenerate title** explicitly moves any
prompt back to `pending` and requests a fresh automatic title. Restarting DSH
resumes every prompt left in `pending`. Title sanitization strips
terminal/directional controls, Markdown
wrappers, and leading labels, then enforces the 60-character limit.
The title target language is inferred from the stored body alone (extracted
prompts, blocks, edits, and manual adds all use the same path). A confidently
wrong-language title is retried once; a second confident mismatch settles the
body-derived fallback title with a bounded language-mismatch diagnostic.

## Storage, limits, and trust

- Durable file: `$DSH_HOME/dsh-prompt-library/prompts.v1.json`.
- Envelope version `1`; every record carries `id`, `body`, `bodyHash`,
  `title`, `titleState`, timestamps, and bounded source metadata. Settled
  titles also carry `titleSource`: `auxiliary`, `fallback`, or `user`.
- Default limits: **500** prompts, **50,000** characters per body, **60**
  characters per title, **131,072** byte requests, 15 s title timeout, 2
  concurrent title jobs, 4 s selector timeout, 64 selector tokens, and 6,000
  selector input characters. Selector limits are internal host config and do
  not change the public health limits.
- All route JSON is served same-origin on the host's existing `webServer`
  under `/plugins/dsh-prompt-library`; there is no second listener and no
  external network request from the plugin. The only model traffic is through
  DSH's configured auxiliary-model route.
- Manual prompts use `POST /prompts {"body":"..."}` and are stored with
  `source: null`. Message saves return a non-persisted `savedAs` indication
  (`"prompt"` or `"full-reply"`); neither it nor any new field is written to
  the record. The `prompts.v1.json` envelope version and record schema are
  unchanged from 0.1.0, so existing stores and older readers remain valid.
- A corrupt/unreadable store is reported as `store-corrupt` (HTTP 409) and is
  never overwritten automatically. Repair or move the file by hand to reset.
- The plugin has no runtime dependency beyond two optional DSH peer packages
  used for the auxiliary slot and LLM stream assembly. Everything else is
  Node built-ins and plain JS.

Detailed internal API and verification records are in `docs/` (the API
contract and verification report ship with the package).

## Compatibility

Built for **DeepSeek Harness 0.4.x** (`0.4.0-rc.1` through 0.4 releases,
excluding 0.5 prereleases). Not tested against, and not claiming support for,
0.3 or 0.5.
