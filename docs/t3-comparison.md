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

- A thread list (`AgentThreadSidebar`) with per-thread status (running, waiting, interrupted, done) plus post-restart resumable rows (`acp_list_resumable`) and one-click **Resume** (`acp_resume`) or cross-harness **Continue in `<harness>`** (`acp_continue_thread`, bounded `<= 2 KiB` `[Nous Continuity Handoff v1]`).
- One streamed message, not one bubble per ACP chunk.
- Collapsible 5-state tool cards (`AgentToolCard`) with status and target (path or command name).
- A plan checklist (`AgentPlanCard`) taken from `session/update` `plan` entries.
- A composer, Interrupt (`session/cancel`), dynamic `configOptions` picker (`OQ-2`: `claude-*` on `agy` shown and badged `"third-party via agy"`, never defaulted), and Resume (`session/load`).
- Interactive permission requests rendered in `AgentPermissionBar` (`permission_pending` -> `acp_respond_permission`, optional `30m / 25 uses` thread grant for non-sensitive categories). A non-sensitive path inside the workspace is allowed when `workspaceAutoAllow` is enabled; any path outside it is denied; in-workspace sensitive files (`OQ-3`) and pathless commands wait for interactive operator approval (`60s` timeout -> `cancelled`).
- Cursor rendering of `agent_thought_chunk` (`AgentThinkingCard`, collapsed), files a `read` tool opened, tool cards, a hardened transient Diff Drawer (`AgentDiffDrawer`, `acp_git_snapshot` / `acp_file_diff` neutralizing `.git/config` RCE vectors), and a short SHA chip (`acp_record_git_sha`). Diff text stays in the window; only bounded `baseSha`/`headSha` and changed-file counts enter Channel 2.
- A compact `SettingsDrawer` exposing provider readiness, `activeSource` diagnostics (`env` | `keychain` | `cli_login` | `none`), redacted OS keychain save/clear (`OQ-5`: `useOsKeychain=true` and `authMode=cli_login` marked `"default, owner skipped"`), permission switches (`permission_policy_changed`), `OQ-1` `autoFallbackEnabled = true`, `OQ-4` per-replay confirmation (`fallback_replay_pending` -> `acp_respond_fallback_replay`, no standing consent toggle), and `jev` K2 settings.
- A harness picker with installed, signed-in, and version (`cursor-agent` preselected when signed in; `agy` selectable; `claude-code` selectable as **Claude** via `claude-agent-acp` — `mock-proven only`, live `UNPROVEN`, held from auto-fallback, defaults to the user's own Claude Code login with a visible notice and an "API key only" `--hide-claude-auth` setting; `grok-build` held as `mock-proven only` / live `UNPROVEN` per `OQ-7`). Update 2026-12-08: OQ-7 waived by Adit (mock-only proof accepted; live grok smoke deferred), see [`docs/carbon-plan/inputs/adit-oq7-waiver.md`](carbon-plan/inputs/adit-oq7-waiver.md). Cursor's model menu is **Provider default** plus the ids that session advertises. `NOUS_CURSOR_MODEL` selects one of those.
- Empty, checking, and error copy instead of a blank pane.

## What stays different, on purpose

- **Recorded in Nous** (`AgentRecordedPanel`) is the differentiator. The timeline is local (Channel 1). PostgreSQL (`nous_events`, Channel 2) stores only bounded `acp-host` facts: label, status, tool name, relative path, `baseSha`/`headSha`, closed permission enums, `activeSource`, digest. Not the prompt, the transcript, or a diff.
- T3's diff panel is not copied as a second editor. `AgentDiffDrawer` is a transient, read-only hardened git diff inspector (`<= 64 KiB`); PostgreSQL does not store that text.
- Nous still has Work, Evidence, Structure, Health, Alerts, and Checks. The desk does not replace those pages.
- The Rust host decides permissions in one module (`src-tauri/src/acp/permissions.rs`): canonicalized inside-workspace non-sensitive targets auto-allow when enabled, outside-workspace targets always deny, and pathless commands or in-workspace sensitive files (`OQ-3`) pause at `AgentPermissionBar` (`60s` timeout -> `cancelled`). Agent harnesses, repo content, and web previews cannot widen or bypass policy. Cursor is spawned as `cursor-agent acp`, `agy` as `agy acp`, `claude-code` as `claude-agent-acp` (stripping `bypassPermissions` and `allow_always`; separate PTY terminal lane is frozen under US-25), and `grok-build` as `grok agent stdio` with no `--always-approve` flag.
- A missing Cursor login is one message: Authentication required, then `NO_OPEN_BROWSER=1 cursor-agent login`. Nous does not start another login.

## Replay

`src/lib/acp-replay.ts` folds recorded `session/update`, `session/request_permission`, `session/set_config_option`, `session/cancel`, and `session/load` lines through the same reducer the window uses. The fixtures cover a streamed reply, a plan, a permission, a completed read, and a Cursor sequence (model, thought, opened file, diff, SHA, permission, cancel, load). A signed-in `cursor-agent` turn is still the proof that the CLI emits those lines.
