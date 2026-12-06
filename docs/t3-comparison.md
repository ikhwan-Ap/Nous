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
- Antigravity extras T3 already renders: `session_info_update` becomes the thread title, `usage_update` becomes a context meter, and `agent_thought_chunk` stays collapsed.
- A harness picker (Grok Build, Cursor, Antigravity) with installed, signed-in, and version. Antigravity's model list is the Gemini and Orchestrator ids. `claude-*` is not listed.
- Empty, checking, and error copy instead of a blank pane.

## What stays different, on purpose

- **Recorded in Nous** is the differentiator. The timeline is local. PostgreSQL stores a bounded `acp-host` event: label, status, tool name, relative path, digest. Not the prompt, the transcript, or a diff.
- T3's diff panel is not copied. A patch is source text. The desk shows the relative path and the tool status. The bytes stay with the CLI.
- Nous still has Work, Evidence, Structure, Health, Alerts, and Checks. The desk does not replace those pages.
- The host decides a permission from the path: inside the workspace is allow, outside is deny. T3 can leave the turn blocked until a person clicks. A click gate is a later step. The request and the decision are both visible. `--dangerously-skip-permissions` is not passed.
- T3 prepares an Antigravity profile and can copy account files into it. Nous does not. It spawns `agy acp` with no extra arguments and lets that binary use the login it already has. A missing login is one message: run `agy acp --login`. Nous does not start that command and does not read the token file.

## Replay

`src/lib/acp-replay.ts` folds recorded `session/update`, `session/request_permission`, `session/set_config_option`, `session/cancel`, and `session/load` lines through the same reducer the window uses. The fixtures cover a streamed reply, a plan, a permission, a completed read, and an Antigravity/Cursor sequence (model, title, context meter, thought, permission, cancel, load). A signed-in `cursor-agent` or `agy` turn is still the proof that the CLI emits those lines.
