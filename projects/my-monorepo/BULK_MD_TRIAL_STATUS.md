# Bulk MD Trial Status — my-monorepo

## Input Corpus

```txt
Source: D:/App/laragon/www/JS-Project/my-monorepo/md_mapping
Total MD according to mapping: 1089
Active according to mapping: ~275
Archived according to mapping: ~800+
```

## Current Mode

```txt
PRE_CLASSIFIED_MAPPING_TRIAL
```

## Reset Status

```txt
RESET_AVAILABLE
```

Trial files are isolated under `hermes/projects/my-monorepo/` and can be edited, reset, or deleted without touching the source repo.

## What Has Been Done By Existing Mapping

| Step | Status | Evidence |
|---|---|---|
| Count total MD | Done approximate | `INDEX.md` says 1089 |
| Directory distribution | Done | `INDEX.md` |
| Evolution wave mapping | Done | `TIMELINE.md` |
| Why/cause-effect mapping | Done | `WHY.md` |
| Active docs list | Done approximate | `ACTIVE.md` |
| Archived docs list | Done approximate | `ARCHIVED.md` |
| Context loading strategy | Done | `HERMES_CONTEXT.md` |

## What Is Still Needed Before RAG

| Step | Status | Reason |
|---|---|---|
| Exact file inventory | Done | `EXACT_MD_INVENTORY.md` found 1096 MD |
| Safety scan | Done with restrictions | `SAFETY_SCAN_REPORT.md` found sensitive-topic matches |
| Per-file metadata | Required for RAG | Need category/trust/freshness/lifecycle |
| Conflict review table | Required | Pending PM decisions and drifts need formal matrix |
| Canonical memory extraction | Required | Need separate active truth from historical context |

## RAG Readiness

```txt
NOT_READY
```

Reason:

```txt
Mapping is strong and safety scan has run, but RAG remains blocked until sensitive-topic matches are reviewed and metadata filters are created.
```

## Safe Next Trial

```txt
1. Use mapping for human/agent reasoning.
2. Do not index raw MD yet.
3. Create exact inventory report if user approves.
4. Create safety scan report if user approves.
5. Build canonical candidate list from ACTIVE + HERMES_CONTEXT.
```

## Estimate

If mapping already exists and continues:

```txt
Quick Hermes trial from mapping: 30-60 minutes
Exact inventory: 10-30 minutes depending file count/path
Safety scan: 30-90 minutes depending depth
Lifecycle metadata for all 1089 files: 4-12 hours manual-assisted, can be batched
RAG-ready metadata quality: 1-3 days if careful
Full canonicalization: 3-7 days depending PM review speed
```
