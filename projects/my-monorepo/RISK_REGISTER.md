# Risk Register — my-monorepo

## Active Risks From md_mapping

| ID | Risk | Level | Evidence | Mitigation |
|---|---|---|---|---|
| MY-R-001 | Mapping masih berlanjut walau sudah ~95% lengkap | medium | `UNMAPPED.md` says ~20-30 truly unmapped files remain | Treat as strong Phase 0 evidence, not final RAG metadata |
| MY-R-002 | Safety scan menemukan banyak sensitive-topic matches | high | `SAFETY_SCAN_REPORT.md`: 260 secret-keyword, 43 personal-data, 136 production, 113 payment matches | Block RAG until metadata filters/review exist |
| MY-R-003 | Mapping count berbeda dengan exact scan | low | `INDEX.md` says 1089; `EXACT_MD_INVENTORY.md` found 1096 including mapping docs | Use exact inventory for current state |
| MY-R-004 | Pending PM decisions memblokir production readiness | high | `HERMES_CONTEXT.md` pending decisions | Convert to decision/risk queue |
| MY-R-005 | Contract drift masih menjadi historical/active risk | high | `TIMELINE.md` Gelombang 3, `WHY.md` smoke cases | Prioritize stabilization docs |
| MY-R-006 | Multi-agent history bisa membuat Hermes mengasumsikan 3 agents wajib | medium | Gelombang 4 states 3 agents | Use single-agent-first scaling lifecycle |
| MY-R-007 | RAG terlalu awal bisa mengambil archived/superseded docs | critical | 800+ archived docs | Require metadata filter before RAG |

## High-Risk Domains Mentioned

```txt
tenant isolation
session scope
stock source of truth
permission staleness
financial flow
payment fee payer
notification routing
platform billing
superadmin access
restaurant flow
laundry implementation gap
```

## Mitigation Priority

```txt
1. Do not run RAG over raw 1096 MD.
2. Use md_mapping first.
3. Convert pending PM decisions into formal queue.
4. Use exact inventory for current state.
5. Safety scan is done, but sensitive-topic matches need filters/review.
6. Keep archived docs retrievable only with lifecycle filters.
```
