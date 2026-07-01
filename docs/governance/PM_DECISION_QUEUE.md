# PM Decision Queue

## Purpose

Queue untuk keputusan eksplisit yang tetap perlu review karena menyentuh high-risk domain.

## Entries

| Time | Source | Decision ID | Risk | Topic | Review Status |
|---|---|---|---|---|---|
| 2026-06-05 | PM/User | C-009 | high | Production refresh token TTL = 7 days; clarify development/non-production behavior | decided_followup_required |
| 2026-06-05 | PM/User | C-011 | medium | Decimal(18,4) is current source of truth after significant project change | decided_doc_update_required |
| 2026-06-05 | PM/User | DEV-001 | medium | Current project mode is development; controlled Phase 1 trial is allowed but not production-grade | active_context |
| 2026-06-05 | PM/User | STOCK-001 | high | Stock staged migration is already underway; final cutover/removal of Product.stock needs divergence report and reader audit | followup_required |
| 2026-06-05 | PM/User | TG-001 | medium | Telegram config is development/runtime setup: token, allowed chat, dry-run flag, audit behavior, /decide permission | followup_required |
| 2026-06-07 | PM/User | AUDIT-001 | high | Hermes v2 runtime gap audit: 10 P0/P1/P2 root causes + 5 Hermes-side gaps identified; execution plan Phase 1-5 drafted; PM approves baseline fixes (15 bugs) + phased plan | approved |
| 2026-06-07 | PM/User | PHASE-4-APPROVE | critical | Phase 4 runtime exit criteria DEFINED + MET; PM approves enablement (awaiting `HERMES_RUNTIME_ENABLED=true`) | approved |
| 2026-06-08 | opencode | PM-REM-HERMES-SERVER-001 | high | Cloudflare production tunnel credentials deferred; open only when deployment phase starts | followup_required |
| 2026-06-08 | opencode | PM-REM-HERMES-SERVER-002 | high | Server SSH/domain/TLS credentials deferred; local Control Room may proceed without these | followup_required |
| 2026-06-08 | opencode | PM-REM-HERMES-SERVER-003 | medium | CI/CD deploy secrets deferred until PM defines deploy target and secret policy | followup_required |
| 2026-06-08 | opencode | PM-REM-HERMES-SERVER-004 | medium | Off-machine backup credentials/storage target deferred until PM selects NAS/S3/cloud target | followup_required |
| 2026-06-08 | opencode | PM-REM-HERMES-SERVER-005 | high | Choose one Telegram path before production: Nous gateway OR n8n Telegram, not both with same token | decided_nous_gateway (2026-06-09; n8n Telegram nodes confirmed absent in all 5 workflows) |
| 2026-06-08 | opencode | PM-REM-HERMES-SERVER-006 | medium | Reverse proxy TLS/DNS setup deferred until server/domain are available | followup_required |
| 2026-06-09 | PM/User | LEARN-001 | medium | n8n audit events ingested into Hermes memory at low trust tiers only (metadata_index/llm_general/feedback), never canonical; PM confirmed tier rendah aligns with Hermes v2 trust hierarchy and anti-boomerang rules | approved |
