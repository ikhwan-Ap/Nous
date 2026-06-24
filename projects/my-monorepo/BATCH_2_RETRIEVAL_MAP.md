# Batch 2 Retrieval Map

```txt
BATCH_ID: BATCH_2_RETRIEVAL_MAP
DATE: 2026-06-09
SOURCE: BATCH_2_RESTRICTED_TRIAGE_REPORT.md + DEC-006 PM approval
MODE: metadata-only — no raw RAG, no Postgre canonical
```

## Summary

| Classification | Count | Retrieval Policy |
|---|---|---|
| clean_summary_candidate | 58 | Companion context only (alongside primary clean summary) |
| safe_after_redaction | 22 | DEFERRED — PM must approve redaction policy first |
| still_needs_pm_review | 15 | BLOCKED — PM must review and classify |
| hard_block (secret/credential/payment/production) | 19 | BLOCKED permanently |

## Clean Summary Candidates → Retrieval Map

### Approved: Companion Context (58 files)

These files are embedded as COMPANION CONTEXT only — served alongside their anchor clean summary, never standalone.

| Anchor Clean Summary | Companion Files | Count |
|---|---|---|
| operations-clean-summary.md | 40 companion files from resume_pm/, docs/, agent-audit/ | 40 |
| stock-clean-summary.md | 6 companion files (stock/inventory domain) | 6 |
| rbac-security-clean-summary.md | 6 companion files (auth/security domain) | 6 |
| payment-financial-clean-summary.md | 1 companion file (payment domain) | 1 |
| notification-clean-summary.md | 5 companion files (notification domain) | 5 |

### Deferred: Safe After Redaction (22 files)

```txt
STATUS: DEFERRED
REASON: PM has not yet approved redaction policy
NEXT: Define structured redaction policy, then re-triage
FILES: md_mapping/* (20 files) + docs/DATA_REFERENCE.md (1) + md_mapping/WHY.md (1)
```

### Blocked: PM Review Required (15 files)

```txt
STATUS: BLOCKED
REASON: PM must review and classify each file
FILES:
  - docs/FINANCIAL_SCOPE_VERIFICATION_CHECKLIST.md (payment,financial)
  - docs/FLOW_KASIR_RESTAURANT_LAUNDRY.md (operations)
  - docs/FLOW_OPERATIONS.md (general)
  - docs/FLOW_ROLES.md (general)
  - docs/GEMINI_TASK.md (general)
  - docs/handoff_restaurant_revisi.md (operations)
  - docs/INVENTORY_AGENT1_TASK_SPREAD.md (stock,inventory,agent)
  - docs/INVENTORY_PRODUCT_FORM_UX_ANALYSIS.md (stock,inventory)
  - docs/INVENTORY_RAW_MATERIAL_MVP_ANALYSIS.md (stock,inventory)
  - docs/INVENTORY.md (stock,inventory)
  - docs/NEXT_ACTIONS.md (general)
  - docs/QA_TEST_MATRIX.md (general)
  - docs/RESTAURANT_REALISTIC_FLOW.md (operations)
  - docs/SMOKE_FLOW_RESTAURANT_LAUNDRY_RETAIL_2026-05-24.md (operations)
  - docs/UI_INVENTORY.md (stock,inventory)
```

### Permanently Blocked (19 files)

```txt
STATUS: PERMANENT BLOCK
4 hard_block (secrets/tokens)
7 payment_sensitive
8 production_sensitive
These files will never be embedded or retrieved.
```

## Retrieval Rules

```txt
1. Clean summary candidates are served as COMPANION only — never standalone embedding.
2. Safe after redaction: DO NOT retrieve until PM approves redaction policy.
3. Still needs PM review: DO NOT retrieve until PM classifies each file.
4. Hard blocked: PERMANENTLY excluded from all retrieval.
5. No raw RAG, no Postgre raw import, no canonical promotion.
6. Phase 4 runtime: NOT_ENABLED.
7. Source: DEC-006 (PM decision 2026-06-06).
```

## Next Gate

```txt
1. PM approves redaction policy for 22 safe_after_redaction files.
2. PM reviews and classifies 15 still_needs_pm_review files.
3. After both approved, update this map and re-validate retrieval rules.
4. Run limited retrieval test with citations before any expansion.
```

---

*Audit ID: AUDIT-2026-06-09 / Action 4*
*Source: BATCH_2_RESTRICTED_TRIAGE_REPORT.md, DEC-006*
*This document is read-only. No files were modified. All retrieval requires PM approval.*
