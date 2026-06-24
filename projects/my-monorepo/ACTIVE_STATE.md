# Active State — my-monorepo

## Current Mode

```txt
DEVELOPMENT_MODE_PHASE_1_TRIAL_ALLOWED
```

## Current Status

Hermes trial untuk `my-monorepo` sudah diuji sebagai Phase 0 dry-run dan sekarang boleh lanjut Phase 1 trial dalam development-mode terkontrol.

`md_mapping` sekarang sudah di-hardening dengan Diátaxis, ADR, Agent Manifest, Runbook, Authority Order, Retrieval Governance, Allowlist, Conflict Matrix, Action Classification, dan registry draft. Mapping kuat untuk Phase 0 reasoning dan limited retrieval design, tetapi RAG runtime/Postgre canonical state tetap belum dimulai.

## Active Evidence

| Evidence | Status |
|---|---|
| `md_mapping/INDEX.md` | Available |
| `md_mapping/HERMES_CONTEXT.md` | Available |
| `md_mapping/ACTIVE.md` | Available |
| `md_mapping/TIMELINE.md` | Available |
| `md_mapping/WHY.md` | Available |
| `md_mapping/ARCHIVED.md` | Available |
| `md_mapping/UNMAPPED.md` | Available |

## Active Project State From Mapping

```txt
- 1089 original project MD files according to mapping
- 1115 current MD files by exact scan including md_mapping folder
- 26 md_mapping markdown files + 1 YAML registry draft
- ~275 active/relevant files
- ~800+ archived/historical files
- mapping hardening implemented
- Hermes dry-run completed: PASS
- 10 evolution waves
- active blockers exist
- pending PM decisions exist
- production readiness is not confirmed
```

## Active Blockers Mentioned In Mapping

From `HERMES_CONTEXT.md` pending PM decisions:

```txt
1. Login auto-session
2. Stock migration
3. serviceCharge
4. feeChargedToCustomer
5. TenantPaymentGateway
6. Bundle deduction
7. Auto-JE vs period lock
8. Payment feePayer
```

## Current Hermes Verdict

```txt
HERMES_PHASE_0_DRY_RUN_PASS
```

Reason:

```txt
Boot sequence, retrieval allowlist paths, conflict guard, PM decision guard, RAG gate, and Postgre metadata-only gate passed dry-run. RAG runtime and Postgre canonical import remain blocked until PM reviews allowlist/authority/conflict matrix and registry is expanded.
```

## Next Required Actions

```txt
1. PM review AUTHORITY_ORDER.md.
2. PM review RETRIEVAL_ALLOWLIST.md.
3. PM review CONFLICT_MATRIX.md.
4. Review expanded MD_REGISTRY.yaml Level 1-3 metadata.
5. Review limited retrieval dry-run with citations.
6. Review Phase 1 Telegram dry-run before runtime launch.
```
