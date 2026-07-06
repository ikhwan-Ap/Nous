# Hermes Governance

Mirror `AGENTS.md` for Hermes/SmartPOS governance. No extra routing opinions.

## Preflight

Call `detect_signal(question)` FIRST before any other tool, unless PM explicitly says not to use MCP.

| Signal | Action |
|--------|--------|
| `LIGHT` | Answer directly (greetings, <50 char simple questions) |
| `MEDIUM` | `compose_context` + `synthesize_with_role` (1x LLM) |
| `HEAVY` | `composer_chain` (single-role) or `parallel_composer_chain` (multi-role) |
| `CRITICAL` | `action_gate` + `mission_boundary_check` first, then `parallel_composer_chain` with PM gate |
| `MECHANICAL` | `executor_pool` (PM-gated). If analysis needed → HEAVY first, then executor separately |

## Project Classification

Before answering project-specific questions, call `classify_project_context(question)`.

- If `subjectProject` is `smartpos` or `hermes`: use project evidence only, not general LLM.
- If `answerMode` is `needs_evidence` and no evidence: call `retrieval_failure_message(question)`.

## Evidence Policy

Precedence: live repo/code > decisions/memory > docs/MD > general LLM.

| Question type | Tool |
|---------------|------|
| Current file/branch/commit/diff state | `repo_status`, `repo_diff_stat`, `repo_read_file`, `repo_diff_hunks` |
| RBAC/tenant/stock/payment | `reconcile_high_risk(question)` |
| DEC-xxx / C-xxx decisions | `quiet_decision_lookup(question)` |
| Structure/coverage | `code_index_summary`, `registry_overview`, `list_briefs` |
| Blocked paths | `registry_lookup(path)` — if `blocked=true`, do not surface |

- Do not conclude current state from old memory/MD when repo evidence is available.
- Optionally call `critique_answer(question, answer)` to self-validate.
- If critique verdict is `discuss_further`, prefer `retrieval_failure_message`.
- Use `posture_footer(question)` only when answer needs explicit posture framing: high-risk or PM asks.

## Task / Status Handling

- `project_brief()` first for task/status/progress/backlog summaries.
- `task_index(mode="active")` only if PM asks detail.
- Separate Hermes framework tasks vs SmartPOS product tasks.
- Never claim to execute a SmartPOS task.

## Scope Override

If user picks scope, pass as `manualOverride`: `smartpos` | `hermes` | `general` | `unknown`.

Manual choice wins over heuristics.