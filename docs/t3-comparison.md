# T3 Code and the Nous Agent desk

Read from [pingdotgg/t3code](https://github.com/pingdotgg/t3code) at `apps/web/src/session-logic.ts`, `Sidebar.tsx`, `ThreadStatusIndicators.tsx`, `ComposerPromptEditorTiptap.tsx`, and `DiffPanel.tsx`. T3 is a coding-agent client. Nous is a lifecycle control plane that also drives one local CLI.

## What T3 does

- A thread sidebar is the navigation. Each row carries a title and a runtime status, not a raw session id.
- The open thread is a timeline of user text, streamed assistant text, and a work log. Tool rows have a lifecycle (`inProgress`, `completed`, `failed`, `declined`, `stopped`), a label, and the files or command they touched.
- A proposed plan is its own checklist, separate from the chat.
- The composer sends the next turn. An interruptible run can be stopped. Resume loads the same thread.
- Permission and user-input requests are first-class (`ThreadPendingApproval`). The turn waits.
- File edits open a diff panel. T3 keeps the patch because the product is the coding session.

## What this desk adopts

- A thread list with a per-thread status (running, waiting, interrupted, done).
- One streamed message, not one bubble per ACP chunk.
- Collapsible tool cards with status and target (path or command name).
- A plan checklist taken from `session/update` `plan` entries.
- A composer, Interrupt (`session/cancel`), and Resume (`session/load`).
- Permission requests rendered in the thread. A path inside the workspace is allowed. A path outside it is denied. The decision is shown on the same row.
- Cursor rendering of `agent_thought_chunk` (collapsed), files a `read` tool opened, tool cards, a capped inline diff, and a short SHA from the tool result. The diff and the SHA stay in the window.
- A harness picker with installed, signed-in, and version. Cursor's model menu is **Provider default** plus the ids that session advertises. `NOUS_CURSOR_MODEL` selects one of those.
- Empty, checking, and error copy instead of a blank pane.

## What stays different, on purpose

- **Recorded in Nous** is the differentiator. The timeline is local. PostgreSQL stores a bounded `acp-host` event: label, status, tool name, relative path, digest. Not the prompt, the transcript, or a diff.
- T3's diff panel is not copied as a second editor. The thread shows a capped diff and a short SHA in the window. PostgreSQL does not store that text.
- Nous still has Work, Evidence, Structure, Health, Alerts, and Checks. The desk does not replace those pages.
- The host decides a permission from the path: inside the workspace is allow, outside is deny. T3 can leave the turn blocked until a person clicks. A click gate is a later step. The request and the decision are both visible. Cursor is spawned as `cursor-agent acp` with no skip-permissions flag.
- A missing Cursor login is one message: Authentication required, then `NO_OPEN_BROWSER=1 cursor-agent login`. Nous does not start another login.

## Replay

`src/lib/acp-replay.ts` folds recorded `session/update`, `session/request_permission`, `session/set_config_option`, `session/cancel`, and `session/load` lines through the same reducer the window uses. The fixtures cover a streamed reply, a plan, a permission, a completed read, and a Cursor sequence (model, thought, opened file, diff, SHA, permission, cancel, load). A signed-in `cursor-agent` turn is still the proof that the CLI emits those lines.
