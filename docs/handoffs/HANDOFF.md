# HANDOFF — Master Index

> **Updated**: 2026-07-01
>
> Active handoffs (read these first for newest state):
> - `HANDOFF_2026-06-09_LEARNING_LOOP_N8N.md` — learning loop n8n → Hermes memory
> - `HANDOFF-20260628-9router-qwen.md` — 9router auto-limit + Qwen bot
> - `HANDOFF_2026-06-13_HERMES_V2_COMPOSER_HYBRID.md` — composer hybrid v2
>
> Consolidated summaries (replace individual per-day files):
> - `HANDOFF_2026-06-06_CONSOLIDATED.md` — Phase 3 complete, missions C-013/14/15 closed, controller split, audit fixes
> - `HANDOFF_2026-06-07_CONSOLIDATED.md` — Main merge, security hardening, Flowise→n8n, topic lock, dashboard v2
> - `HANDOFF_2026-06-08_CONSOLIDATED.md` — Composer rev, Control Room v2, Nous bridge, security hardening
>
> Originals archived in `docs/handoffs/archive/` for reference.

## 1. Current Status

| Area | Status | Notes |
|---|---|---|
| Phase 0 — Markdown memory | PASS | Governance/memory active |
| Phase 1 — Telegram controller | OPERATIONAL_CLOSURE_PASS | Real Telegram smoke test completed |
| Phase 2A — Metadata graph | PASS | Metadata scaffold persisted/queryable |
| Phase 2B — Event store + canonical state | PASS | `events` + `canonical_states` committed in `hermes_dev`; projection caught_up |
| Phase 2C — Retrieval/context hardening | PASS | 10-topic clean/context retrieval + MarkItDown sandbox PASS |
| Phase 3 — Limited curated RAG eval | TELEGRAM_CURATED_REAL_PASS | Curated eval + answer composer + real Telegram curated smoke test PASS |

Current mode:

```txt
DEVELOPMENT_MODE_PHASE_3_TELEGRAM_CURATED_REAL_PASS
```

## 2. Hard Guardrails

```txt
Raw 1k RAG: BLOCKED
Postgre raw MD import: BLOCKED
Autonomous action brain: BLOCKED
Production deploy: BLOCKED
Stock cutover: BLOCKED
Payment/RBAC/tenant changes: PM-gated
Clean summary canonical promotion: BLOCKED without PM review
```

## 3. Source of Truth / Active Control Layer

```txt
hermes-mapping/mapping = active control layer
hermes/projects/my-monorepo = Hermes trial/evidence workspace
hermes_dev = metadata + Phase 2 event/canonical state dev DB
phase2c_clean_summary_retrieval.md = curated 10-topic input artifact
phase3_curated_answer_samples.md = curated answer sample artifact
```

## 4. Key Evidence Files

| File | Purpose |
|---|---|
| `hermes/ACTIVE_STATE.md` | Current state/mode |
| `hermes/HERMES_DASHBOARD.md` | Visual status/dashboard |
| `hermes/TASK_LEDGER.md` | Task ledger |
| `hermes/PHASE_GATE_CHECKLIST.md` | Phase gate status |
| `hermes/HERMES_COMMAND_AUDIT.md` | Telegram/dry-run audit |
| `hermes/projects/my-monorepo/metadata_scaffold_report.json` | Metadata graph report |
| `hermes/projects/my-monorepo/phase2_event_store_commit_report.json` | Phase 2B DB commit validation |
| `hermes/projects/my-monorepo/phase2c_context_headroom_report.json` | Phase 2C 10-topic headroom report |
| `hermes/projects/my-monorepo/phase2c_clean_summary_retrieval.md` | 10-topic curated retrieval artifact |
| `hermes/projects/my-monorepo/phase2c_markitdown_sandbox_report.json` | MarkItDown sandbox result |
| `hermes/projects/my-monorepo/PHASE_3_CURATED_RAG_EVAL_CRITERIA.md` | Phase 3 eval criteria |
| `hermes/projects/my-monorepo/phase3_curated_rag_eval_report.json` | Phase 3 curated eval report |
| `hermes/projects/my-monorepo/phase3_curated_answer_samples.md` | Curated answer samples |
| `hermes/projects/my-monorepo/phase3_curated_answer_eval_report.json` | Curated answer safety eval |

## 5. Commands Verified

```txt
npm run metadata:scaffold                 PASS
npm run metadata:seed:commit              PASS
npm run rag:limited:eval                  PASS
npm run phase2:dry-run                    PASS
npm run phase2:sql:dry-run                PASS
npm run phase2:db:validate                PASS
npm run phase2c:context:trial             PASS
npm run phase3:curated:eval               PASS
npm run phase3:curated:answer -- all      PASS
npm run phase3:curated:answer:eval        PASS
npm run typecheck                         PASS
```

Telegram dry-run PASS:

```txt
/status
/readiness
/validate projection
/validate all
/curated all
/curated stock
/curated payment
/curated rbac
/validate curated
```

Real Telegram PASS:

```txt
/validate all
/validate rag
/rag stock
/rag payment
/curated stock
/curated rbac
/validate curated
```

## 6. Conflict Status Important

| ID | Status | Meaning |
|---|---|---|
| C-009 | RESOLVED | Production refresh TTL 7d reflected in docs/code default; keep prod/dev split documented |
| C-011 | RESOLVED | Decimal(18,4) aligned in schema/primary docs; old mentions historical/context-only |
| C-013 | INTENTIONAL/OPEN | StockBalance is source of truth, but Product.stock dual-write remains intentionally active; no cutover |
| C-014 | OPEN | `serviceOrder.routes.js` still uses `serviceOrder.create` for PATCH status/addons; expected update permission |

## 7. Current Completed Milestones

```txt
T-060 Phase 2 event/projector dry-run PASS
T-061 Phase 2 SQL rollback dry-run PASS
T-062 Phase 2B COMMIT persistence PASS
T-063 /status + /readiness canonical snapshot PASS
T-064 Phase 2C 3-topic context trial PASS
T-065 Phase 2C 10-topic context/headroom PASS
T-066 MarkItDown sandbox PASS
T-067 Phase 3 curated eval gate PASS
T-068 Phase 3 curated answer composer PASS
T-069 Telegram /curated + /validate curated PASS including real Telegram stock/rbac/validate
```

## 8. What The Next Session Should Do

Recommended next gate:

```txt
Phase 3 next gate planning.
Choose ONE:
1. Agentic RAG evaluation sandbox (recommended)
2. Raw evidence sampling sandbox (read-only, no ingestion)
```

Recommendation:

```txt
Start with Agentic RAG evaluation sandbox.
Reason: curated answer cockpit is already working, so next risk is evaluating answer quality/faithfulness before any broader retrieval.
```

## 9. Do Not Do Yet

```txt
- Do not raw-index 1k markdown files.
- Do not import raw MD into Postgre canonical state.
- Do not promote clean summaries to canonical without PM review.
- Do not execute stock cutover.
- Do not change payment/RBAC/tenant isolation code automatically.
- Do not start executor workflow or Action Brain.
- Do not build WebUI/visual graph before Phase 3 eval quality is stable.
```

## 10. Suggested First Prompt For New Session

```txt
Baca hermes/HANDOFF_2026_06_06_PHASE3_CURATED.md, hermes/ACTIVE_STATE.md, hermes/HERMES_DASHBOARD.md, hermes/TASK_LEDGER.md.
Kita ada di DEVELOPMENT_MODE_PHASE_3_TELEGRAM_CURATED_REAL_PASS.
Raw RAG/Postgre raw import/autonomous action tetap blocked.
Next recommended: Agentic RAG evaluation sandbox read-only.
```
