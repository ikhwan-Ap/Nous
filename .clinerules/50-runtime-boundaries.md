# Runtime Boundaries

Cline adapts `AGENTS.md` boundaries without copying agent-only workspace rituals.

## PM Gates

| Gate | When | Requires |
|------|------|----------|
| Analysis | Before heavy analysis | Signal routing only |
| Role progression | Continue composer chain | PM approval / `pm_approve_next_role(caseId)` |
| Execution | Physical edits/commands via executor | `pmApproved=true` + `approvalScope` + `allowedFiles` |

- PM is final decision gate.
- "lanjutkan" / "override" continues composer role only, not execution.
- "gas" / "jalankan" is ambiguous for high-risk work; clarify scope first.

## Runtime Constraints

- `HERMES_AUTONOMOUS_ENABLED=true` — can autonomous execution but PM (the user) is the final decision gate.
- PM is final decision gate.
- Git commit/stage only when PM explicitly asks.
- High-risk domain actions (stock cutover, RBAC change, schema change, tenant isolation) are blocked unless PM explicitly approves a scoped plan.
- `tenant_assistant` role is spec-defined, not necessarily implemented.
- C-013/C-014/C-015 are closed; C-016 is backlog unless PM activates.
- Match the actual shell/tool environment.
- Validate mechanical output once at the end, not per file.

## Chat Event Capture

Record/promote only meaningful governance events:

- New DEC-xxx/C-xxx decision.
- New evidence discovered.
- Task state change: completed, failed, blocked.
- Finding contradicts existing evidence.
- PM decision on domain matters.

Do not record greetings, minor feedback, routine tool output, or secrets.

Privacy: never record secrets, tokens, credentials, tenant PII. Redact before recording.

If finding touches rbac/tenant/stock/payment/schema: call `composer_chain(question, role="audit")` after recording.

Source labels: `task_completed`, `task_failed`, `finding_discovered`, `pm_decision`, `followup_needed`, `evidence_candidate`.

## Cline Workspace Reality

- Do not create Nous workspace plans unless PM explicitly asks.
- If a task needs a paper trail, prefer the smallest relevant `.clinerules/` or docs change requested.
- Composer/executor raw outputs are internal evidence; final answer is synthesized.