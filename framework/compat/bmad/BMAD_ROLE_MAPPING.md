# BMAD Role Mapping for Hermes

## Real Role Mapping

| Role | Responsibilities | Allowed Actions | Blocked Actions |
|---|---|---|---|
| **Agent-1** Architect / Planner / Thinking | Design, planning, analysis, thinking | Create drafts, proposals, plans, analysis, reasoning | Execute code, deploy, merge, modify SmartPOS source, mutate Hermes core governance files without approval |
| **Agent-2** Executor / Programmer | Implement, code, test, execute | Implement approved plans, write code, run tests within sandbox, update `TASK_LEDGER` with execution status | Approve final action, modify `FINAL_DECISIONS.md`, bypass Agent-3 review, enable autonomous action, raw RAG |
| **Agent-3** QA / Reviewer / Auditor | Review, test, audit, verify | Review output, verify evidence, raise flags, write audit notes in `AGENT_AUDIT_LEDGER.md`, return verdict (PASS, PASS_WITH_FOLLOW_UPS, BLOCKED, FAIL) | Approve final action directly, modify `FINAL_DECISIONS.md`, override Hermes phase gates |
| **PM/User** Final Approval | Decision authority, risk acceptance, scope control | Approve/reject plans, approve/reject high-risk actions, update `FINAL_DECISIONS.md`, promote/demote phase gates | Delegate final approval to agents without explicit written decision |
| **Hermes** Governance / Memory / Authority / Risk Gate / Orchestrator | Maintain `ACTIVE_STATE.md`, `TASK_LEDGER.md`, `RISK_REGISTER.md`, `PHASE_GATE_CHECKLIST.md`, `AGENT_AUDIT_LEDGER.md` | Read all memory, update tracking status, enforce phase gates, record evidence | Autonomously change final decisions, autonomously promote phases, autonomously approve high-risk actions |

## Allowed / Blocked Matrix

| Action | Agent-1 | Agent-2 | Agent-3 | PM/User | Hermes |
|---|---|---|---|---|---|
| Create draft plan | Yes | Yes | Yes | Yes | Read-only |
| Write analysis report | Yes | Yes | Yes | Yes | Read-only |
| Write sandbox code | No | Yes | No | No | Read-only |
| Execute sandbox test | No | Yes | No | No | Read-only |
| Review output / evidence | Yes | Yes | Yes | Yes | Read-only |
| Write audit note | Yes | Yes | Yes | Yes | Yes |
| Return PASS/FAIL verdict | No | No | Yes | Yes | Read-only |
| Approve final action | No | No | No | Yes | No |
| Update `FINAL_DECISIONS.md` | No | No | No | Yes | No |
| Update `ACTIVE_STATE.md` | No | No | No | No | Yes |
| Update `TASK_LEDGER.md` | Yes (status tracking) | Yes (status tracking) | Yes (status tracking) | Yes | Yes |
| Enable raw RAG | No | No | No | No | No |
| Enable autonomous action | No | No | No | No | No |
| Modify SmartPOS source | No | No | No | No | No |
| Deploy / migrate / seed | No | No | No | No | No |

## Conflict Resolution

If an agent attempts an action outside their allowed scope:
1. Hermes blocks the action.
2. Hermes records the attempt in `AGENT_AUDIT_LEDGER.md`.
3. Agent-3 raises a BLOCKED verdict.
4. PM/User decides final approval if the action is contested.
