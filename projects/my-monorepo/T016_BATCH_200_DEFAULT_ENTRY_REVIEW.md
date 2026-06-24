# T-016 Batch 200 Default Entry Review

## Status

```txt
DEFAULT_ENTRY_REVIEW_COMPLETED
```

## Scope

```txt
Metadata-only review.
No raw RAG indexing.
No Postgre import.
No canonical promotion.
```

## Items Reviewed

Batch 200 produced 3 `allow_default` items outside the original governance registry subset:

| Path | Batch 200 Policy | Review Policy | Verdict | Reason |
|---|---|---|---|---|
| `md_mapping/UNMAPPED.md` | allow_default | block_default | REVISE | Lists unmapped/partially mapped areas; useful for inventory tasks, unsafe as boot truth. |
| `final_agent/project/state/ENTITLEMENT_RULES.md` | allow_default | allow_task_specific | REVISE | Entitlement/billing access control is domain-specific and should not load by default. |
| `final_agent/project/state/README.md` | allow_default | allow_task_specific | REVISE | State folder navigation can be helpful, but it is not required for boot and may pull operational state context too early. |

## Corrected Interpretation

```txt
Batch classifier worked, but these 3 default recommendations were too permissive.
Manual boot allowlist must override automatic batch classifier output.
```

## Corrected Counts For These 3 Entries

| Metric | Before | After Review |
|---|---:|---:|
| allow_default | 3 | 0 |
| allow_task_specific | 0 | 2 |
| block_default | 0 | 1 |

## Boot Allowlist Rule

```txt
Default boot context should be governance-only and small.
Project/domain docs are task-specific unless explicitly required by the current query.
```

## Result

```txt
PASS_WITH_CORRECTIONS
```

## Next Step

```txt
Use manual boot allowlist, then run limited retrieval test with citations.
```
