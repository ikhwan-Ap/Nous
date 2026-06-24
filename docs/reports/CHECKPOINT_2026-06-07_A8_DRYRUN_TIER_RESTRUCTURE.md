# Hermes Checkpoint — 2026-06-07 A8 Dry-Run + Tier Restructure

## Status

```txt
CHECKPOINT_A8_DRYRUN_AND_TIER_RESTRUCTURE_DONE
Runtime: ENABLED (HERMES_RUNTIME_ENABLED=true)
Autonomous: OFF (HERMES_AUTONOMOUS_ENABLED=false, posture aman)
WriteAccess: false (executor wiring intentionally absent in A8 dry-run)
```

## Selesai sesi ini

| # | Item | Commit |
|---|------|--------|
| A8 dry-run | `lib/handoff.ts` (proposal + validator + executionReadiness) + `/api/handoff` | `2704cca` |
| S1+S2+S4+S6 | hermes-llm.json restructure (light_simple/light_rag, escalation chain, executor BLOCKED, temperature review) | `84b4418` |
| S5 | `lib/llm-metrics.ts` in-memory + `/api/llm-metrics` (recorded di stage advisor) | `84b4418` |
| task-router | `lib/task-router.ts` (6 complexity level: memory/simple/light_rag/medium/high/execution) | `84b4418` |
| advisor escalation | route-driven escalation chain di `runAdvisorLoop` | `84b4418` |
| /api/compose route | endpoint pakai routeTask + advisor route otomatis | `84b4418` |

## Hasil terukur

```txt
Smoke /api/compose 'cek RBAC cashier role' (runAdvisor: true)
  Sebelum: 4 stage (planner+reviewer+qa+audit) ~73 detik, metric duplikat
  Sesudah: route=light_rag, 1 stage (light_rag), ~7.5 detik, metric akurat (total=1)
Improvement: ~90% lebih cepat
```

## Acceptance terjaga

```txt
"kerjakan C-016" -> mission BLOCKED
                 -> task-router complexity=execution verdict=blocked (route ready, P-003 BLOCKED)
                 -> advisor BLOCKED 0 stage
                 -> handoff validator emit BLOCKED + PM_ACTIVATION_REQUIRED
                 -> executionReadiness ALWAYS ready=false (executor wiring absent by design)
```

## Test

```txt
209/209 unit test PASS (mission/context/advisor/handoff/task-router/llm-metrics/persona/quiet/rationale/orchestrator/awareness/...)
tsc --noEmit PASS
```

## Open items

| Item | Status | Catatan |
|------|--------|---------|
| Wire task-router ke orchestrator (path `answerWithHermesV2`) | pending | sekarang task-router cuma kewire di `/api/compose`; orchestrator langsung pakai jalur lama |
| S3 memory pre-route cache | pending | konfirmasi PM apakah perlu lapisan tambahan atau cukup recallMemory existing |
| /compose command di Telegram | pending | opsional, tinggal panggil /api/compose dari handler |
| A8 lift dari dry-run | DEFERRED | butuh executor wiring + flag autonomous=true secara terkontrol |

## Posture tetap

```txt
runtime ENABLED, mode analysis_with_policy
PM = gate akhir untuk semua write
P-003 / autonomous: OFF (PM disengaja)
A8 dry-run: executor wiring HARDCODED ABSENT; readiness().ready = false
HERMES_MISSION_BOUNDARY: C-016 tetap BLOCK tanpa aktivasi PM eksplisit
raw 1k full RAG: BLOCKED, hanya batch_1 authority-filtered + raw_sample tier 2
```
