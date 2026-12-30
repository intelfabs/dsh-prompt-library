# dsh-prompt-library

**A small, charming Prompt Library for DeepSeek Harness.** Tap the sparkle
bookmark beside any finished reply, and the reply lands in a searchable
right-sidebar library. The name is handled by a DSH auxiliary-model task —
the user never types, edits, or generates a title by hand.

Targets **DeepSeek Harness 0.4.x** only.

## What it does

- **One-click save.** Every finalized assistant reply with text gets a small
  bookmark-and-sparkle action beside copy, feedback, and branch. One click
  saves it immediately; there is no modal, form, or title field. The button
  morphs into a check/filled bookmark and shows a short toast. Clicking again
  never creates a duplicate.
- **The reply decides the content.** For a reply action the browser sends
  only `(sessionId, messageId)`. The host resolves the finalized Markdown
  from DSH's session persistence. If the entire reply is a single fenced
  block, the inner content is stored instead of the fence.
- **Prompt fence pills (stretch, included).** Finalized ` ```prompt ` blocks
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

  The title call mirrors DSH's session-title LLM policy:
  `slot.resolve(...)` → `ctx.llm.prepareCall(...)` → streamed response via
  `BlockAssembler`, with `purpose: "prompt-title"`, a 15-second timeout, a
  128-token cap, prompt-language title instructions, and a 60-character
  sanitized limit. Failures/timeouts never lose or block the prompt: it
  settles to a deterministic fallback title and can be retried with the
  **Regenerate title** button (never an input).
- **Prompt Library tab.** A new right-sidebar tab type, **Prompt Library**
  (`prompt-library`), lists prompts newest first with search across title,
  body, and source session. Pending titles show an animated **Naming…**
  placeholder; settled titles show the generated or fallback title, a snippet,
  timestamp, and source session.
- **Insert without sending.** Click a card or press Enter on it to insert the
  body into the current composer at the retained caret. It never submits the
  message. If the composer isn't reachable, the body is copied to the
  clipboard instead.
- **Edit body, regenerate title, delete with confirmation.** Editing changes
  only the body and automatically requeues title generation. Delete asks for
  an inline confirmation first. The UI contains no title input anywhere.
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
dsh plugin --profile <name> add ./dsh-prompt-library-0.1.0.tgz
```

For example, from the folder containing this package:

```sh
npm pack
dsh plugin --profile web add ./dsh-prompt-library-0.1.0.tgz
```

After installation, reload the page. If DSH reports `restart-required`,
restart that surface once.

To remove the plugin:

```sh
dsh plugin --profile <name> remove dsh-prompt-library
```

Saved prompts stay at `$DSH_HOME/dsh-prompt-library/prompts.v1.json` and are
available again after reinstalling. Delete that file yourself only if you
intend to clear the library.

## Using the library

| Action | How |
| --- | --- |
| Save a reply | Click the sparkle bookmark in the finalized reply's action row. One click saves immediately. |
| Save one block | In a finalized ` ```prompt ` block, click its pill. The block's text is saved, not the whole reply. |
| Open the library | Use the right sidebar add control or the guide and choose **Prompt Library**. |
| Search | Type in the search box, or press `/` while the tab is visible. `Esc` clears. |
| Insert into the composer | Click a prompt card's main area or press Enter on it. The body lands at the caret in the current composer and is **not** sent. |
| Copy when no composer | Click the card anyway. If the current composer cannot be reached, the body is copied to the clipboard and the tab says so. |
| Edit | **Edit** opens an inline body editor. Save (or Ctrl/Cmd+Enter) updates the body and requeues automatic naming. Esc cancels. |
| Regenerate a title | **Regenerate title** (also `Retry title` after fallback) sets the prompt back to pending and asks the auxiliary task again. It is a button, never a text field. |
| Delete | **Delete** reveals an inline "Delete this prompt?" confirmation; choose **Delete prompt** or **Cancel**. |

## Automatic titles

### Settings

The plugin registers no model picker of its own. The shared default lives at
**Settings → Models → Auxiliary models**. The task-specific override lives on
the plugin's settings page (Plugins → **dsh-prompt-library** → **Prompt
titles**). The preference row id is `auxiliary-model-prompt-title`, inserted
by this bundle's `cordis.patch.yml` with name
`@deepseek-ai/dsh-auxiliary-model/slot`.

Choosing **Use primary model** on this task makes title resolution ask for a
conversation primary model. Background title jobs have no conversation
attached, so that override resolves to the deterministic fallback unless the
shared automatic candidate is available. For generated titles, keep the task
following the shared auxiliary selection (the default) or pin an explicit
provider/model.

### States

| State | Meaning | Library display |
| --- | --- | --- |
| `pending` | Saved and persisted; title job queued or running. | Animated **Naming…** placeholder. |
| `ready` | Auxiliary task returned a valid title that passed sanitization. | The generated title. |
| `fallback` | Task failed, timed out, returned unusable output, or no route was available. The prompt is still saved in full. | Deterministic title derived from the body, plus a subtle **Fallback** marker and retry button. |

Editing the body requeues naming. Restarting DSH resumes every prompt left in
`pending`. Title sanitization strips terminal/directional controls, Markdown
wrappers, and leading labels, then enforces the 60-character limit.

## Storage, limits, and trust

- Durable file: `$DSH_HOME/dsh-prompt-library/prompts.v1.json`.
- Envelope version `1`; every record carries `id`, `body`, `bodyHash`,
  `title`, `titleState`, timestamps, and bounded source metadata.
- Default limits: **500** prompts, **50,000** characters per body, **60**
  characters per title, **131,072** byte requests, 15 s title timeout, 2
  concurrent title jobs.
- All route JSON is served same-origin on the host's existing `webServer`
  under `/plugins/dsh-prompt-library`; there is no second listener and no
  external network request from the plugin. The only model traffic is through
  DSH's configured auxiliary-model route.
- A corrupt/unreadable store is reported as `store-corrupt` (HTTP 409) and is
  never overwritten automatically. Repair or move the file by hand to reset.
- The plugin has no runtime dependency beyond two optional DSH peer packages
  used for the auxiliary slot and LLM stream assembly. Everything else is
  Node built-ins and plain JS.

Detailed internal API, DSH compatibility, and verification records are kept
locally and are not part of this repository.

## Compatibility

Built for **DeepSeek Harness 0.4.x** (`0.4.0-rc.1` through 0.4 releases,
excluding 0.5 prereleases). Not tested against, and not claiming support for,
0.3 or 0.5.
