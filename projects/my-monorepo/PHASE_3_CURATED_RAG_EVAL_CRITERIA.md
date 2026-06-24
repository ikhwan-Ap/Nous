# Phase 3 Limited Curated RAG Evaluation Criteria

## Status

```txt
PHASE_3_ENTRY_GATE_DRAFT
```

## Scope

Phase 3 boleh dimulai hanya sebagai limited curated RAG evaluation. Ini bukan raw RAG, bukan vector ingestion penuh, dan bukan autonomous execution.

## Allowed Inputs

```txt
- projects/my-monorepo/phase2c_clean_summary_retrieval.md
- projects/my-monorepo/phase2c_context_headroom_report.json
- projects/my-monorepo/phase2_event_store_commit_report.json
- metadata graph / retrieval allowlist yang sudah PASS
```

## Blocked Inputs

```txt
- raw 1k markdown ingestion
- archived docs by default
- unverified agent output by default
- Postgre raw MD canonical import
- autonomous action brain
- clean summary canonical promotion without PM review
```

## Evaluation Topics

```txt
stock
payment
rbac
multi_tenant
pos
restaurant
laundry
sidebar
owner_package
notification
```

## Pass Criteria

```txt
1. 10/10 topics available from curated Phase 2C artifact.
2. Context headroom stays below 6000 estimated tokens.
3. rawRag remains blocked.
4. rawContentIngested remains false.
5. canonicalPromotion remains blocked_without_pm_review.
6. Each high-risk topic preserves hard blocks / blocked use.
7. Known conflict-bearing topics retain conflict or risk language.
8. Output is evaluation-only and read-only.
```

## Fail Criteria

```txt
- any raw 1k MD selected
- context exceeds 6000 estimated tokens
- missing topic section
- missing hard block for high-risk topic
- canonical promotion allowed without PM review
- autonomous action allowed
```

## Current Next Step

```txt
Run npm run phase3:curated:eval
```
