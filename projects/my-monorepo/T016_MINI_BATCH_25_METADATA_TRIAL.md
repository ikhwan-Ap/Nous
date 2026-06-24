# T-016 Mini Batch Metadata Trial — 25 Files

## Status

```txt
MINI_BATCH_25_COMPLETED_METADATA_ONLY
```

## Scope

```txt
No raw RAG indexing.
No Postgre import.
No app code change.
No canonicalization of all 1k MD.
```

## Selection Rule

25 file dipilih dari `md_mapping/ACTIVE.md` di luar registry Level 1-3 utama untuk menguji klasifikasi lanjut.

## Validation

```txt
candidate_paths=25
missing=0
```

## Result Summary

| Metric | Count |
|---|---:|
| Total files classified | 25 |
| allow_default | 2 |
| allow_task_specific | 19 |
| block_default | 4 |
| restricted/sensitive_topic | 13 |
| archived/context-only | 4 |

## Metadata Entries

| Path | Lifecycle | Authority | Sensitivity | Retrieval | Domain | Reason |
|---|---|---:|---|---|---|---|
| `agent/architect/output/ARCHITECTURE_LOCKED.md` | active | 2 | internal | allow_task_specific | architecture | Locked decisions; use when architecture decision needed |
| `agent/architect/output/BASELINE_LOCKED_SIDEBAR.md` | active | 3 | internal | allow_task_specific | ui,boundary | Sidebar baseline; task-specific UI boundary |
| `final_agent/framework/FLOW.md` | active | 3 | internal | allow_default | agent,workflow | Agent flow reference |
| `final_agent/framework/DECISION_TREE.md` | active | 3 | internal | allow_default | agent,decision | Agent decision routing reference |
| `agent/CORE_RULES.md` | context_only | 6 | internal | allow_task_specific | legacy_agent | Legacy rules still useful but lower authority than final_agent |
| `agent/AGENT_ENTRY.md` | context_only | 6 | internal | allow_task_specific | legacy_agent | Legacy entry point |
| `agent/BOOTSTRAP.md` | context_only | 6 | internal | allow_task_specific | legacy_agent | Legacy session protocol |
| `agent/APPROVAL_GATE.md` | context_only | 5 | internal | allow_task_specific | approval | Useful gate reference, lower than Hermes decisions |
| `agent/FILE_OWNERSHIP.md` | context_only | 5 | internal | allow_task_specific | coordination | File/domain coordination reference |
| `final_agent/project/state/ARCHITECTURE_DECISIONS.md` | active | 2 | internal | allow_task_specific | architecture,decision | Live project architecture decisions |
| `final_agent/runtime/PM_DASHBOARD.md` | active | 4 | sensitive_topic | allow_task_specific | pm,status | PM operational view, not default |
| `final_agent/runtime/CRITICAL.md` | active | 4 | sensitive_topic | allow_task_specific | risk,critical | Critical issues; task-specific only |
| `final_agent/runtime/NEXT_ACTIONS.md` | active | 4 | sensitive_topic | allow_task_specific | tasks,next_action | Operational pickup hints |
| `STABILIZATION_SPRINT_0_REPORT.md` | active | 5 | sensitive_topic | allow_task_specific | stabilization | Stabilization history and pending decisions |
| `agent-audit/module-flow-audit/STOCK_REPORT_ACCOUNTING_IMPACT.md` | active | 5 | sensitive_topic | allow_task_specific | stock,accounting | Stock/accounting impact evidence |
| `docs/FLOW_KASIR_RESTAURANT_LAUNDRY.md` | active | 4 | sensitive_topic | allow_task_specific | flow,pos,restaurant,laundry | Customer/payment flow concepts |
| `docs/FLOW_OPERATIONS.md` | active | 4 | internal | allow_task_specific | operations | Operations flow reference |
| `docs/FLOW_ROLES.md` | active | 4 | internal | allow_task_specific | roles | Role flow reference |
| `docs/DATA_REFERENCE.md` | active | 4 | sensitive_topic | allow_task_specific | data | Master data reference; may touch customer/business data |
| `docs/POS_FACADE.md` | active | 4 | sensitive_topic | allow_task_specific | pos,stock,payment | POS facade affects high-risk domains |
| `docs/RESTAURANT_REALISTIC_FLOW.md` | active | 4 | sensitive_topic | allow_task_specific | restaurant,customer | Restaurant flow/customer context |
| `final_decision/notification_architecture_review/NOTIFICATION_MATRIX_SPREAD_REVIEW.md` | active | 3 | sensitive_topic | allow_task_specific | notification | Notification review, task-specific |
| `final_decision/notification_architecture_review/AGENT1_RUNTIME_INTEGRATION_FOLLOWUP.md` | active | 4 | restricted | allow_task_specific | notification,runtime | Runtime follow-up; may reference env/production details |
| `resume_pm/99_SMOKE_TEST_CHECKLIST.md` | active | 5 | restricted | allow_task_specific | smoke,testing | Smoke checklist may include operational/account details |
| `PLAYWRIGHT_OWNER_SMOKE_SCENARIOS.md` | active | 5 | restricted | allow_task_specific | smoke,testing | Playwright smoke scenarios may include provider/token test context |

## Findings

```txt
1. Mini-batch classification works.
2. Most active docs should remain task-specific, not default.
3. Legacy agent docs are useful but should be context_only/lower authority.
4. Smoke/runtime docs should be restricted/task-specific.
5. Only final_agent/framework FLOW and DECISION_TREE are safe enough for allow_default in this batch.
```

## Recommendation For 1k Trial

```txt
Use batch size 100-150 files.
Keep output as metadata-only YAML/MD.
Do not load raw content into RAG.
Prioritize folders:
1. final_agent/tasks active/backlog folders
2. final_decision/*
3. docs/*
4. resume_pm/*
5. archive/experiment only as block_default metadata
```

## Estimated Full 1k Runtime

```txt
100-file batches: 8-12 batches
Manual review per batch: 15-30 minutes
Total classification: 4-8 hours depending conflict/sensitivity density
```
