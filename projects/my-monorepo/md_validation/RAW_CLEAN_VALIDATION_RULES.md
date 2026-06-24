# Raw-to-Clean Validation Rules

## Status

```txt
VALIDATION_LAYER_DRAFT
```

## Purpose

Layer ini dipakai untuk membandingkan dokumen raw/evidence dengan clean/normalized summary sebelum summary boleh dipakai sebagai processed memory.

## Authority

```txt
1. PM/Admin latest explicit decision
2. FINAL_DECISIONS.md / accepted ADR
3. my-monorepo/md_mapping actual current mapping
4. Verified code reality / dry-run reports
5. Clean summaries after validation
6. hermes-mapping framework as candidate improvement
7. Historical/archive docs as context only
```

## Validation Checks

| Check | Question | Fail Signal |
|---|---|---|
| Coverage | Apakah clean memasukkan poin penting dari raw? | MISSING_CONTEXT |
| Faithfulness | Apakah clean menambah klaim tanpa evidence? | OVERCLAIM |
| Conflict | Apakah clean bertentangan dengan raw/source of truth? | CONFLICT |
| Staleness | Apakah raw sudah outdated/superseded/fixed? | STALE_RAW |
| Authority | Apakah clean membuat keputusan yang harusnya PM? | NEEDS_PM_REVIEW |
| Risk | Apakah clean menyentuh high-risk domain? | NEEDS_PM_REVIEW |

## Verdict Values

```txt
MATCH
PARTIAL_MATCH
MISSING_CONTEXT
OVERCLAIM
CONFLICT
STALE_RAW
NEEDS_PM_REVIEW
```

## Promotion Chain

```txt
raw_evidence
↓
clean_candidate
↓
validated_clean
↓
processed_reference
↓
canonical_candidate
↓
canonical_approved
```

## Hard Blocks

```txt
- No raw RAG indexing
- No Postgre raw canonical import
- No stock cutover
- No high-risk code execution
- No clean summary may override PM decision, accepted ADR, md_mapping, or verified code reality
```
