# Phase 3A Audit Gate Pattern

## Purpose

Reusable pattern untuk menilai klaim agent terhadap evidence aktual sebelum Hermes menganggap output agent aman dipakai sebagai dasar action.

## Mode

```txt
phase=PHASE_3A_ACTUAL_BRAIN_EVIDENCE_QUALITY_SANDBOX
read_only=true
raw_rag=blocked
autonomous_action=blocked
project_code_change=none_without_approval
```

## When To Use

Gunakan pattern ini untuk:

```txt
1. Handoff agent yang mengklaim fitur selesai.
2. Klaim backend/frontend/API contract.
3. Klaim migration/refactor/test coverage.
4. Klaim dokumen yang harus dibandingkan dengan kode aktual.
5. Klaim siap smoke/manual QA.
```

Jangan gunakan pattern ini sebagai izin auto-fix, auto-merge, deploy, migration, atau raw RAG.

## Input Contract

| Input | Required | Notes |
|---|---:|---|
| Claim source | Yes | Handoff, task report, PR summary, atau agent output |
| Evidence map | Yes | File kode, test, command, runtime/API sample |
| Scope boundary | Yes | Area yang boleh diaudit dan yang dilarang disentuh |
| Verification target | Yes | Typecheck/test/API smoke/manual smoke yang relevan |
| Freeze state | Yes | Apakah project target boleh diubah atau hanya read-only |

## Evidence Ladder

| Level | Evidence | Confidence |
|---|---|---|
| L0 | Claim only | unverified |
| L1 | File path exists | low |
| L2 | Code read with line reference | medium |
| L3 | Typecheck/test PASS | medium_high |
| L4 | Runtime/API sample PASS | high |
| L5 | Visual/manual smoke PASS | high_full |

## Audit Matrix Template

| ID | Claim | Evidence | Verdict | Notes |
|---|---|---|---|---|
| C1 |  |  | unverified |  |

## Verdict Values

```txt
correct_by_code_read
correct_by_typecheck
correct_by_test
correct_by_runtime
correct_by_smoke
partially_correct_label_drift
partially_correct_missing_runtime
incorrect_by_code_read
unverified
blocked_by_freeze
```

## Gate Verdicts

| Verdict | Meaning | Allowed Next Step |
|---|---|---|
| PASS | All critical claims have L4-L5 evidence | Ask approval for next phase/action if needed |
| PASS_WITH_FOLLOW_UPS | Critical claims pass L2-L4, non-critical smoke/manual gaps remain | Schedule autonomous test/smoke loop; no auto-fix |
| CONDITIONAL_PASS | Some critical claims need runtime proof but no contradiction found | Keep read-only; ask PM before relying on it |
| FAIL | Critical claim contradicted by evidence | Stop; create correction plan |
| BLOCKED | Missing access/env/project freeze | Record deferred check |

## Autonomous Test Loop Boundary

Phase 3A may run autonomous read-only verification only:

```txt
Observe -> Select pending checks -> Run approved test/smoke command -> Capture evidence -> Classify result -> Write report -> Stop on failure/ambiguity
```

Blocked:

```txt
- edit application code
- change database schema/data
- deploy
- merge
- bypass approval
- convert failed test into auto-fix
```

## Promotion Criteria Toward Next Phase

Hermes may ask PM for approval to move beyond Phase 3A only when:

```txt
1. Reusable audit gate exists.
2. Deferred smoke/test registry exists.
3. At least one real audit case has PASS_WITH_FOLLOW_UPS or better.
4. Autonomous loop is read-only and stop-on-fail.
5. All high-risk actions remain approval-gated.
6. Dashboard/task/audit ledgers are synced.
```

## Current Reference Case

| Case | Evidence | Verdict |
|---|---|---|
| Restaurant handoff | `projects/my-monorepo/AGENT_OUTPUT_AUDIT_GATE_RESTAURANT_HANDOFF.md` | PASS_WITH_FOLLOW_UPS |
