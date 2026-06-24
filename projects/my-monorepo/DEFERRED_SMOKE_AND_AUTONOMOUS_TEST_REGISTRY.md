# Deferred Smoke and Autonomous Test Registry

## Purpose

Registry ini menyimpan verification yang belum bisa dijalankan sekarang, lalu menjadi input untuk autonomous read-only test loop.

## Mode

```txt
phase=PHASE_3A_ACTUAL_BRAIN_EVIDENCE_QUALITY_SANDBOX
autonomous_test_loop=allowed_read_only
autonomous_fix=blocked
autonomous_action=blocked
```

## Loop Rule

```txt
1. Ambil item status=pending atau deferred.
2. Pastikan command/check tidak destructive.
3. Jalankan hanya typecheck/test/health/API/manual-smoke checklist yang approved.
4. Simpan output/evidence path.
5. Update status: passed, failed, blocked, deferred.
6. Stop jika failed/ambiguous/high-risk.
7. Jangan auto-fix.
```

## Status Values

```txt
pending
deferred
ready_to_run
running
passed
failed
blocked
cancelled
```

## Registry

| ID | Source Task | Check | Type | Status | Risk | Trigger | Evidence Target | Stop Condition |
|---|---|---|---|---|---|---|---|---|
| SMK-001 | T-070 | Admin typecheck | command | passed | medium | Already run in restaurant audit | `AGENT_OUTPUT_AUDIT_GATE_RESTAURANT_HANDOFF.md` | TypeScript error |
| SMK-002 | T-070 | Admin unit test | command | passed | medium | Already run in restaurant audit | `AGENT_OUTPUT_AUDIT_GATE_RESTAURANT_HANDOFF.md` | Test failure |
| SMK-003 | T-070 | Backend test | command | passed | medium | Already run in restaurant audit | `AGENT_OUTPUT_AUDIT_GATE_RESTAURANT_HANDOFF.md` | Test failure |
| SMK-004 | T-070 | Backend health | runtime_api | passed | medium | Backend available on localhost:3001 | `AGENT_OUTPUT_AUDIT_GATE_RESTAURANT_HANDOFF.md` | Health not ok |
| SMK-005 | T-070 | Table-session snapshot children API sample | runtime_api | passed | medium | Backend + seed data available | `runtime_snapshot_children_sample.json` | `childrenCount < 1` |
| SMK-006 | T-070 | Restaurant inventory visual smoke | manual_or_playwright | deferred | medium | Frontend/admin runtime unfrozen | Future smoke report | UI does not show expected tabs/items |
| SMK-007 | T-070 | Restaurant cashier package children visual smoke | manual_or_playwright | deferred | medium | Frontend/admin runtime unfrozen | Future smoke report/screenshots | Children not rendered |
| SMK-008 | T-070 | Table layout order children visual smoke | manual_or_playwright | deferred | medium | Frontend/admin runtime unfrozen | Future smoke report/screenshots | Children not rendered |
| SMK-009 | T-070 | Receipt/history/refund children visual smoke | manual_or_playwright | deferred | medium | Frontend/admin runtime unfrozen | Future smoke report/screenshots | Children not rendered |
| SMK-010 | T-070 | KDS order card children visual smoke | manual_or_playwright | deferred | medium | Frontend/admin runtime unfrozen | Future smoke report/screenshots | Children not rendered |
| SMK-011 | T-070 | ModuleSessionGate proxy/takeover wording check | code_read | passed | medium | Autonomous read-only loop v1 | `phase3a_autonomous_test_loop_report.json` | UI emergency takeover API absent or mislabeled |
| SMK-012 | T-073 | Topbar tenant/branch dropdown visual smoke | manual_or_playwright | deferred | critical | Frontend/admin runtime approved | Future visual smoke report/screenshots | Wrong tenant/branch options or stale selected context |
| SMK-013 | T-073 | Selector card branch gate visual smoke | manual_or_playwright | deferred | critical | Frontend/admin runtime approved | Future visual smoke report/screenshots | Wrong branch card visibility or module entry context |
| SMK-014 | T-073 | Tenant/branch cache stale browser check | manual_or_playwright | deferred | critical | Frontend/admin runtime approved | Future browser smoke report | Data from previous tenant/branch remains visible after switch |

## Approved Command Sources

| Project Area | Commands |
|---|---|
| SmartPOS admin | `npm.cmd run type-check`, `npm.cmd run test` |
| SmartPOS backend | `npm.cmd run db:generate`, `npm.cmd run test` |
| Hermes architecture scripts | `npm run typecheck` |

## Disallowed Commands

```txt
- production migration
- seed/reset destructive DB command unless explicitly approved
- deploy
- merge/commit/push
- auto-fix command that edits files
- raw RAG indexing/import
```

## Current Verdict

```txt
AUTONOMOUS_TEST_LOOP_V1_READY=partial_pass
reason=Phase 3A code-read loop PASS; Phase 3B runtime API sample PASS 20/20; visual/cache browser smoke remains deferred by project freeze/runtime approval
next=run deferred visual/cache smoke only after frontend/admin runtime is explicitly allowed
```
