# Agent Handoff Intake

Format intake ini dipakai worker untuk menyerahkan hasil ke next reviewer atau ke Hermes. Format ini memastikan setiap handoff punya evidence, verdict, dan PM escalation trigger yang jelas.

## Status

```txt
AGENT_HANDOFF_INTAKE: V0_1
MODE: READ_ONLY_PLANNING
NO_AUTONOMOUS_EXECUTION
PHASE_4_RUNTIME: NOT_ENABLED
```

## Authority References

- framework/compat/bmad/BMAD_HANDOFF_MINIMAL.md — Default 3-agent handoff pattern
- AGENT_BRIEF_TEMPLATE.md — Per-agent brief yang menghasilkan handoff ini
- AGENT_REVIEW_ROUTING.md — Review chain yang menerima handoff ini
- AGENT_COLLISION_RULES.md — Collision check sebelum handoff diterima

## Intake Format (Universal)

```txt
============================================
HERMES AGENT HANDOFF — Mission [MISSION_ID]
Worker: [W-XXX] / Role: [R-ROLE]
Handoff ID: [H-XXX]
Date: [YYYY-MM-DD HH:MM:SS]
============================================
```

## Section 1: Mission Alignment

```txt
Mission ID: [ID]
PM Command (verbatim): "[what PM said]"

Brief Alignment Check:
- [ ] Brief ID: [B-XXX]
- [ ] Worker ID matches assignment: yes / no
- [ ] Role matches assignment: yes / no
- [ ] Scope completed within brief: yes / no

If any "no" → STOP, return to Hermes for reassignment.
```

## Section 2: What Was Done

```txt
Summary (max 5 bullets):
1. [Action taken]
2. [File inspected / analysis performed]
3. [Evidence gathered]
4. [Risk identified]
5. [Decision made / assumption documented]

No prose narrative. Bullets only. Each bullet must link to evidence.
```

## Section 3: Files Inspected

```txt
| File Path | Lines Inspected | Purpose | Evidence |
|---|---|---|---|
| [path] | [line range] | [what worker looked for] | [L0 evidence] |
```

Requirement: minimal satu file path + line reference (L0 evidence ladder).

## Section 4: Evidence Attached

```txt
| Evidence Type | Present | Path / Output | Verdict |
|---|---|---|---|
| File path + line reference | [ ] yes [ ] no | [path] | required |
| Command output / dry-run | [ ] yes [ ] no | [path or stdout] | required if code touched |
| Test / lint / typecheck result | [ ] yes [ ] no | [path] | required if code scaffold |
| Runtime API sample (read-only) | [ ] yes [ ] no | [path] | required if API involved |
| Policy match check (P-001 s/d P-013) | [ ] yes [ ] no | [notes] | required if risk area touched |
| Visual / cache / smoke | [ ] yes [ ] no | [path] | deferred pending runtime |
```

## Section 5: Allowed vs Forbidden Actions Check

```txt
Actions Performed:
- [ ] All actions were in brief "Allowed" list: yes / no
- [ ] No action from brief "Forbidden" list was performed: yes / no
- [ ] No policy P-001 s/d P-013 was violated: yes / no

If any "no" → STOP, escalate PM (per AGENT_BRIEF_TEMPLATE.md Section 7).
```

## Section 6: Risks Identified

```txt
| Risk ID | Risk Description | Severity | Mitigation | Status |
|---|---|---|---|---|
| [R-XXX or new] | [description] | [low/medium/high/critical] | [what worker did] | [recorded/escalated] |
```

New risks discovered during mission:
- Wajib dicatat di handoff
- Wajib masuk ke RISK_REGISTER.md (via Hermes)
- Jika severity high/critical → PM escalation trigger otomatis

## Section 7: Known Gaps / Follow-ups

```txt
| Gap ID | Description | Owner | Schedule |
|---|---|---|---|
| [G-XXX] | [what remains undone or deferred] | [worker/reviewer/PM] | [when] |
```

Requirement: setiap gap harus punya owner dan schedule. Tidak boleh open-ended.

## Section 8: Verdict Request

```txt
Worker requests verdict:
[ ] PASS — all evidence meets criteria, no gaps block mission
[ ] PASS_WITH_FOLLOW_UPS — critical evidence met, non-critical deferred
[ ] BLOCKED — governance violation or missing critical evidence
[ ] FAIL — evidence contradicts claims or criteria not met

Reasoning (1-3 sentences): [why this verdict]
```

## Section 9: PM Escalation Check

```txt
PM Escalation Triggers Fired:
- [ ] None
- [ ] P-001 touched without safety batch
- [ ] P-002 raw RAG attempted
- [ ] P-003 autonomous action attempted
- [ ] P-004 tenant/branch context modified
- [ ] P-005 RBAC scope modified
- [ ] P-006 topbar/UI touched without visual smoke
- [ ] P-007 subscription/entitlement modified
- [ ] P-008 notification log touched without PII audit
- [ ] P-009 stock cutover attempted
- [ ] P-010 FINAL_DECISIONS mutation attempted
- [ ] P-011 phase gate bypass
- [ ] P-012 Hermes core governance mutation
- [ ] P-013 sandbox rule violated (non-test DB)
- [ ] New high/critical risk discovered
- [ ] Scope drift detected
- [ ] Evidence missing for required item

If any checked → PM must be notified before next step.
```

## Section 10: Lock Release Request

```txt
Lock ID: [L-XXX]
Status: [completed / aborted / blocked]

Hermes action:
[ ] Release lock
[ ] Transfer lock to [next worker/reviewer]
[ ] Extend lock (duration: [time])
[ ] Block mission (reason: [text])
```

## Handoff Routing

```txt
After intake complete:
1. Hermes validates format completeness.
2. Hermes checks collision (AGENT_COLLISION_RULES.md).
3. Hermes routes to next reviewer per AGENT_REVIEW_ROUTING.md.
4. Reviewer evaluates evidence, returns verdict.
5. Hermes records verdict in AGENT_CONTROL_LEDGER.
6. If PM escalation triggered → PM notified.
7. Locks released or transferred accordingly.
```

## Example Intake (C-013 Stock Divergence — Planner)

```txt
============================================
HERMES AGENT HANDOFF — Mission C-013
Worker: W-001 / Role: R-PLAN
Handoff ID: H-C013-001
Date: 2026-06-06 16:30:00
============================================

Mission ID: C-013
PM Command (verbatim): "Hermes, prepare agents for C-013 stock divergence."

Brief Alignment Check:
- [x] Brief ID: B-C013-001
- [x] Worker ID matches assignment: yes
- [x] Role matches assignment: yes
- [x] Scope completed within brief: yes

What Was Done:
1. Read STOCK_DIVERGENCE_REPORT_PLAN.md (lines 1-106)
2. Read scopeAssignment.seed.js (lines 1-50) for tenant context
3. Analyzed read-only SQL sketch for divergence columns
4. Generated analysis report draft
5. Documented tenant/branch scope assumption

Files Inspected:
| File Path | Lines | Purpose | Evidence |
|---|---|---|---|
| projects/my-monorepo/STOCK_DIVERGENCE_REPORT_PLAN.md | 1-106 | Understand divergence plan | L0 |
| projects/my-monorepo/scopeAssignment.seed.js | 1-50 | Tenant/branch context | L0 |

Evidence:
| Type | Present | Path | Verdict |
|---|---|---|---|
| File path + line reference | yes | see above | required |
| Policy match (P-009) | yes | stock cutover BLOCKED | required |
| SQL read-only check | yes | no UPDATE/INSERT/DELETE | required |

Actions Check:
- [x] All allowed: yes
- [x] No forbidden: yes
- [x] No policy violation: yes

Risks:
| ID | Description | Severity | Mitigation | Status |
|---|---|---|---|---|
| R-014 | Product.stock integer truncation risk | medium | Documented in analysis | recorded |

Gaps:
| ID | Description | Owner | Schedule |
|---|---|---|---|
| G-001 | Divergence report not yet reviewed by PM | PM | TBD |
| G-002 | Frontend stockOnHand transition plan needed | PM | TBD |

Verdict Request:
[ ] PASS
[x] PASS_WITH_FOLLOW_UPS — analysis complete, PM review + frontend plan needed
[ ] BLOCKED
[ ] FAIL

Reasoning: Divergence plan analyzed, read-only SQL verified, risks documented. Follow-ups (PM review, frontend transition) non-critical for analysis phase.

PM Escalation: None fired.

Lock Release:
Lock ID: L-C013-001
Status: completed
Hermes: Transfer lock to W-002 (Reviewer)
```

## Hermes Verdict

```txt
AGENT_HANDOFF_INTAKE_V0_1_READY
READ_ONLY_PLANNING_MODE
PHASE_4_RUNTIME_NOT_ENABLED
```
