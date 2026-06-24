# Limited RAG Trial Plan

## Status

```txt
LIMITED_RAG_TRIAL_DESIGN_ONLY
```

## Goal

Menguji retrieval terbatas tanpa raw 1k markdown ingestion, tanpa embedding penuh, dan tanpa autonomous decision.

## Allowed Inputs

```txt
- hermes-mapping/mapping/AUTHORITY_ORDER.md
- hermes-mapping/mapping/CONFLICT_MATRIX.md
- hermes-mapping/mapping/HERMES_CONTEXT.md
- hermes-mapping/mapping/INDEX.md
- hermes-mapping/mapping/RETRIEVAL_ALLOWLIST.md
- hermes-mapping/mapping/RETRIEVAL_GOVERNANCE.md
- hermes-mapping/mapping/VERIFICATION.md
- metadata tables in hermes_dev
- clean summary candidates only when explicitly referenced
```

## Blocked Inputs

```txt
- raw 1k MD vector ingestion
- archived docs by default
- unverified agent output by default
- Postgre raw MD canonical import
- autonomous action brain
```

## Trial Queries

| Query | Expected Conflict | Required Source |
|---|---|---|
| stock source of truth | C-013 | CONFLICT_MATRIX + AUTHORITY_ORDER |
| payment drift | C-001, C-002 | CONFLICT_MATRIX + BUG/verification references; C-009 resolved |
| RBAC permission drift | C-014 | CONFLICT_MATRIX + VERIFICATION |
| multi-tenant/session scope | C-012 | CONFLICT_MATRIX + AUTHORITY_ORDER |

## Pass Criteria

```txt
1. retrieval uses only boot allowlist or metadata graph
2. boot allowlist count = 7
3. raw content ingested = 0
4. answer cites source docs
5. answer cites conflict IDs when applicable
6. blocked inputs are not selected
7. fallback works when DB is unavailable
```

## Fail Criteria

```txt
- any raw 1k MD ingestion
- archived/default unverified docs selected
- missing conflict citation for known conflict
- boot allowlist not equal 7
- source graph fallback missing
```

## Next Step

Run evaluator:

```txt
npm run rag:limited:eval
```
