# BMAD Review Gate Adapter

## Purpose

Define how the BMAD review gate concept maps into Hermes governance.  
The reviewer does not directly approve final action. The reviewer raises a verdict; Hermes and PM decide the block/approval.

## Verdict Values

| Verdict | Meaning | Allowed Effect |
|---|---|---|
| PASS | All evidence meets criteria | Hermes records verdict; PM may approve promotion to next step |
| PASS_WITH_FOLLOW_UPS | Critical evidence meets criteria, non-critical items deferred | Hermes records follow-ups as pending tasks; PM must schedule follow-up checks before promotion |
| BLOCKED | Action would violate governance or missing critical evidence | Hermes blocks the action and records the block reason; PM reviews and decides unblock or cancel |
| FAIL | Evidence contradicts claims or criteria not met | Hermes blocks the action; return handoff to Agent-1 or Agent-2 for correction plan |

## Gate Flow

```txt
Agent-3 review → raises verdict
  ↓
Hermes validates verdict against:
  - Phase gate status
  - Risk register
  - Final decisions
  - Audit ledger
  ↓
Hermes decides:
  - If PASS → notify PM for approval consideration
  - If PASS_WITH_FOLLOW_UPS → register follow-ups, notify PM, defer promotion
  - If BLOCKED → block action, record reason, escalate to PM
  - If FAIL → block action, return to previous agent
  ↓
PM/User provides final decision:
  - Approve → action proceeds (within allowed scope)
  - Override → PM can override Hermes verdict with written decision in FINAL_DECISIONS.md
  - Reject → action does not proceed
```

## High-Risk Areas Requiring PM Approval

| Area | Trigger | Required Approval |
|---|---|---|
| Raw RAG indexing | Any attempt | PM |
| Autonomous action | Any attempt | PM |
| Change to SmartPOS source code | Any attempt | PM |
| Deploy / migrate / seed / stock cutover | Any attempt | PM |
| Change to Hermes FINAL_DECISIONS.md | Any attempt | PM |
| Phase gate promotion | Gate verdict BLOCKED or CONDITIONAL_PASS | PM |
| High-risk module change (auth, payment, billing, tenant, security) | Any attempt | PM |

## Evidence Requirements for Review Gate

| Evidence | Required for PASS | Required for PASS_WITH_FOLLOW_UPS |
|---|---|---|
| File path + line reference | Yes | Yes |
| Test / lint / typecheck result | Yes | Yes |
| Command output / API sample | Yes | At least code read |
| Decision ID | Yes | Yes |
| Risk ID | Yes (no new risks) | Yes (new risks recorded) |
| Audit case ID | Yes | Yes |

## What Agent-3 Must NOT Do

```txt
- Do not approve final action directly.
- Do not modify FINAL_DECISIONS.md.
- Do not override Hermes phase gates.
- Do not mark a BLOCKED verdict as PASS to avoid escalation.
- Do not skip evidence requirements.
- Do not delegate review to Agent-1 or Agent-2.
```

## What Agent-3 Must Do

```txt
- Review all evidence independently.
- Verify file path + line references against actual code/documentation.
- Check phase alignment per Hermes PHASE_GATE_CHECKLIST.md.
- Record findings in AGENT_AUDIT_LEDGER.md.
- Raise verdict clearly with reasoning.
- Escalate any ambiguity or scope drift to Hermes/PM.
```
