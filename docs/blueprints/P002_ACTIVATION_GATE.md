# P-002 Approved — Raw RAG Activation Gate

```txt
STATUS: P002_ACTIVATED_WITH_CONDITIONS
DATE: 2026-06-06
DECIDER: PM/User (DEC-006)
SOURCE: PHASE_4_RISK_POLICY_MATRIX_DRAFT.md (APPROVED_WITH_CONDITIONS)
PHASE_4_RUNTIME: NOT_ENABLED

Decision: Raw RAG / vector embedding / Postgre raw import NOW ALLOWED
  under strict filter constraints from Batch C+D + L4 evidence ladder.
```

## Activation Conditions

| Condition | Rule |
|---|---|
| Authority filter | Min tier 3. Tier 1-2 always loaded as companion context |
| Tier 6 exclusion | 800 agent output files excluded from retrieval by default |
| Restricted files | 633 restricted files blocked from vector embedding |
| Primary context | Clean summaries first, raw content as supporting evidence |
| Environment | Vector embedding in local/test (hermes_dev) only |
| Production deploy | Requires separate PM approval |
| Autonomous action | P-003 remains BLOCKED |
| Stock cutover | P-009 remains BLOCKED |
| Phase 4 runtime | NOT_ENABLED until PM explicit command |
| New batches | P-001 ingestion protocol gate applies |

## Ready to Execute

```txt
Next step: Build raw RAG pipeline with authority filter.
Scope: metadata-anchored retrieval, clean summaries as primary context,
       raw content as supporting evidence, tier 1-2 always loaded.

First batch: Tier 3-5 files (131 files, 13.1% of corpus)
  - Tier 3 (Implementation/Reference): 30 files
  - Tier 4 (Sprint/Task): 37 files
  - Tier 5 (Agent Audit Evidence): 64 files

Blocked from embedding:
  - Tier 6 agent output: 800 files
  - 633 restricted files (safety overlap with Tier 6)
  - Tier 1-2: available as companion context (not embedding target)

Clean summaries (8 domains) available as retrieval anchors.
```
