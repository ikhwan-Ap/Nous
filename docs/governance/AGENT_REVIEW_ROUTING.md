# Agent Review Routing

Definisi review order, gate, dan verdict chain untuk mission multi-agent. Reviewer tidak meng-approve final action; reviewer memberikan verdict yang kemudian divalidasi oleh Hermes dan PM.

## Status

```txt
AGENT_REVIEW_ROUTING: V0_1
MODE: READ_ONLY_PLANNING
NO_AUTONOMOUS_EXECUTION
PHASE_4_RUNTIME: NOT_ENABLED
```

## Authority References

- framework/compat/bmad/BMAD_REVIEW_GATE_ADAPTER.md — Default 3-agent review gate
- framework/compat/bmad/BMAD_HANDOFF_MINIMAL.md — Handoff format yang masuk review
- AGENT_BRIEF_TEMPLATE.md — Brief yang menghasilkan handoff
- AGENT_HANDOFF_INTAKE.md — Format handoff yang direview
- AGENT_COLLISION_RULES.md — Collision check sebelum review

## Verdict Values

| Verdict | Meaning | Hermes Action | PM Action |
|---|---|---|---|
| PASS | All evidence meets criteria | Record verdict; PM may consider approval | PM may approve next step |
| PASS_WITH_FOLLOW_UPS | Critical evidence met, non-critical deferred | Record verdict + register follow-ups as pending tasks | PM must schedule follow-up checks before promotion |
| BLOCKED | Missing critical evidence or governance violation | Block action, record reason, escalate PM | PM reviews and decides unblock or cancel |
| FAIL | Evidence contradicts claims or criteria not met | Block action, return to previous worker | PM may reassign or cancel |

## Review Gate Flow

```txt
Worker completes scope → submits handoff (AGENT_HANDOFF_INTAKE.md)
  ↓
Hermes validates intake format + completeness
  ↓
Hermes checks collision (AGENT_COLLISION_RULES.md)
  ↓
Hermes routes to Reviewer-1 (per brief review order)
  ↓
Reviewer-1 evaluates evidence → returns verdict
  ↓
If verdict = PASS / PASS_WITH_FOLLOW_UPS:
  → Hermes routes to Reviewer-2 (if configured in brief)
  → Reviewer-2 cross-checks → returns verdict
  → If both PASS → Hermes records, notify PM
  → If Reviewer-2 BLOCKED → Hermes blocks, escalate PM
  ↓
If verdict = BLOCKED / FAIL:
  → Hermes blocks, records reason, notifies PM
  → PM decides: reassign, cancel, or override
  ↓
PM final decision:
  → Approve → action proceeds (within allowed scope)
  → Override → PM writes override in FINAL_DECISIONS.md
  → Reject → action does not proceed
```

## Review Order Templates

### Template A: Simple Single Review (Low Risk)

```txt
Mission Risk: low
Review Chain:
  Worker → Reviewer-1 → Hermes → PM
Reviewer-1: W-002 (R-REV) or W-003 (R-QA)
Gate: Single pass required
PM Escalation: Only if BLOCKED / FAIL
```

### Template B: Dual Review (Medium Risk)

```txt
Mission Risk: medium
Review Chain:
  Worker → Reviewer-1 (R-REV) → Reviewer-2 (R-QA) → Hermes → PM
Reviewer-1: Evidence completeness + scope check
Reviewer-2: Policy match (P-001 s/d P-013) + risk register check
Gate: Both reviewers PASS atau PASS_WITH_FOLLOW_UPS
PM Escalation: If any BLOCKED / FAIL, atau jika follow-ups belum diselesaikan sebelum promotion
```

### Template C: Full Chain (High Risk)

```txt
Mission Risk: high
Review Chain:
  Worker → Reviewer-1 (R-REV) → Reviewer-2 (R-QA) → Reviewer-3 (R-RISK) → Hermes → PM
Reviewer-1: Evidence completeness + scope check
Reviewer-2: Policy match + risk register check + audit ledger entry
Reviewer-3: Final risk assessment + PM escalation trigger verification
Gate: All reviewers PASS atau PASS_WITH_FOLLOW_UPS
PM Escalation: Always notify PM, PM must approve before promotion
```

### Template D: Critical Risk (PM Always)

```txt
Mission Risk: critical
Review Chain:
  Worker → Reviewer-1 → Reviewer-2 → Reviewer-3 → Hermes → PM (mandatory)
Gate: All reviewers PASS + PM explicit approval
PM Escalation: Automatic, PM must approve before ANY next step
Note: Even if all reviewers PASS, PM approval is gate, not optional.
```

## Review Evidence Requirements

| Evidence | Required for PASS | Required for PASS_WITH_FOLLOW_UPS | BLOCKED/FAIL if Missing |
|---|---|---|---|
| File path + line reference | Yes | Yes | Yes |
| Command output / dry-run | Yes | At least dry-run planned | Yes (if code touched) |
| Test / lint / typecheck | Yes | At least lint planned | Yes (if code scaffold) |
| Policy match (P-001 s/d P-013) | Yes (no violation) | Yes (violation documented + escalated) | Yes (if risk area) |
| Decision ID from FINAL_DECISIONS.md | Yes | Yes | Yes (if decision referenced) |
| Audit case ID | Yes | Yes | Yes |

## Reviewer Must NOT

```txt
- Do not approve final action directly.
- Do not modify FINAL_DECISIONS.md.
- Do not override Hermes phase gates.
- Do not mark BLOCKED/FAIL as PASS to avoid escalation.
- Do not skip evidence requirements.
- Do not delegate review to another worker tanpa Hermes reassignment.
- Do not review work yang mereka sendiri kerjakan (conflict of interest).
```

## Reviewer Must Do

```txt
- Review all evidence independently.
- Verify file path + line references against actual code/docs.
- Check phase alignment per PHASE_GATE_CHECKLIST.md.
- Check policy match per PHASE_4_RISK_POLICY_MATRIX_DRAFT.md.
- Record findings in AGENT_AUDIT_LEDGER.md.
- Raise verdict clearly with reasoning.
- Escalate any ambiguity or scope drift to Hermes/PM.
```

## Review Time Limits

| Mission Risk | Review Time Budget |
|---|---|
| low | 1 review cycle (synchronous) |
| medium | 2 review cycles |
| high | 3 review cycles |
| critical | Unlimited cycles until PM approves |

## Example Review Routing (C-013 Stock Divergence)

```txt
Mission Risk: medium
Template: B (Dual Review)

Chain:
  W-001 (R-PLAN) → H-C013-001
  ↓
  W-002 (R-REV) reviews evidence + scope → PASS
  ↓
  W-003 (R-QA) reviews policy + risk → PASS_WITH_FOLLOW_UPS (G-001, G-002 noted)
  ↓
  Hermes records: PASS_WITH_FOLLOW_UPS
  ↓
  PM notified: "C-013 analysis complete. Follow-ups: PM review divergence report (G-001), frontend stockOnHand plan (G-002). Approve to proceed?"
```

## Hermes Verdict

```txt
AGENT_REVIEW_ROUTING_V0_1_READY
READ_ONLY_PLANNING_MODE
PHASE_4_RUNTIME_NOT_ENABLED
REVIEWER_CANNOT_APPROVE_FINAL_ACTION
```
