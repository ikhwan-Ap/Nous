# Claude Code Host Adapter Contract V1

**Schema version:** `1`
**Status:** Frozen for MVP implementation
**Scope:** Hermes adapter for Claude Code as the sole MVP execution host

## Authority boundary

Claude Code owns agent loop, native Agent/Workflow invocation, model selection, permissions, cancellation, worktree creation/cleanup, tool execution, and transcript storage. Hermes/Nous owns plan/task/acceptance authority, durable event ledger, operational state projection, evidence pointers, artifact lifecycle, decision/checkpoint memory, and verified resume/staleness detection.

Hermes never takes over permissions, creates a second worktree for a host-owned run, persists raw transcript bodies, or claims execution authority the host already owns.

## Verified hook inventory

Source: Claude Code hooks reference, `code.claude.com/docs/en/hooks`. The full event catalog includes `SessionStart`, `Setup`, `UserPromptSubmit`, `UserPromptExpansion`, `PreToolUse`, `PermissionRequest`, `PermissionDenied`, `PostToolUse`, `PostToolUseFailure`, `PostToolBatch`, `Notification`, `MessageDisplay`, `SubagentStart`, `SubagentStop`, `TaskCreated`, `TaskCompleted`, `Stop`, `StopFailure`, `PreCompact`, `PostCompact`, `Elicitation`, `ElicitationResult`, `SessionEnd`, plus `WorktreeCreate`/`WorktreeRemove`, `CwdChanged`, `FileChanged`, `InstructionsLoaded`, `ConfigChange`, `TeammateIdle`. V1 captures only the ratified subset below.

### Common input fields

Every hook payload includes `session_id`, `transcript_path`, `cwd`, and `hook_event_name`. Two fields are conditional:

- `permission_mode` — not present on all events
- `effort` — present only when the current model supports the effort parameter

`prompt_id` is absent until the first user input. `agent_id` and `agent_type` are present only inside subagent calls or when `--agent` is used.

## Ratified V1 host event mapping

Only these hooks are wired in Task 1:

| Claude Code hook | Nous event | Captured fields | Excluded |
|---|---|---|---|
| `SessionStart` | `host:session:started` | `session_id`, `cwd`, source matcher, `model` if present | raw env, working-tree diff |
| `PostToolUse` | `host:tool:completed` | `tool_name`, `duration_ms`, `tool_use_id`, bounded changed-path list + digests | `tool_response`/`tool_result`, raw stdout/stderr |
| Successful `Edit`/`Write` | `host:file:changed` | `file_path`, content SHA-256, timestamp | file content |
| `SubagentStop` | `host:agent:run:finished` | `agent_id`, `agent_type`, structured result/artifact pointers | subagent transcript |
| `Stop` | `host:turn:completed` | derived status, `session_id` | `last_assistant_message` body |
| `PreCompact` | `host:context:compacting` | trigger matcher | context content |
| `SessionEnd` | `host:session:ended` | `session_id`, exit reason matcher | none |

### Field availability

Per the master plan, host fields not guaranteed by Claude Code must be Hermes-generated, optional, or explicitly unavailable:

- `permission_mode`: optional, absorbed only when present
- `effort`: optional, absorbed only when present
- `model` on `SessionStart`: optional, not guaranteed
- Stop hook has no official `stop_reason` field — Hermes derives synthetic status from documented fields

## Not captured in V1

| Hook/data | Reason |
|---|---|
| `UserPromptSubmit` | Duplicates transcript; raw text |
| `Notification` | Host-native; no lifecycle value |
| `PreToolUse` (general) | No timing requirement for V1 |
| `PreToolUse` (Omni exception) | Reserved for approved Omni command class only |
| Raw `tool_response`/`tool_result` | May contain secrets, large diffs, PII |
| `transcript_path` contents | Host-owned; pointer only |
| `PermissionRequest`/`PermissionDenied` | Host permission decisions |
| `MessageDisplay`, `TaskCreated`, `TaskCompleted`, `Elicitation*` | Out of V1 scope |

## Redaction and bounding

1. Value-level scanning, not key-name-only
2. No raw stdout/stderr, prompt text, or transcript bodies in any persisted payload
3. Bounded payload size (10 KiB per event); oversized event payloads fail closed with `LCE_PAYLOAD_TOO_LARGE` and are never persisted
4. Hook command input is capped at 10 MiB and fails closed without echoing raw input; add a streaming metadata parser only if current-host fixtures demonstrate valid larger payloads
5. Changed-path lists are bounded; overflow is omitted rather than reading unbounded file content

## Hook path performance

1. Hook delivery (CLI ingest → durable append) must be fast and bounded — no LLM call, no Graphify build, no filesystem crawl, no synchronous orchestration
2. `appendHermesEvent` uses conflict-safe insert; returns `success | deduped | degraded | failed`
3. Projection is asynchronous and rebuildable; event not consumed until projection commits
4. Delivery/projector health exposed through `workspace`/`job_status`

## Worktree and permission boundary

- Claude Code owns worktree creation/cleanup. Nous/Composer never creates nested duplicate worktree
- Claude Code owns all permission prompts. Adapter is pure observer
- Adapter mapper is pure validated transform with no side effects beyond durable append

## Activation gate

Hook activation in `.claude/settings.json` is not part of Task 1. Task 1 delivers reconciled event model, adapter mapper, and CLI ingest path only. Activation is separate, explicit action after tests pass.

## Normative references

- Executable contract: `architecture/src/lib/lifecycle/contracts.ts`
- Contract tests: `architecture/src/lib/__tests__/lifecycle-contracts.test.ts`
- Core vocabulary: `HERMES_LIFECYCLE_CONTRACT_V1.md`
- Pointer rules: `NOUS_ARTIFACT_POINTER_V1.md`
- Implementation plan Task 1: approved operator-owned Nous stable-MVP master plan (outside Git)
- Official hook reference: `https://code.claude.com/docs/en/hooks`
