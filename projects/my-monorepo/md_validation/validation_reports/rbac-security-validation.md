# RBAC / Security Raw-to-Clean Validation

## Status

```txt
REVIEWED_DOMAIN_VALIDATION
```

## Pair

```txt
id: rbac-001
domain: rbac_security
risk_level: critical
```

## Raw Evidence

| Source | Role |
|---|---|
| `registry_split/domains/rbac-security.yaml` | curated domain registry |
| `final_decision/STRICT_MODULE_CONTEXT_PERMISSION_UI_BOUNDARY.md` | boundary contract |
| `final_decision/TENANT_PLAN_VERTICAL_BOUNDARY_CONTRACT.md` | tenant/plan/vertical boundary |
| `final_agent/project/state/PERMISSION_MATRIX.md` | permission matrix evidence |
| `my-monorepo/md_mapping/CONFLICT_MATRIX.md` | conflict resolver |
| `my-monorepo/md_mapping/DECISION_LOG_ADR.md` | accepted/pending decisions |

## Clean Candidate

| Source | Role |
|---|---|
| `HERMES_PM_QA_CLEAN_FULL_SUMMARY.md` | clean summary candidate |
| `projects/my-monorepo/DOMAIN_REGISTRY_VALIDATION_STOCK_RBAC_PAYMENT.md` | domain registry validation |

## Validation

| Check | Verdict | Notes |
|---|---|---|
| Coverage | MATCH | Captures tenant isolation, permission boundary, task-specific retrieval, and high-risk blocking. |
| Faithfulness | MATCH | No claim that RBAC changes may be auto-executed. |
| Conflict | MATCH | Requires conflict matrix and Phase 0 verification before final claims. |
| Staleness | PARTIAL_MATCH | Permission matrix is draft/needs PM approval; should not become canonical automatically. |
| Authority | MATCH | Uses high-authority boundary contracts before lower-authority audits. |
| Risk | NEEDS_PM_REVIEW | RBAC/security remains critical domain; any change requires PM gate. |

## Safe Interpretation

```txt
RBAC/security docs may be used for read-only reasoning, audit, and validation.
Permission semantics, tenant isolation, role matrix, and schema changes are blocked without PM approval.
```

## Verdict

```txt
MATCH_WITH_HIGH_RISK_BLOCKS
```

## Required Next Step

```txt
Create a clean RBAC/security summary only as processed_reference candidate.
Do not promote to canonical without PM review.
```
