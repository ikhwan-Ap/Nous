# T-016 Batch 500 Spot Check

## Status

```txt
SPOT_CHECK_COMPLETED_AFTER_RULE_REFINEMENT
```

## Scope

```txt
Metadata-only spot check.
No raw RAG indexing.
No Postgre import.
No app code change.
No canonical promotion.
```

## Files Sampled

| Sample | Batch Classification | Spot Check Verdict | Notes |
|---|---|---|---|
| `final_decision/FUTURE_ROADMAP.md` | future / restricted / task-specific | PASS | Explicit future/deferred roadmap; task-specific only. |
| `final_agent/REFERENCE/legacy-snapshot-2026-05/AGENT_ENTRY.md` | archived / restricted / block_default | PASS | Legacy snapshot folder should be archived and blocked by default. |
| `final_agent/REFERENCE/obsolete-tasks/T002a-user-filter-topbar-branch-switch/spec.md` | archived / restricted / block_default | PASS_AFTER_REFINEMENT | Was too permissive before refinement; obsolete task now archived/block_default. |
| `final_agent/tasks/T-P2-29-api-key/spec.md` | future / restricted / task-specific | PASS | P2 future task with API key/security scope; task-specific only. |
| `final_agent/project/state/billing/SUBSCRIPTION_CONTRACT.md` | active / sensitive_topic / task-specific | PASS | Locked billing state, high-impact domain; not default. |
| `final_agent/tasks/T-OWNER-PACKAGES/SPLIT_IMPLEMENTATION_TASKS.md` | context_only / sensitive_topic / task-specific | PASS | Approved split-task map but not default boot context. |

## Rule Refinement Applied

The classifier was refined before rerunning batch 500:

```txt
obsolete-tasks/      → archived
redesign-paused/     → future
legacy-root-files/   → context_only
legacy-snapshot/     → archived
UNMAPPED.md          → block_default
manual boot allowlist → only 7 governance files
```

## Updated Batch 500 Summary

```txt
Total files classified: 500
allow_default: 7
allow_task_specific: 362
block_default: 131
restricted: 324
sensitive_topic: 80
internal: 96
active: 283
archived: 130
future: 77
stale: 0
context_only: 10
```

## Findings

```txt
1. Manual boot allowlist is stable: exactly 7 allow_default entries.
2. Archived legacy-snapshot docs are correctly block_default.
3. Future P2 task docs are correctly task-specific.
4. Obsolete tasks needed refinement and are now archived/block_default.
5. Billing/payment/security docs remain task-specific, not default.
```

## Verdict

```txt
BATCH_500_SPOT_CHECK_PASS_WITH_REFINEMENT
```

## Gate Recommendation

```txt
Allowed next: batch 1k metadata-only.
Still blocked: raw 1k RAG, Postgre raw import, stock cutover, autonomous execution.
```
