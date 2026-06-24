# Retrieval Raw-to-Clean Validation

## Status

```txt
INITIAL_VALIDATION_REPORT_DRAFT
```

## Pair

```txt
id: retrieval-001
domain: retrieval_governance
risk_level: critical
```

## Raw Evidence

| Source | Role |
|---|---|
| `my-monorepo/md_mapping/MD_REGISTRY.yaml` | Metadata schema and retrieval policy |
| `my-monorepo/md_mapping/RETRIEVAL_ALLOWLIST.md` | Allowlist source |
| `my-monorepo/md_mapping/RETRIEVAL_GOVERNANCE.md` | Retrieval governance source |
| `projects/my-monorepo/T016_BATCH_200_METADATA_TRIAL.md` | Batch 200 metadata-only result |
| `projects/my-monorepo/SAFETY_SCAN_REPORT.md` | Safety scan evidence |

## Batch 200 Evidence

```txt
Total classified: 200
allow_default: 3
allow_task_specific: 196
block_default: 1
restricted: 148
sensitive_topic: 40
internal: 12
```

## Validation

| Check | Verdict | Notes |
|---|---|---|
| Coverage | MATCH | Clean summary captures no raw RAG, YAML before Postgre, registry split threshold, and limited retrieval requirement. |
| Faithfulness | MATCH | Does not claim RAG is ready. |
| Conflict | MATCH | Aligns with MD_REGISTRY rules: raw_rag_status blocked, postgres_raw_import_status blocked. |
| Staleness | MATCH | Batch 200 is current latest metadata trial. |
| Authority | MATCH | Requires PM approval before RAG/Postgre expansion. |
| Risk | NEEDS_PM_REVIEW | Retrieval remains critical risk because sensitive/restricted counts are high. |

## Current Safe Interpretation

```txt
Batch 200 passed as metadata-only classification.
It does not approve raw RAG.
It does not approve Postgre raw import.
It does not approve 1k indexing.
Next step must review conservative sensitivity results before larger batch.
```

## Verdict

```txt
MATCH_WITH_CRITICAL_BLOCKS
```

## Required Next Step

```txt
Review false positives/conservative sensitivity before 300/500/1k expansion.
Keep retrieval task-specific with citations only.
```
