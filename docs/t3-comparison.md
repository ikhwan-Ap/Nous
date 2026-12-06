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
- Permission requests rendered in the thread. The host records the decision.
- Empty, checking, and error copy instead of a blank pane.

## What stays different, on purpose

- **Recorded in Nous** is the differentiator. The timeline is local. PostgreSQL stores a bounded `acp-host` event: label, status, tool name, relative path, digest. Not the prompt, the transcript, or a diff.
- T3's diff panel is not copied. A patch is source text. The desk shows the relative path and the tool status. The bytes stay with the CLI.
- Nous still has Work, Evidence, Structure, Health, Alerts, and Checks. The desk does not replace those pages.
- The host allows a local tool call and shows that decision. T3 can leave the turn blocked until a person clicks. Blocking the CLI on a click is a later step; auto-allow without saying so would hide the request, so the request is visible.

## Replay

`src/lib/acp-replay.ts` folds recorded `session/update` and `session/request_permission` lines through the same reducer the window uses. `src/lib/acp-replay.test.ts` covers a streamed reply, a plan, a permission, and a completed read. A signed-in `cursor-agent` turn is still the proof that the CLI emits those lines.
