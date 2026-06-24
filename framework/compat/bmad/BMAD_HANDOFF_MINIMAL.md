# BMAD Minimal Handoff Template

## Purpose

Standard handoff format between Agent-1, Agent-2, and Agent-3 within Hermes Phase 3 sandbox.

## Agent-1 → Agent-2 Handoff (Planning)

```txt
From: Agent-1 (Architect/Planner)
To: Agent-2 (Executor/Programmer)
Hermes Task ID: [T-XXX]

## Scope
[What Agent-2 is allowed to do]

## Forbidden
[What Agent-2 must NOT do]

## Evidence Attached
- Analysis file: [path]
- Decision reference: [FINAL_DECISIONS.md ID]
- Risk reference: [RISK_REGISTER.md ID]

## Proposed Plan
1. Step A
2. Step B
3. Step C

## Verification Criteria
- [ ] Criterion 1
- [ ] Criterion 2

## Stop Conditions
- If any step violates Forbidden scope → STOP, escalate to Agent-3.
- If evidence is missing or ambiguous → STOP, return to Agent-1.
- If new risk is discovered → STOP, record in RISK_REGISTER.md.
```

## Agent-2 → Agent-3 Handoff (Execution)

```txt
From: Agent-2 (Executor/Programmer)
To: Agent-3 (QA/Reviewer/Auditor)
Hermes Task ID: [T-XXX]

## What Was Done
[Summary of implementation]

## Files Modified
- [path] (reason)

## Evidence
- Test result: [PASS/FAIL]
- Typecheck result: [PASS/FAIL]
- Runtime sample result: [PASS/FAIL]
- Command outputs: [paths]

## Known Gaps / Follow-ups
[What remains deferred or needs future attention]

## Risks Identified
[New risks discovered during execution]
```

## Agent-3 → Hermes/PM Handoff (Review)

```txt
From: Agent-3 (QA/Reviewer/Auditor)
To: Hermes + PM/User
Hermes Task ID: [T-XXX]

## Verdict
[ ] PASS
[ ] PASS_WITH_FOLLOW_UPS
[ ] BLOCKED
[ ] FAIL

## Evidence Checked
- [ ] File path + line references reviewed
- [ ] Test / lint / typecheck results reviewed
- [ ] Risk register updated if needed
- [ ] Audit ledger entry exists

## Findings
[What was correct, what was partially correct, what was incorrect]

## Required Action
- If PASS → PM may approve promotion to next step.
- If PASS_WITH_FOLLOW_UPS → PM must schedule follow-up checks before promotion.
- If BLOCKED → PM must review and decide unblock or cancel.
- If FAIL → Return to Agent-1 or Agent-2 for correction plan.

## Hermes/PM Final Approval
[ ] Approved
[ ] Rejected
Decider: PM/User
Date:
```

## Required Evidence Per Handoff

| Evidence Type | Required? | Source |
|---|---|---|
| File path + line reference | Yes | Code / doc output |
| Test / lint / typecheck result | Yes | CI / local run |
| Command output / API sample | Yes | Runtime evidence |
| Decision ID from FINAL_DECISIONS.md | Yes | Authority reference |
| Risk ID from RISK_REGISTER.md | If applicable | Risk tracking |
| Audit case ID | Yes | AGENT_AUDIT_LEDGER.md |

## Stop Conditions (Universal)

1. **Scope drift detected** → STOP, record in audit ledger.
2. **Evidence missing** → STOP, return to previous agent.
3. **New risk identified** → STOP, record in RISK_REGISTER.md.
4. **Conflict with FINAL_DECISIONS.md** → STOP, escalate to PM.
5. **Phase gate not met** → STOP, do not proceed to next phase.
