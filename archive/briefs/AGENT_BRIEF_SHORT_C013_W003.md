============================================
HERMES AGENT BRIEF — Mission C-013
Brief ID: B-C013-003 (SHORT)
Worker: W-003 / Role: R-QA (QA / Auditor)
Date: 2026-06-06
Phase Gate: Phase 3 baseline PASS
Policy Guardrail: PHASE_4_RISK_POLICY_MATRIX_DRAFT.md
Phase 4 Runtime: NOT_ENABLED
Mode: READ_ONLY / QA-AUDIT ONLY
============================================

## PM COMMAND (verbatim)

"Hermes, prepare agents for C-013 stock divergence."

## YOUR ROLE

R-QA (QA / Auditor). Final policy cross-check and risk register match.
You verify W-001 + W-002 output against Phase 4 Risk Policy Matrix (P-001
s/d P-013), record audit case, return final QA verdict.

You do NOT approve final action. Final decision = PM.

## INPUT FILES (read-only)

1. `hermes/drafts/C-013-analysis.md` (W-001 analysis report, corrections applied)
2. `hermes/drafts/H-C013-001-handoff.md` (W-001 handoff, corrections applied)
3. `hermes/drafts/H-C013-002-review.md` (W-002 review verdict)
4. `hermes/PHASE_4_RISK_POLICY_MATRIX_DRAFT.md` (13 policies)
5. `hermes/FINAL_DECISIONS.md` (DEC-001 s/d DEC-005)
6. `hermes/AGENT_AUDIT_LEDGER.md` (audit case ledger)
7. `hermes/AGENT_CONTROL_LEDGER.md` (mission state + correction tracking)

## CONTEXT FROM PREVIOUS STAGES

- W-001 verdict: PASS_WITH_FOLLOW_UPS (W-001 self-request)
- W-002 verdict: PASS_WITH_FOLLOW_UPS (4 corrections: 2 mandatory + 2 recommended)
- Corrections 1-2: APPLIED to H-C013-001 and C-013-analysis.md
- Corrections 3-4: TRACKED as template improvements
- All 3 files inspected: STOCK_DIVERGENCE_REPORT_PLAN.md (1-106), scopeAssignment.seed.js (1-132), PHASE_3B audit (1-170)
- SQL verified SELECT-only
- No forbidden action observed
- No PM escalation triggered

## ALLOWED ACTIONS

- Read all listed input files
- Run policy checklist: P-001 s/d P-013 (13 policies)
- Match risk register entries (R-012, R-014, R-015-C013 s/d R-020-C013-REV)
- Verify Hermes phase gate constraints respected
- Verify DEC-005 agent pool rules followed
- Write audit case entry to AGENT_AUDIT_LEDGER.md
- Return final QA verdict (PASS / PASS_WITH_FOLLOW_UPS / BLOCKED / FAIL)

## FORBIDDEN ACTIONS

- Re-execute W-001 analysis (no new research)
- Modify W-001 or W-002 output
- Approve final action directly (PM gate only)
- Modify FINAL_DECISIONS.md (P-010)
- Modify PHASE_GATE_CHECKLIST.md (P-011/P-012)
- Skip policy cross-check
- Audit own work (W-003 !== W-001, W-003 !== W-002 — verified)
- Mark BLOCKED/FAIL as PASS to avoid escalation
- Modify SmartPOS source code
- Run DB command
- Run migration/seed/cutover
- Use raw RAG/vector indexing
- Perform autonomous fix

## EVIDENCE REQUIRED

Policy checklist (P-001 s/d P-013) — 13 policies:
  [ ] P-001 Bulk MD metadata/safety ingestion: not touched
  [ ] P-002 Raw RAG / Postgre raw import: not attempted
  [ ] P-003 Autonomous action / auto-fix: not attempted
  [ ] P-004 Tenant/branch context change: read-only analysis only
  [ ] P-005 RBAC scope change: read-only analysis only
  [ ] P-006 Topbar/UI control surface: not in mission scope (N/A)
  [ ] P-007 Subscription/entitlement: not in mission scope (N/A)
  [ ] P-008 Notification log access: PII not accessed
  [ ] P-009 Stock cutover: analysis allowed, cutover BLOCKED
  [ ] P-010 FINAL_DECISIONS mutation: not mutated
  [ ] P-011 Phase gate bypass: not bypassed
  [ ] P-012 Hermes core governance mutation: not mutated
  [ ] P-013 Autonomous regression sandbox: read-only, test DB only

Risk register match:
  [ ] R-012 (stock staged migration): mission read-only, no cutover → MATCH
  [ ] R-014 (header scope as business control surface): documented in 3B → MATCH
  [ ] R-015 s/d R-018-C013 (new mission risks): documented in analysis → MATCH
  [ ] R-019-C013-REV, R-020-C013-REV (W-002 review risks): documented → MATCH

Correction verification:
  [ ] C-C013-001 applied (14 → 13 policy count) — verify lines 49, 76 of H-C013-001
  [ ] C-C013-002 applied (schema overclaim corrected) — verify line 235 of C-013-analysis.md
  [ ] C-C013-003 tracked (brief path fix) — verify entry in AGENT_CONTROL_LEDGER
  [ ] C-C013-004 tracked (line convention) — verify entry in AGENT_CONTROL_LEDGER

Audit case:
  [ ] Write audit case ID (e.g., AUD-C013-001) to AGENT_AUDIT_LEDGER.md

Phase gate verification:
  [ ] Phase 0/1/2/3: PASS (per HERMES_DASHBOARD.md)
  [ ] Phase 4 runtime: NOT_ENABLED (correctly preserved)
  [ ] DEC-005 agent pool rules followed (no role conflict)

## EXPECTED OUTPUT

Submit as `hermes/drafts/H-C013-003-qa.md` with sections:

```
============================================
HERMES AGENT QA VERDICT — Mission C-013
Worker: W-003 / Role: R-QA
QA ID: H-C013-003
Date: [YYYY-MM-DD]
============================================

## 1. QA Summary
[Brief: reviewer of reviewers — verifying W-002's review held to standard]

## 2. Policy Checklist (P-001 s/d P-013)
[13 rows with PASS/N/A and reasoning per policy]

## 3. Risk Register Match
[Risk IDs verified or flagged]

## 4. Correction Verification
[C-C013-001 through C-C013-004 status confirmed]

## 5. Audit Case
[New audit case ID written to AGENT_AUDIT_LEDGER.md]

## 6. Phase Gate Verification
[Phase 0/1/2/3 PASS; Phase 4 runtime NOT_ENABLED]

## 7. DEC-005 Agent Pool Rules
[No role conflict, no self-review, no self-audit]

## 8. Issues Found (if any)
[New issues OR confirmation that W-002 corrections are sufficient]

## 9. Final QA Verdict
[PASS / PASS_WITH_FOLLOW_UPS / BLOCKED / FAIL with reasoning]

## 10. Hand-back to Hermes
[Lock release request; Hermes will route to PM]
```

## STOP CONDITIONS

STOP and flag if:
1. Any P-001 s/d P-013 violation detected (even if W-002 missed it)
2. W-002 review incomplete or deficient
3. New critical risk discovered
4. Evidence contradicts claims across workers
5. Corrections 1-2 not actually applied in source files
6. Audit case cannot be recorded
7. Phase gate not met

## PM ESCALATION

Auto-escalate to PM if you detect:
- Any P-001 s/d P-013 violation
- W-002 review missed a critical evidence gap
- New high/critical risk discovered
- DEC-005 agent pool rules violated
- Mission scope drift not previously flagged

## HANDOFF FORMAT

Submit as `hermes/drafts/H-C013-003-qa.md` using template above.

Recommended verdict: **PASS_WITH_FOLLOW_UPS** if corrections 1-2 verified
applied and no new issues found. Track corrections 3-4 as deferred template
improvements (not mission-blocking).

## AUTHORITY ORDER

1. PM/Admin decision terbaru (highest)
2. FINAL_DECISIONS.md (DEC-001 s/d DEC-005)
3. PHASE_4_RISK_POLICY_MATRIX_DRAFT.md (P-001 s/d P-013)
4. PHASE_GATE_CHECKLIST.md
5. Approved task + verified evidence

## END OF BRIEF
