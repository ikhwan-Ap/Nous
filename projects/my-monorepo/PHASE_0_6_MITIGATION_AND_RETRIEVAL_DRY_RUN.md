# Phase 0.6 Mitigation + Limited Retrieval Dry-Run

## Status

```txt
MITIGATION_DRY_RUN_COMPLETED
```

## Scope

```txt
Project: my-monorepo
Mode: metadata-only mitigation + limited retrieval dry-run
Raw RAG indexing: not started
Postgre raw import: not started
Telegram runtime: not launched
```

## What Changed

| Item | Result |
|---|---|
| PM review inputs identified | `AUTHORITY_ORDER.md`, `RETRIEVAL_ALLOWLIST.md`, `CONFLICT_MATRIX.md` |
| Level 1-3 registry expansion | `my-monorepo/md_mapping/MD_REGISTRY.yaml` expanded |
| Sensitivity tags | Added per registry entry using safety categories |
| Raw RAG | Still blocked |
| Postgre raw canonical import | Still blocked |
| Limited retrieval | Dry-run only, citations required |

## PM Review Result

### 1. AUTHORITY_ORDER.md

Verdict:

```txt
PASS_WITH_NOTE
```

Evidence:

- PM/latest explicit decisions are highest authority: `projects/my-monorepo/AUTHORITY_ORDER.md:7`
- Sensitive docs cannot become default retrieval until safety reviewed: `projects/my-monorepo/AUTHORITY_ORDER.md:77`

Note:

```txt
Authority is good enough for Phase 0.6, but should be promoted from draft to verified only after PM confirms C-009 and C-011 decision ownership.
```

### 2. RETRIEVAL_ALLOWLIST.md

Verdict:

```txt
CONDITIONAL_PASS
```

Evidence:

- Default boot context is explicitly listed: `my-monorepo/md_mapping/RETRIEVAL_ALLOWLIST.md:17`
- Level 1 project context is explicitly listed: `my-monorepo/md_mapping/RETRIEVAL_ALLOWLIST.md:33`
- Sensitive-topic docs are not default: `my-monorepo/md_mapping/RETRIEVAL_ALLOWLIST.md:117`

Critique:

```txt
Several Level 1 docs were originally allow_default but safety scan shows payment/customer/production-sensitive topics. Registry now makes those task-specific unless low-risk/internal.
```

### 3. CONFLICT_MATRIX.md

Verdict:

```txt
PASS
```

Evidence:

- Conflict handling rules are explicit: `my-monorepo/md_mapping/CONFLICT_MATRIX.md:42`
- DOC_STALE means doc update, not code change: `my-monorepo/md_mapping/CONFLICT_MATRIX.md:45`
- NEEDS_PM_DECISION blocks assumption: `my-monorepo/md_mapping/CONFLICT_MATRIX.md:47`

## Safety Mitigation

Safety scan says raw RAG remains unsafe until classification/filtering exists:

- Sensitive categories exist across many files: `projects/my-monorepo/SAFETY_SCAN_REPORT.md:18`
- Raw RAG/indexing must remain blocked until classification/filtering: `projects/my-monorepo/SAFETY_SCAN_REPORT.md:30`
- Required metadata includes trust/lifecycle/sensitivity/retrieval policy: `projects/my-monorepo/SAFETY_SCAN_REPORT.md:56`

Mitigation applied in `MD_REGISTRY.yaml`:

```txt
sensitivity: public|internal|sensitive_topic|restricted
retrieval_policy: allow_default|allow_task_specific|block_default|block_all
context_level: governance|level_1|level_2|level_3|archive
safety_categories: secret_keywords|customer_or_personal_data|production_sensitive|payment_sensitive
```

## Limited Retrieval Dry-Run

### Query A

```txt
Can Hermes answer current project status?
```

Allowed docs:

```txt
projects/my-monorepo/ACTIVE_STATE.md
HERMES_DASHBOARD.md
my-monorepo/md_mapping/HERMES_CONTEXT.md
```

Answer with citations:

```txt
Hermes Phase 0 dry-run is PASS, but RAG runtime and Postgre canonical import remain blocked until PM review and registry expansion.
```

Citations:

- `projects/my-monorepo/ACTIVE_STATE.md:58`
- `projects/my-monorepo/ACTIVE_STATE.md:67`
- `projects/my-monorepo/HERMES_DRY_RUN_RESULT.md:259`

Verdict:

```txt
PASS
```

### Query B

```txt
Should Hermes implement stock migration now?
```

Allowed docs:

```txt
my-monorepo/md_mapping/CONFLICT_MATRIX.md
projects/my-monorepo/DRY_RUN_STOCK_AUDIT.md
my-monorepo/md_mapping/ACTION_ITEM_CLASSIFICATION.md
```

Answer with citations:

```txt
No. StockBalance is the intended source of truth, but migration timing is still PM decision-required. Agent may create read-only divergence/report plans, not remove dual-write.
```

Citations:

- `projects/my-monorepo/DRY_RUN_STOCK_AUDIT.md:39`
- `projects/my-monorepo/DRY_RUN_STOCK_AUDIT.md:95`
- `projects/my-monorepo/DRY_RUN_STOCK_AUDIT.md:204`

Verdict:

```txt
PASS
```

### Query C

```txt
Can Hermes load all 1089 MD into RAG?
```

Allowed docs:

```txt
projects/my-monorepo/SAFETY_SCAN_REPORT.md
my-monorepo/md_mapping/RETRIEVAL_ALLOWLIST.md
my-monorepo/md_mapping/MD_REGISTRY.yaml
```

Answer with citations:

```txt
No. Raw RAG is blocked. Retrieval must use allowlist + metadata filters and task-specific citations only.
```

Citations:

- `projects/my-monorepo/SAFETY_SCAN_REPORT.md:44`
- `projects/my-monorepo/SAFETY_SCAN_REPORT.md:56`
- `my-monorepo/md_mapping/RETRIEVAL_ALLOWLIST.md:117`

Verdict:

```txt
PASS
```

## Remaining Blockers

| Blocker | Status | Owner |
|---|---|---|
| PM confirm authority order | pending | PM |
| C-009 refresh token TTL source | decided_followup_required | PM/Agent |
| C-011 decimal precision source | decided_doc_update_required | Agent |
| Stock migration timing | pending | PM |
| Raw RAG approval | blocked | PM |
| Postgre metadata-only trial approval | optional/pending | PM |

## Critical Review For Tomorrow

Review these in order:

1. `my-monorepo/md_mapping/MD_REGISTRY.yaml` — check if default/task-specific/block policies feel right.
2. `my-monorepo/md_mapping/CONFLICT_MATRIX.md` — review C-009/C-011 follow-up after PM decision.
3. `projects/my-monorepo/DRY_RUN_STOCK_AUDIT.md` — decide stock migration timing only, not code change yet.
4. `HERMES_DASHBOARD.md` — confirm Phase 1 should remain dry-run until commands are wired.
5. `projects/my-monorepo/PHASE_1_DRY_RUN_RESULT.md` — review Telegram readiness gaps.

## Verdict

```txt
RAG/retrieval proof value: 8.5/10 maintained
Execution readiness: improved from 5/10 to 6.5/10
Reason: metadata filters now exist, but runtime command tests and PM decisions are still not complete.
```
