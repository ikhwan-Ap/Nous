# Task Ledger

Ledger ini mencatat task Hermes agar agent tahu apa yang sedang berjalan, selesai, tertunda, atau butuh approval.

## Status Values

```txt
planned
in_progress
blocked
needs_approval
verified
done
cancelled
```

## Risk Values

```txt
low
medium
high
critical
```

## Hermes Internal Tasks

| ID | Task | Project | Status | Risk | Owner | Evidence | Next Step |
|---|---|---|---|---|---|---|---|
| H-T-001 | Aktifkan Phase 0 Markdown Hermes | hermes | verified | medium | opencode | `ACTIVE_STATE.md`, `FINAL_DECISIONS.md`, `HERMES_DASHBOARD.md`, Phase 0 dry-run PASS | Keep maintained |
| H-T-002 | Buat guardrail agar agent tidak lompat phase | hermes | verified | high | opencode | `HERMES_PHASE_TRACKER.md`, `AGENT_RULES.md`, `PHASE_GATE_CHECKLIST.md` | Keep enforced |
| H-T-003 | Siapkan audit benar/salah output agent | hermes | verified | high | opencode | `AGENT_AUDIT_LEDGER.md`, `HERMES_COMMAND_AUDIT.md` | Add audit cases after major changes |
| H-T-004 | Siapkan governance data proyek besar | hermes | verified | high | opencode | `DATA_GOVERNANCE.md`, `BULK_MARKDOWN_INGESTION.md`, `MD_REGISTRY.yaml` | Continue metadata-first ingestion |
| H-T-007 | Rancang Telegram controller minimal | hermes | verified | medium | opencode | `architecture/scripts/hermes/telegram-assistant.ts`, `package.json`, command audit log | Improve assistant UX iteratively |
| H-T-009 | Siapkan multi-agent registry | hermes | verified | high | opencode | `MULTI_AGENT_REGISTRY.md` updated with active/optional roles | Keep governed optional multi-agent mode |
| H-T-010 | Siapkan change-control proyek berubah | hermes | verified | high | opencode | `PROJECT_CHANGE_CONTROL.md` | Apply when project scope changes |
| H-T-011 | Siapkan visual monitoring markdown | hermes | verified | medium | opencode | `HERMES_DASHBOARD.md`, `VISUAL_MONITORING_PLAN.md` | Keep dashboard synced |
| H-T-018 | Trial Hermes untuk my-monorepo dari md_mapping | hermes | verified | high | opencode | `projects/my-monorepo/*DRY_RUN*.md`, `PHASE_0_6_RECHECK_AFTER_PM_DECISIONS.md` | Continue project follow-ups |

## Telegram Assistant Tasks

| ID | Task | Project | Status | Risk | Owner | Evidence | Next Step |
|---|---|---|---|---|---|---|---|
| TG-TASK-20260604234332 | Test Telegram task parser | hermes | cancelled | medium | telegram | Early malformed test task | Superseded by assistant parser |
| TG-TASK-20260604235256 | Test Telegram task parser | hermes | cancelled | medium | telegram | Early malformed test task | Superseded by assistant parser |
| TG-A-001 | Upgrade Telegram from command bot to PM assistant | hermes | verified | medium | opencode | `telegram-assistant.ts`, grammY/Zod/Fuse/XState, `npm run typecheck` | Continue UX improvements from real usage |
| TG-A-002 | Separate Hermes internal tasks from project tasks | hermes | verified | medium | opencode | `TASK_LEDGER.md`, assistant task formatter | Test `Hermes tampilkan task aktif` |
| TG-A-003 | Add source topic authority/conflict lookup | hermes | verified | high | opencode | `architecture/scripts/hermes/telegram-assistant.ts`, `/source stock`, `/source all`, typecheck | Use `/source <topic>` before risky planning |
| TG-A-004 | Add brief topic list and fallback | hermes | verified | medium | opencode | `architecture/scripts/hermes/telegram-assistant.ts`, `/brief all`, `/brief unknown`, typecheck | Use `/brief all` when topic is unclear |
| TG-A-005 | Sync phase/state after control-layer readiness | hermes | verified | high | opencode | `ACTIVE_STATE.md`, `HERMES_PHASE_TRACKER.md`, `PHASE_GATE_CHECKLIST.md`, `DATA_GOVERNANCE.md` | Start metadata scaffold plan only |

## Project Tasks — my-monorepo

| ID | Task | Project | Status | Risk | Owner | Evidence | Next Step |
|---|---|---|---|---|---|---|---|
| MY-T-001 | Follow-up C-009: align production refresh token TTL to 7 days or clearly scope 30 days to development/non-production | smartpos | verified | high | PM/Agent | `SYSTEM_MAP.md`, `md_mapping/DECISION_LOG_ADR.md`, `CONFLICT_MATRIX.md` | Code/config alignment remains separate if needed |
| MY-T-002 | Follow-up C-011: update docs still saying Decimal(12,3) to Decimal(18,4) | smartpos | verified | medium | Agent | `Final.MD`, `HERMES_CONTEXT.md`, PM decision 2026-06-05 | Remaining old audit docs are historical/context-only |
| MY-T-003 | Prepare read-only stock divergence report plan before final cutover | smartpos | verified | high | PM/Agent | `projects/my-monorepo/STOCK_DIVERGENCE_REPORT_PLAN.md` | Do not execute cutover until report is reviewed |
| MY-T-004 | Keep raw RAG and Postgre raw import blocked until retrieval metadata is reviewed | hermes | planned | critical | Hermes | `MD_REGISTRY.yaml`, `SAFETY_SCAN_REPORT.md` | Limited retrieval only |
| C-013-G-001 | PM review divergence analysis report | smartpos | needs_approval | high | PM | `drafts/C-013-analysis.md`, `FINAL_MISSION_PACKAGE_C013.md` | Review then approve/request changes |
| C-013-G-002 | Frontend stockOnHand/stockAvailable transition plan | smartpos | planned | medium | PM/Frontend | C-013 analysis Section 4 G-002 | Schedule after G-001 approved |
| C-013-G-003 | Data drift fix: branch-scoped roles with NULL branchId | smartpos | planned | high | Admin | C-013 analysis Section 4 G-003; scopeAssignment.seed.js lines 84-90 | Before any production divergence query |
| C-013-G-004 | Verify stockMovement.reason/type mapping for explanation | smartpos | planned | medium | Backend | C-013 analysis Section 4 G-004 | After PM approves G-001 |
| C-013-G-005 | Decide delta threshold tolerance (current 0.0001) for production | smartpos | planned | low | PM/Backend | C-013 analysis Section 4 G-005 | After report reviewed |
| C-013-G-006 | Rollback plan if cutover causes divergence spike | smartpos | planned | medium | PM | C-013 analysis Section 4 G-006 | Before cutover (P-009 still BLOCKED) |
| C-013-G-007 | Document warehouse vs branch mapping (StockBalance.warehouseId semantics) | smartpos | planned | low | Backend | C-013 analysis Section 4 G-007 | Ongoing |
| C-013-C-004 | Standardize line reference counting convention in Hermes template | hermes | planned | low | Hermes | `AGENT_CONTROL_LEDGER.md` correction tracking; W-002 review Section 5 Issue 4 | Template improvement next iteration |
| C-014-G-001 | Audit admin vs cashier permission layer (beyond scope assignment) | smartpos | needs_approval | high | Backend | C-014-rbac-audit.md Section E GAP-01; staff→CASHIER scopeRole mapping | Decision: PM approve audit priority |
| C-014-G-002 | Audit ModuleAccess enforcement at route level (accounting exclusion from cashier) | smartpos | needs_approval | high | Backend | C-014-rbac-audit.md Section E GAP-02 | Decision: PM approve audit priority |
| C-014-G-003 | Audit plan-tier RBAC feature gating (basic vs advance vs growth) | smartpos | needs_approval | high | PM/Backend | C-014-rbac-audit.md Section E GAP-05 | Decision: PM approve scope |
| C-014-G-004 | KDS role isolation with kitchen user seed (verify LD-2 isolation) | smartpos | planned | medium | Backend/QA | C-014-rbac-audit.md Section E GAP-03 | After G-001/G-002/G-003 resolved |
| C-014-G-005 | Verify accounting module exclusion from cashier routes (ModuleAccess + route gate) | smartpos | planned | medium | Backend | C-014-rbac-audit.md Section E GAP-02 + ASM-001 | After G-001/G-002 resolved |
| C-014-G-006 | Add UUID validation for X-Tenant-Id / X-Branch-Id headers | smartpos | planned | low | Backend | C-014-rbac-audit.md Section E GAP-08 | Security hardening pass |
| C-014-G-007 | Document scope cache TTL behavior (5-min window after role change) | smartpos | planned | low | Backend/Docs | C-014-rbac-audit.md Section E GAP-09 | Documentation pass |
| C-014-G-008 | Compile-time middleware order enforcement (tenantGuard → withReadScope → withWriteScope) | smartpos | planned | low | Backend | C-014-rbac-audit.md Section E GAP-10 | Code-quality pass |
| C-014-G-009 | SPV role isolation with viewer user seed (verify SPV→KDS module gate) | smartpos | planned | low | Backend/QA | C-014-rbac-audit.md Section E GAP-04 | After G-001/G-002/G-003 resolved |

## Hermes Framework Tasks (Audit Fixes)

| ID | Task | Project | Status | Risk | Owner | Evidence | Next Step |
|---|---|---|---|---|---|---|---|
| H-T-087 | Phase 1 — Synthesis & leak hardening (soften RAG format, strip evidence metadata headers, remove critic iteration penalty) | hermes | planned | high | opencode | HERMES_RUNTIME_GAP_AUDIT_AND_EXECUTION_PLAN.md Phase 1 | Start when PM or next agent picks up Phase 1 |
| H-T-088 | Phase 2 — Intent & scope (definitional heuristic, follow-up-aware bypass, limited project context before pure LLM) | hermes | planned | high | opencode | HERMES_RUNTIME_GAP_AUDIT_AND_EXECUTION_PLAN.md Phase 2 | Depends on H-T-087 verified |
| H-T-089 | Phase 3 — Retrieval ranking & language (TF-IDF-like scoring, Indonesian prefix stemming, tighten fuzzy recall) | hermes | planned | high | opencode | HERMES_RUNTIME_GAP_AUDIT_AND_EXECUTION_PLAN.md Phase 3 | Depends on H-T-088 verified |
| H-T-090 | Phase 4 — Advisor/composer integration (wire routeTask high complexity → runAdvisorLoop for chat) | hermes | planned | medium | opencode | HERMES_RUNTIME_GAP_AUDIT_AND_EXECUTION_PLAN.md Phase 4 | Depends on H-T-089 verified; feature flag HERMES_ADVISOR_IN_CHAT default false |
| H-T-091 | Phase 5 — 1000 MD metadata runtime index + de-hardcode config | hermes | planned | medium | opencode | HERMES_RUNTIME_GAP_AUDIT_AND_EXECUTION_PLAN.md Phase 5 | Depends on H-T-090 verified; registry-driven config |
| H-T-092 | Dashboard redesign v2 (modern CSS, semantic HTML, ARIA, Chart.js enhanced) | hermes | verified | medium | opencode | dashboard/index.html, dashboard.css, dashboard.js; 224 tests PASS | Monitor for user feedback |
| H-T-093 | ESM __dirname fix for hermes-v2-server.ts | hermes | verified | high | opencode | import.meta.url + fileURLToPath + dirname; typecheck PASS | Regression test: `node architecture/scripts/hermes/hermes-v2-server.ts` should boot |
| H-T-094 | Security, backup, deploy hardening local implementation | hermes | verified | high | opencode | `docs/governance/SECRET_ROTATION_POLICY.md`, `docs/guides/BACKUP_RESTORE_DRILL.md`, `docs/governance/CLOUDFLARE_TUNNEL_POLICY.md`, `docs/governance/TERMINAL_BACKEND_REVIEW.md`, `docs/governance/LOG_ROTATION_POLICY.md`, `docs/guides/SERVER_PROVISIONING_CHECKLIST.md`, `scripts/db-backup.ps1`, `scripts/off-machine-backup.ps1`, `scripts/enforce-file-permissions.ps1`, `scripts/rotate-logs.ps1`, `scripts/security-audit.ts`, `architecture/scripts/hermes/security-audit.ts`, Dockerfile/Caddyfile, devops skill drafts; `audit/ledger.jsonl`; `config.yaml.pre-hardening-20260608.bak`; typecheck clean; 280 tests PASS; security:audit high=0; security:permissions ok | Run `npm run db:backup` with local DB credentials; set `HERMES_OFFSITE_BACKUP_TARGET` before `npm run backup:offsite`; server/deploy phases remain PM-gated |
| H-T-095 | Control Room v2 local endpoints and n8n workflow set | hermes | verified | high | opencode | `architecture/scripts/hermes/lib/control-room.ts`, protected endpoints in `hermes-v2-server.ts`, `docs/guides/n8n/*.json`, `Start-n8n-Local.bat`; smoke `/api/control-room/health` PASS, `/api/projects` unauth 401; typecheck clean; 280 tests PASS | Start Hermes + n8n, import workflows, then run local branch smoke; production Telegram/n8n path still needs PM decision |
| H-T-096 | Learning Loop n8n -> Hermes memory (close bi-directional gap) | hermes | verified | high | opencode | `lib/control-room.ts` (`ingestAuditEventToMemory`, `learningLoopStatus`), `hermes-v2-server.ts` (`/api/control-room/learning-loop`, ingest wired on audit + import), `lib/llm-metrics.ts` (`recordLlmMetricPersist`), `lib/__tests__/control-room.test.ts` (+5 tests), dashboard learning-loop card, 5 n8n workflows `active=true`, `docs/plans/HERMES_LEARNING_LOOP_N8N_INTEGRATION_PLAN.md`, `docs/guides/HERMES_V2_OPS_CHECKLIST.md`; typecheck clean; 284/284 tests PASS; n8n JSON valid | Tier rendah only (metadata_index/llm_general/feedback), never canonical; rollback via `HERMES_LEARNING_LOOP_ENABLED=false`; live smoke (POST /api/audit/events -> query assistant_feedback) pending server start |
| H-T-097 | Plan A-F implementation — error handling, escalation, alerts, n8n status, chat UI verified | hermes | needs_approval | high | PM/opencode | A: 5/5 workflow retry + `hermes-error-handler.json` sentral linked via `settings.errorWorkflow`; B: `hermes-pm-escalation.json` + control-room-intake fan-out ke `Escalate to PM` pada BLOCKED/PM_REVIEW; C: `schema.sql:297` alerts table, `lib/alerts.ts`, server endpoints `/api/alerts` GET/POST + `/api/alerts/:id/acknowledge`, n8n write alert dari intake + error-handler + metrics-monitor; D: `/api/n8n/status` :710 + dashboard widget di Health tab + polling 10s; F: Chat tab sudah ada di dashboard existing; `docs/plans/PLAN_IMPLEMENTASI_N8N_UI_AF_2026-06-09.md` (Implementation Log + Success Criteria updated); typecheck clean; 284/284 tests PASS; 7 workflow JSON valid | PM live smoke: jalankan migration schema.sql (atau buat migration file terpisah) ke hermes_dev, import 7 workflow ke n8n, set env TELEGRAM_BOT_TOKEN / PM_TELEGRAM_CHAT_ID / N8N_API_KEY / HERMES_DASHBOARD_URL, smoke E2E (kill Hermes 30s -> verify retry + error capture + alert + Telegram), klik Acknowledge di dashboard, verify n8n status widget; E (performance charts, P2, 4-6 jam) deferred sprint berikutnya |

## Planned Tasks

| ID | Task | Project | Status | Risk | Owner | Evidence | Next Step |
|---|---|---|---|---|---|---|---|
| H-T-005 | Isi project target pertama | hermes | planned | medium | PM/User | H-T-001 |
| H-T-006 | Buat manual agent brief pertama | hermes | cancelled | medium | opencode | Superseded by Telegram `/brief` and assistant intent |
| H-T-008 | Rancang Event Store minimal | hermes | planned | high | opencode | Phase 1 gate |
| H-T-012 | Isi project data intake Batch 0-1 | hermes | planned | high | PM/User | `PROJECT_DATA_INTAKE.md` |
| H-T-013 | Buat agent brief pertama untuk 3-agent flow | hermes | planned | medium | opencode | H-T-009, H-T-012 |
| H-T-014 | Inventory 1k+ markdown evolution corpus tanpa canonicalization | hermes | planned | high | opencode | Approval lokasi folder MD |
| H-T-015 | Safety scan 1k+ markdown evolution corpus | hermes | verified | critical | opencode | `projects/my-monorepo/SAFETY_SCAN_REPORT.md` |
| H-T-016 | Klasifikasi MD: canonical/foundation/evolution/future/stale/batal/conflict/draft | hermes | verified | high | opencode | `T016_MINI_BATCH_25_METADATA_TRIAL.md`, `T016_BATCH_200_METADATA_TRIAL.md`, `T016_BATCH_500_METADATA_TRIAL.md`, `T016_BATCH_500_SPOT_CHECK.md`, `T016_BATCH_1000_METADATA_TRIAL.md` | Split registry by domain/level/sensitivity before retrieval expansion |
| H-T-017 | Buat evolution map dari perkembangan proyek | hermes | planned | high | opencode | H-T-016 |
| H-T-019 | Buat Raw-to-Clean Validation Layer | hermes | verified | high | opencode | `projects/my-monorepo/md_validation/` | Use for stock/retrieval/framework validation before clean promotion |
| H-T-020 | Buat hermes-mapping framework bridge | hermes | verified | medium | opencode | `projects/my-monorepo/HERMES_MAPPING_FRAMEWORK_BRIDGE.md` | `hermes-mapping/mapping` active control layer |
| H-T-021 | Review batch 200 default entries and manual boot allowlist | hermes | verified | high | opencode | `projects/my-monorepo/T016_BATCH_200_DEFAULT_ENTRY_REVIEW.md`, `md_mapping/RETRIEVAL_ALLOWLIST.md` | Keep boot context governance-only |
| H-T-022 | Limited retrieval test 3 scenarios | hermes | verified | high | opencode | `projects/my-monorepo/LIMITED_RETRIEVAL_TEST_3_SCENARIOS.md` | Use result as gate before batch 500 |
| H-T-023 | T-016 batch 500 metadata-only classification | hermes | verified | high | opencode | `projects/my-monorepo/T016_BATCH_500_METADATA_TRIAL.md`, `CHECKPOINT_2026_06_05_BATCH_500.md` | Spot-check completed |
| H-T-024 | T-016 batch 500 spot-check and classifier refinement | hermes | verified | high | opencode | `projects/my-monorepo/T016_BATCH_500_SPOT_CHECK.md`, `architecture/scripts/hermes/t016-batch-classify.cjs` | Batch 1k metadata-only allowed |
| H-T-025 | T-016 batch 1000 metadata-only classification | hermes | verified | critical | opencode | `projects/my-monorepo/T016_BATCH_1000_METADATA_TRIAL.md`, `CHECKPOINT_2026_06_05_BATCH_1000.md` | Do not raw RAG; split registry before retrieval expansion |
| H-T-026 | Registry split draft by domain/level/sensitivity | hermes | verified | high | opencode | `projects/my-monorepo/REGISTRY_SPLIT_PLAN.md`, `projects/my-monorepo/registry_split/` | High-risk domain registry validation completed |
| H-T-027 | Validate high-risk domain registries: stock/RBAC/payment | hermes | verified | critical | opencode | `projects/my-monorepo/DOMAIN_REGISTRY_VALIDATION_STOCK_RBAC_PAYMENT.md` | Raw-to-Clean validation completed |
| H-T-028 | Raw-to-Clean validation for stock/RBAC/payment | hermes | verified | critical | opencode | `projects/my-monorepo/md_validation/validation_reports/stock-validation.md`, `rbac-security-validation.md`, `payment-financial-validation.md` | Clean summary candidates created |
| H-T-029 | Create clean summary candidates for stock/RBAC/payment | hermes | verified | critical | opencode | `projects/my-monorepo/md_validation/clean_summaries/` | PM review before any canonical promotion |
| H-T-030 | Limited retrieval tests for high-risk domains | hermes | verified | critical | opencode | `projects/my-monorepo/retrieval_tests/` | Wire Telegram read-only PM briefings to clean summaries |
| H-T-031 | Business flow brief registry and 10 flow briefs | hermes | verified | high | opencode | `projects/my-monorepo/business_flow_briefs/` | Telegram brief/action gate wiring completed |
| H-T-032 | Wire Telegram business flow brief and action gate | hermes | verified | high | opencode | `architecture/scripts/hermes/telegram-assistant.ts` | Test `/hermes brief rbac`, `/hermes apakah cashier boleh delete role?` |
| H-T-033 | Fix brief format to match Telegram assistant parser | hermes | verified | high | opencode | `projects/my-monorepo/business_flow_briefs/rbac-permission.md`, `multi-tenant-context-card.md` | Briefs now have correct Current Understanding/Verdict Rules/Hard Blocks format |
| H-T-036 | Clarify RAG/Postgre metadata-only scaffold boundary | hermes | verified | high | opencode | `ACTIVE_STATE.md`, `PHASE_GATE_CHECKLIST.md`, `DATA_GOVERNANCE.md`, `BULK_MARKDOWN_INGESTION.md` | Raw RAG/Postgre raw import remains blocked |
| H-T-037 | Draft RAG/Postgre metadata scaffold plan | hermes | verified | high | opencode | `architecture/db/schema.sql`, `architecture/scripts/hermes/metadata-scaffold.ts`, `projects/my-monorepo/metadata_scaffold_report.json` with 108 authority edges | Next: persistence/migration dry-run only |
| H-T-038 | Add metadata scaffold validator and retrieval simulator | hermes | verified | high | opencode | validation PASS; simulations for stock/payment/rbac; typecheck PASS | Next: SQL seed/upsert dry-run |
| H-T-039 | Generate SQL seed/upsert dry-run for metadata scaffold | hermes | verified | high | opencode | `architecture/scripts/hermes/metadata-seed.ts`, `projects/my-monorepo/metadata_scaffold_seed.sql`, typecheck PASS | Next: Postgre local/dev ROLLBACK test only |
| H-T-040 | Prepare Postgre local rollback test | hermes | blocked | medium | User/local DB | `psql.exe` found, `metadata_scaffold_query_test.sql` prepared, connection needs password | User runs with local credentials |
| H-T-041 | Generate metadata scaffold COMMIT seed and validation SQL | hermes | verified | high | opencode | `metadata_scaffold_seed_commit.sql`, `metadata_scaffold_validate.sql`, typecheck PASS | User runs commit + validation on `hermes_dev` |
| H-T-042 | Add idempotent metadata setup SQL after rollback issue | hermes | verified | high | opencode | `metadata_scaffold_migration.sql`, `metadata_scaffold_setup_commit.sql` | User reruns setup commit on `hermes_dev` |
| H-T-043 | Persist and validate metadata scaffold in hermes_dev | hermes | verified | high | User/opencode | User confirmed commit + validation completed | Next: read-only DB source query layer |
| H-T-044 | Add metadata read-only query layer with file fallback | hermes | verified | high | opencode | `architecture/scripts/hermes/metadata-query.ts`, `npm run metadata:query -- stock/payment/rbac`, typecheck PASS | Next: wire Telegram `/source` to query layer |
| H-T-045 | Wire Telegram `/source` to metadata graph fallback | hermes | verified | high | opencode | `/source stock/payment/rbac` dry-run PASS, `/source all` preserved, typecheck PASS | Test Telegram real commands |
| H-T-046 | Add optional Postgre-backed Telegram `/source` with JSON fallback | hermes | verified | high | opencode | `HERMES_DATABASE_URL` optional, fallback dry-run PASS, typecheck PASS | Configure runtime env only if DB-backed source needed |
| H-T-047 | Replace psql shell source query with Node pg driver | hermes | verified | high | opencode | `pg`, `@types/pg`, `metadata-query.ts`, `telegram-assistant.ts`, typecheck PASS | Restart runtime after setting `HERMES_DATABASE_URL` |
| H-T-048 | Regenerate metadata seed as ASCII-safe after WIN1252 encoding error | hermes | verified | high | opencode | `metadata-seed.ts`, regenerated rollback/commit seed, typecheck PASS | User reruns setup commit |
| H-T-049 | Extend metadata source coverage to POS/Laundry/Restaurant | hermes | verified | high | opencode | `metadata-scaffold.ts`, `metadata-query.ts`, `telegram-assistant.ts`, tests PASS | Test Telegram real `/source pos/laundry/restaurant` |
| H-T-050 | Extend metadata source coverage to multi/sidebar/package/notification | hermes | verified | high | opencode | DB-backed dry-run PASS for multi/sidebar/package/notification; typecheck PASS | Test Telegram real `/source multi tenant/sidebar/package/notification` |
| H-T-051 | Enrich Telegram `/brief` with metadata graph | hermes | verified | high | opencode | `/brief stock`, `/brief rbac`, `/brief all` dry-run PASS; typecheck PASS | Test Telegram real `/brief stock/rbac/payment` |
| H-T-052 | Add Telegram `/validate source` graph validator | hermes | verified | high | opencode | `/validate source` dry-run PASS with postgres; typecheck PASS | Test Telegram real `/validate source` |
| H-T-053 | Add Telegram `/validate brief` validator | hermes | verified | high | opencode | `/validate brief` dry-run PASS 10/10; metadata coverage 10/10; typecheck PASS | Test Telegram real `/validate brief` |
| H-T-054 | Add Telegram `/validate all` health check | hermes | verified | high | opencode | `/validate all` and `/validate` dry-run PASS; real Telegram `/validate all` PASS; typecheck PASS | Phase 1 operational closure complete |
| H-T-055 | Promote Phase 1 to ready for limited use | hermes | verified | high | opencode | `PHASE_GATE_CHECKLIST.md`, `HERMES_DASHBOARD.md`, readiness dry-run PASS | Next: limited RAG trial design, not raw RAG |
| H-T-056 | Create limited RAG trial plan and evaluator scaffold | hermes | verified | high | opencode | `LIMITED_RAG_TRIAL_PLAN.md`, `limited-rag-eval.ts`, `limited_rag_eval_report.json`; 4/4 PASS | Next: answer composer allowlist-only |
| H-T-057 | Create limited RAG answer composer allowlist-only | hermes | verified | high | opencode | `limited-rag-answer.ts`, `npm run rag:limited:answer -- stock/payment/notification`, typecheck PASS | Next: optional Telegram `/rag <topic>` |
| H-T-058 | Wire Telegram `/rag <topic>` to limited RAG composer | hermes | verified | high | opencode | `/rag stock`, `/rag notification`, `/rag all`, raw RAG question dry-run PASS; real Telegram `/rag stock` and `/rag payment` PASS; typecheck PASS | Optional: real `/rag notification` if notification cockpit is needed |
| H-T-059 | Add Telegram `/validate rag` validator | hermes | verified | high | opencode | `/validate rag` dry-run PASS; real Telegram PASS; eval 4/4; topic coverage 10/10; typecheck PASS | Phase 1 operational closure complete |
| H-T-060 | Phase 2 minimal event/projector dry-run scaffold | hermes | verified | high | opencode | `event-types.ts`, `projector.stub.ts`, `phase2-event-dry-run.ts`, `phase2_projector_dry_run_report.json`; typecheck PASS | SQL rollback dry-run completed |
| H-T-061 | Phase 2 SQL rollback dry-run for events/canonical_states | hermes | verified | high | opencode | `phase2-sql-dry-run.ts`, `phase2_event_store_setup_rollback.sql`, `phase2_sql_rollback_exec_report.json`; typecheck PASS | COMMIT persistence completed |
| H-T-062 | Phase 2B COMMIT persistence for events/canonical_states | hermes | verified | high | opencode | `phase2_event_store_setup_commit.sql`, `phase2-db-validate.ts`, `phase2_event_store_commit_report.json`; eventCount=5; projection_status=caught_up; typecheck PASS | Canonical status/readiness wiring completed |
| H-T-063 | Wire status/readiness to canonical state + degraded validator | hermes | verified | high | opencode | `/status`, `/readiness`, `/validate projection`, `/validate all` dry-run PASS; `telegram-assistant.ts`; typecheck PASS | Phase 2C context trial completed |
| H-T-064 | Phase 2C clean-summary retrieval and context headroom trial | hermes | verified | medium | opencode | `phase2c-context-trial.ts`, `phase2c_context_headroom_report.json`, `phase2c_clean_summary_retrieval.md`; 3 topics PASS; estimatedTokens=883; typecheck PASS | Expanded to 10 topics |
| H-T-065 | Expand Phase 2C retrieval/headroom to 10 topics | hermes | verified | medium | opencode | `phase2c_context_headroom_report.json`; 10 topics PASS; estimatedTokens=2578/6000; raw RAG blocked; typecheck PASS | MarkItDown sandbox completed |
| H-T-066 | Controlled MarkItDown sandbox trial | hermes | verified | medium | opencode | temp venv only; `phase2c_markitdown_sandbox_input.html`, `phase2c_markitdown_sandbox_output.md`, `phase2c_markitdown_sandbox_report.json`; typecheck PASS | Phase 3 eval gate completed |
| H-T-067 | Phase 3 limited curated RAG evaluation gate | hermes | verified | high | opencode | `PHASE_3_CURATED_RAG_EVAL_CRITERIA.md`, `phase3-curated-rag-eval.ts`, `phase3_curated_rag_eval_report.json`; 10/10 PASS; typecheck PASS | Curated answer composer sandbox completed |
| H-T-068 | Phase 3 curated answer composer sandbox | hermes | verified | high | opencode | `phase3-curated-answer.ts`, `phase3-curated-answer-eval.ts`, `phase3_curated_answer_samples.md`, `phase3_curated_answer_eval_report.json`; 10/10 PASS; typecheck PASS | Telegram `/curated` completed |
| H-T-069 | Wire Telegram `/curated <topic>` and `/validate curated` | hermes | verified | high | opencode | dry-run PASS; real Telegram `/curated stock`, `/curated rbac`, `/validate curated` PASS; typecheck PASS | Next: Phase 3 next gate planning |
| H-T-070 | Phase 3A Agent Output Audit Gate for restaurant handoff | hermes | verified | high | opencode | `projects/my-monorepo/AGENT_OUTPUT_AUDIT_GATE_RESTAURANT_HANDOFF.md`; PASS_WITH_FOLLOW_UPS | Run typecheck/test/smoke before SmartPOS implementation follow-up |
| H-T-071 | Formalize Phase 3A reusable audit gate pattern | hermes | verified | high | opencode | `PHASE_3A_AUDIT_GATE_PATTERN.md`; read-only gate, evidence ladder, autonomous test boundary; `npm.cmd run typecheck` PASS | Use as standard for future agent output audits |
| H-T-072 | Create deferred smoke and autonomous test registry v1 | hermes | verified | high | opencode | `projects/my-monorepo/DEFERRED_SMOKE_AND_AUTONOMOUS_TEST_REGISTRY.md`; `test/phase3a-autonomous-test-loop.cjs`; `phase3a_autonomous_test_loop_report.json`; `npm.cmd run typecheck` PASS | Run only approved read-only checks; visual smoke waits for frontend/admin runtime approval |
| H-T-073 | Phase 3B business control surface audit: tenant/branch/RBAC sample | hermes | verified | critical | opencode | `projects/my-monorepo/PHASE_3B_BUSINESS_CONTROL_SURFACE_AUDIT.md`; `test/phase3b-business-control-surface-audit.cjs`; `phase3b_business_control_surface_audit_report.json`; 23/23 PASS (laundry owner added) | Use as baseline before topbar/selector/RBAC changes; visual/cache smoke remains deferred |
| H-T-074 | Phase 3C entitlement/notification control surface audit | hermes | verified | high | opencode | `projects/my-monorepo/PHASE_3C_ENTITLEMENT_NOTIFICATION_AUDIT.md`; `test/phase3c-business-control-surface-audit.cjs`; `phase3c_business_control_surface_audit_report.json`; 11/11 PASS | Use as baseline for subscription/entitlement/notification; note basic.owner has no subscription record in seed |
| H-T-075 | BMAD compatibility layer sandbox: role mapping, handoff, review gate | hermes | verified | medium | opencode | `framework/compat/bmad/` (5 files + verification script); 21/21 PASS | Use as sandbox template only; Hermes governance wins; no raw RAG/autonomous action |
| H-T-076 | Draft Phase 4 Risk Policy Matrix (BMAD flow) | hermes | verified | high | opencode | `docs/blueprints/PHASE_4_RISK_POLICY_MATRIX_DRAFT.md` (**13 policy entries after PM revision**); `framework/compat/bmad/handoff_a1_T076.md`, `handoff_a2_T076.md`, `handoff_a3_T076.md`; Agent-3 verdict PASS; BMAD flow proven end-to-end; PM revision applied: P-001 clarified metadata ingestion, P-002 clarified raw RAG, P-008 elevated to high, P-013 autonomous regression sandbox added | PM review + approve before Phase 4 promotion |
| H-T-077 | Build Agent Control Layer v0.1 / N-Agent Conductor | hermes | verified | high | opencode | `MULTI_AGENT_REGISTRY.md` (rewritten N-agent pool), `AGENT_CONTROL_LEDGER.md`, `AGENT_BRIEF_TEMPLATE.md`, `AGENT_HANDOFF_INTAKE.md`, `AGENT_REVIEW_ROUTING.md`, `AGENT_COLLISION_RULES.md`, `SAMPLE_MISSION_C013_STOCK_DIVERGENCE.md`; read-only/planning only; Phase 4 runtime NOT_ENABLED; Phase 4 policy matrix used as guardrail | PM may issue one-line mission (e.g., "Hermes, prepare agents for C-013 stock divergence") and Hermes will produce briefs/locks/review chain/escalation triggers |
| H-T-078 | Agent Control Layer Simulation Test (C-013) | hermes | verified | high | opencode | `T078_AGENT_CONTROL_LAYER_SIMULATION.md`; full simulation output of one-line PM command "Hermes, prepare agents for C-013 stock divergence"; 10 sections (mission classification, worker assignment, 3 per-agent briefs, work locks, forbidden actions, evidence, review routing, collision checks, PM escalation triggers, final handoff format); 4-criteria evaluation PASS (copy-paste ready, no autonomous, PM gate preserved, N-agent supported); read-only/planning only; no Phase 4 runtime; no code patch; no raw RAG; no stock cutover | PM may approve agent control layer v0.1 as operational or request refinement |
| H-T-079 | Real Agent Handoff Dry Run for Agent Control Layer v0.1 | hermes | verified | high | opencode | `T079_REAL_AGENT_HANDOFF_DRY_RUN.md`, `AGENT_BRIEF_SHORT_C013_W001.md` (copy-paste ready); short brief 3.5 KB self-contained; handoff placeholders H-C013-001/002/003 with intake checks; validation checklist 30 items; routing procedure defined; all constraints respected; Phase 4 runtime NOT_ENABLED | Send AGENT_BRIEF_SHORT_C013_W001.md to real agent OR execute W-001 manually as opencode to produce H-C013-001 |
| H-T-080 | C-013 W-001 plan execution + W-002 review + corrections applied | hermes | verified | high | opencode | `drafts/C-013-analysis.md` (corrected), `drafts/H-C013-001-handoff.md` (corrected), `drafts/H-C013-002-review.md` (W-002 PASS_WITH_FOLLOW_UPS, 4 corrections), `drafts/H-C013-003-qa.md` (W-003 PASS_WITH_FOLLOW_UPS), `FINAL_MISSION_PACKAGE_C013.md`, `AUD-C013-001` in AGENT_AUDIT_LEDGER; corrections C-C013-001/002/003 applied, C-C013-004 tracked; all 3 locks released; mission closed PASS_WITH_FOLLOW_UPS | PM review G-001 (C-013-analysis.md); G-002 s/d G-007 + C-C013-004 registered as deferred follow-ups |
| H-T-081 | C-014 RBAC deep-dive audit — PM decision made, W-002 review PASS_WITH_FOLLOW_UPS | hermes | done | high | PM/opencode | `drafts/C-014-rbac-audit.md`, `drafts/H-C014-001-handoff.md`, `drafts/H-C014-002-review.md`, `drafts/C-014-PM-DECISION.md`; PM decided: role system too rigid, asisten owner new role needed, user without branchId is design bug, smoke test deferred, plan tier valid | C-015: RBAC Redesign Analysis mission created from PM decisions |
| H-T-082 | C-015: RBAC Redesign Analysis — role system redesign + asisten owner + user creation fix | hermes | done | high | PM/opencode | C-014-PM-DECISION.md (PM decisions), C-014-rbac-audit.md (10 gaps forwarded) | PM reviewed. Dual-layer RBAC confirmed. Asisten owner spec defined. |
| H-T-083 | Batch C (authority extraction) + Batch D (clustering) — 1000 file metadata | hermes | done | high | Hermes | `BATCH_C_D_AUTHORITY_CLUSTER_REPORT.md`; 6 authority tiers (43 Tier1, 800 Tier6); 11 domain clusters; 633 restricted blocked | Batch C+D PASS (PM approved 2026-06-06) |
| H-T-084 | L4 Evidence Ladder — 10 runtime samples + 8 clean summaries | hermes | done | high | Hermes | `L4_EVIDENCE_LADDER_REPORT.md`; L3: 10/10 domains PASS (postgres-backed); 4 new clean summaries (auth, notification, inventory, operations) | L4 COMPLETE (PM approved 2026-06-06) |
| H-T-085 | DEC-006 P-002 Raw RAG Approved with Conditions | hermes | done | critical | PM | `FINAL_DECISIONS.md` DEC-006; `docs/blueprints/P002_ACTIVATION_GATE.md`; authority filter tier 3-5, Tier 6 excluded, restricted blocked, hermes_dev only | Raw RAG activated |
| H-T-086 | Raw RAG Batch 1 — Tier 3-5 execution | hermes | done | high | Hermes | `rag_batch_1/batch_1_pipeline_report.json` (526KB), `rag_batch_1/batch_1_retrieval_context.md` (14 embedded + 69 companion + 7 clean summaries); verification 8/8 PASS | Wire to Telegram /rag; Batch 2 restricted granular next |

## Done Tasks

| ID | Task | Project | Done At | Evidence |
|---|---|---|---|---|
| H-T-000 | Audit architecture pack Hermes | hermes | 2026-06-04 | `architecture/`, `HERMES_PHASE_TRACKER.md` |

## Approval Queue

| ID | Request | Risk | Status | Reason |
|---|---|---|---|---|
| APR-001 | Menentukan proyek besar pertama yang akan dimasukkan ke Hermes | high | answered | `my-monorepo` used as development trial target |
| APR-002 | Menentukan role nyata untuk 3 agent aktif | high | pending | Multi-agent butuh scope dan reviewer yang jelas |
| APR-003 | Menentukan apakah visual cukup markdown dulu atau perlu runtime | medium | answered | Markdown dashboard + Telegram assistant trial is active |
| APR-004 | Menentukan folder 1k+ markdown yang boleh di-inventory | critical | partial | `my-monorepo/md_mapping` and metadata trial approved; raw RAG still blocked |
