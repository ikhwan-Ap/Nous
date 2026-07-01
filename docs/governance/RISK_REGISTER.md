# Risk Register

Risk register ini menjadi acuan awal sebelum Risk Brain otomatis aktif.

## Risk Status Values

```txt
detected
triaged
action_planned
approval_pending
in_progress
verified
closed
suppressed_duplicate
```

## Active Risks

| ID | Risk | Level | Status | Evidence | Mitigation |
|---|---|---|---|---|---|
| R-001 | Agent lompat phase dan membangun fitur sebelum fondasi siap | high | verified | HERMES_PHASE_TRACKER.md + AGENT_RULES.md + PHASE_GATE_CHECK.md active | Phase 0-3 complete; gate enforced |
| R-002 | Source of truth belum stabil | high | verified | Phase 0 markdown memory operational (ACTIVE_STATE.md, FINAL_DECISIONS.md, HERMES_DASHBOARD.md) | Markdown is current operational memory; architecture pack = blueprint |
| R-003 | Data proyek besar masuk tanpa governance | critical | verified | DATA_GOVERNANCE.md + BULK_MARKDOWN_INGESTION.md + registry_split/ active | 1000+ MD classified; authority tiers + sensitivity levels defined |
| R-004 | Agent output tidak bisa dinilai benar/salah | high | verified | AGENT_AUDIT_LEDGER.md + HERMES_COMMAND_AUDIT.md + critic.ts + test framework (224 PASS) | Automated + manual audit gates operational |
| R-005 | Dokumen architecture dan implementasi aktual berbeda | medium | detected | Architecture pack = blueprint; root MD = operational memory | Known gap; mitigated by dual-track (blueprint vs runtime state) |
| R-006 | Multi-agent konflik tanpa registry | high | verified | MULTI_AGENT_REGISTRY.md + AGENT_CONTROL_LEDGER.md + collision rules + work locks | N-agent pool proven (C-013 3-agent, C-014 4-agent) |
| R-007 | Proyek berubah tanpa change-control | high | verified | PROJECT_CHANGE_CONTROL.md + re-brief rule + PM_DECISION_QUEUE.md | All changes routed through PM queue |
| R-008 | Visual status tidak terlihat sehingga PM sulit mengontrol | medium | verified | HERMES_DASHBOARD.md + Telegram /status + /dashboard + web dashboard (localhost:8731/dashboard) | Dashboard redesigned 2026-06-07 with modern UI + KPI + health tabs |
| R-009 | 1k+ markdown evolution corpus dipakai tanpa lifecycle metadata | critical | verified | BULK_MARKDOWN_INGESTION.md + T-016 batches + registry_split/ + authority tiers | 108 files searchable; 633 restricted blocked; clean summaries anchor retrieval |
| R-010 | Bulk MD mengandung secret atau data restricted | critical | verified | SAFETY_SCAN_REPORT.md partial PASS; 0 secrets leaked; 633 restricted blocked | Safety scan completed; raw RAG remains blocked |
| R-011 | Development-mode disalahartikan sebagai production-ready | high | verified | DEC-006 documented in FINAL_DECISIONS.md; development mode clearly scoped | Development-mode is documented; no autonomous execution enabled |
| R-012 | Stock staged migration dianggap final cutover | high | action_planned | StockBalance sudah utama tapi Product.stock masih fallback/dual-write | Divergence report pending (C-013-G-001); dual-write remains until PM approves cutover |
| R-013 | Autonomous test loop disalahartikan sebagai autonomous action | high | verified | Phase 3A formalized as read-only verification; stop-on-fail enforced; no auto-fix | Phase 3A PASS; autonomous action engine remains blocked (P-003) |
| R-014 | Header dropdown/selector tenant-branch dianggap UI kecil padahal business-control surface | critical | verified | Phase 3B completed with 23/23 PASS; baseline established before topbar/selector changes | Baseline locked; approval required before any selector/auth store changes |
| R-015 | Learning loop auto-mutation of canonical state | critical | detected | T-096 verified (n8n -> Hermes memory) but no hard rule preventing canonical mutation | Hardcode: learning_loop_canonical_mutation=false; policy_change=false; max_tier=metadata_index |

## High-Risk Actions

Action berikut wajib approval manusia:

```txt
- modify production data
- migrate database
- deploy production
- merge main
- change final decision
- change hard guardrail
- touch auth/payment/billing/tenant/security modules
- ingest sensitive data proyek besar tanpa klasifikasi
- build autonomous action engine
```

## Critical Modules For Hermes Itself

```txt
phase governance
agent rules
decision log
data governance
audit ledger
event store
canonical state
approval gate
```

## Mitigation Policy

Jika agent menemukan risiko high/critical:

1. Jangan langsung eksekusi perubahan besar.
2. Catat risk di register.
3. Buat recommendation.
4. Minta approval jika action level >= draft patch plan.
5. Catat hasil di audit ledger.
