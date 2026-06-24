============================================
HERMES AGENT HANDOFF — Learning Loop n8n -> Hermes Memory
Handoff ID: H-LEARN-LOOP-001
Date: 2026-06-09
============================================

## Mission Alignment
Mission ID: Learning Loop n8n -> Hermes (close bi-directional gap)
Scope: Hermes v2 governance/runtime — close the gap where n8n only pulled
knowledge FROM Hermes v2 but execution evidence/metrics never flowed BACK
into Hermes memory. No SmartPOS code touched. No Python (Nous) rewrite.

## Problem Statement (user-reported gap)
"n8n workflow hanya mengambil dari Hermes v2 tapi Hermes v2 tidak dapat ilmu
penting (evidence dll), jadi tidak sinkron — gap baru."

Root cause confirmed in code:
- `lib/control-room.ts` `writeAuditEvent()` only appended events to
  `audit/ledger.jsonl` (file). Never persisted to PostgreSQL.
- `lib/workspace-state.ts` had no audit ingestion.
- `lib/memory.ts` had `storeMetadataKnowledge` / `storeGeneralKnowledge` /
  `storeFeedback` (write to assistant_knowledge / assistant_feedback) but they
  were NEVER called from the audit handler.
Result: every n8n event about "what just happened" (token burn, BLOCKED,
PM_REVIEW, DISCUSS, PASS answer) was lost after being written to file. Hermes
v2 stayed blind to n8n activity.

## What Was Done

### 1. Fase 1 — Audit event -> memory bridge (core fix)
- `lib/control-room.ts` (NEW functions):
  - `ingestAuditEventToMemory(databaseUrl, projectSlug, event)` — maps event
    types to memory writes at LOW trust tiers:
    - `metrics` / `metrics_blocked_health` -> storeFeedback(reuse, token_burn_<sev>)
      + storeMetadataKnowledge(topic=ops_metrics, trust=metadata_index, conf=50)
    - `blocked` / `blocked_health_precheck` / `pm_alert_placeholder` ->
      storeFeedback(challenge, tier_blocked). NO knowledge write.
    - `pm_review` -> storeFeedback(challenge, tier_pm_review). NO knowledge.
    - `discuss` -> storeFeedback(correction, tier_discuss).
    - `pass` / `answer` -> storeFeedback(reuse, tier_pass) + storeGeneralKnowledge
      (trust=llm_general, conf=50) if payload has question+answer.
    - `project_import` / default -> storeFeedback(reuse, ...).
    - Every call wrapped in try/catch; DB failure never breaks the 200 response.
    - No-op when databaseUrl empty or HERMES_LEARNING_LOOP_ENABLED=false.
  - `learningLoopStatus(databaseUrl, hermesRoot, projectSlug)` — returns
    synced | degraded | db_disconnected | disabled + counts (audit 24h,
    feedback 24h, knowledge 24h) + lastEventTs per type.
- `hermes-v2-server.ts`:
  - Imported the two new functions.
  - `POST /api/audit/events` now calls `ingestAuditEventToMemory(...)` after
    `writeAuditEvent` (awaited, `.catch` guarded).
  - `POST /api/projects/import` calls the same for the project_import event.
  - NEW endpoint `GET /api/control-room/learning-loop?projectSlug=`.

### 2. Fase 2 — Token-burn persistence consistency
- `lib/llm-metrics.ts`:
  - NEW `recordLlmMetricPersist(record, opts)` — writes to in-memory buffer
    AND persists to `llm_metrics` table via `persistTokenBurn` (async,
    fire-and-forget, never throws). Available for non-advisor call paths.
  - `recordLlmMetric` (in-memory only) kept unchanged.
- `lib/advisor-loop.ts` already persists mission-level token burn (line ~261).
  Verified no double-count introduced.

### 3. Fase 3 — Visibility / dashboard
- `dashboard/dashboard.js`:
  - `loadControlRoom()` now also fetches `/api/control-room/learning-loop`.
  - `renderControl()` adds a "Learning Loop" KPI + a card
    `renderLearningLoop()` (status, enabled, audit/feedback/knowledge counts,
    plain-language hints when degraded/db_disconnected/disabled).
- `docs/guides/HERMES_V2_OPS_CHECKLIST.md` (NEW) — 1-page operator checklist:
  start order, daily checks, gap-leak signals, reset/rollback, do-not-touch.

### 4. Fase 4 — n8n activation (safe)
- All 5 workflows under `docs/guides/n8n/*.json` set `"active": true`:
  intake, metrics-monitor, project-onboarding, risk-audit-ledger,
  security-health-ops.
- Confirmed NO Telegram nodes in any workflow (grep clean) — aligns with
  PM decision: Telegram via Nous gateway only (PM-REM-HERMES-SERVER-005).

### 5. Fase 5 — Tests
- `lib/__tests__/control-room.test.ts` +5 tests:
  - ingest no-op without databaseUrl
  - ingest respects HERMES_LEARNING_LOOP_ENABLED=false
  - learningLoopStatus disabled when flag off
  - learningLoopStatus db_disconnected when enabled w/o db
  - (existing audit/validate tests retained)

## Trust Posture (why low tier — answer to PM question)
"Tier rendah" is NOT a new invention; it is the existing Hermes v2 design
(`TRUST_TIER_CASE_SQL` in memory.ts:255-266):
- Tier 3: curated / verified / canonical
- Tier 2: reference / needs_review / raw_sample / metadata_index
- Tier 1: llm_general / unverified
n8n events are LLM/automation output, not code/doc evidence. They ingest as
metadata_index (Tier 2) or llm_general (Tier 1) so they can NEVER override
verified evidence (ON CONFLICT only updates if higher tier OR higher
confidence). Matches anti-boomerang rules in AGENTS.md and
HERMES_PM_QA_CLEAN_FULL_SUMMARY.md paragraf 20-21:
`source: llm_generated, verification_status: candidate, approved_by_pm: false`.

## Verification
- `npm run typecheck`: 0 errors.
- `npm test`: 284/284 PASS (was 280; +4 net new learning-loop tests).
- All 5 n8n workflow JSON validated via ConvertFrom-Json: VALID.

## Decisions Recorded
- PM_DECISION_QUEUE.md:
  - LEARN-001 (approved): n8n events ingest at low trust tiers only, never
    canonical.
  - PM-REM-HERMES-SERVER-005: decided -> Nous gateway only (n8n Telegram
    nodes confirmed absent).

## Files Changed
Modified:
- ACTIVE_STATE.md, TASK_LEDGER.md (T-096), PM_DECISION_QUEUE.md
- architecture/scripts/hermes/hermes-v2-server.ts
- architecture/scripts/hermes/lib/llm-metrics.ts
- architecture/scripts/hermes/dashboard/dashboard.js
- docs/guides/n8n/*.json (5 files, active=true)
New:
- architecture/scripts/hermes/lib/control-room.ts (ingest + status functions)
  NOTE: this file was previously untracked; now includes learning-loop logic.
- architecture/scripts/hermes/lib/__tests__/control-room.test.ts (+5 tests)
- docs/plans/HERMES_LEARNING_LOOP_N8N_INTEGRATION_PLAN.md
- docs/guides/HERMES_V2_OPS_CHECKLIST.md
- docs/handoffs/HANDOFF_2026-06-09_LEARNING_LOOP_N8N.md (this file)

## Rollback
- Set `HERMES_LEARNING_LOOP_ENABLED=false` in `.env` and restart server ->
  `ingestAuditEventToMemory` becomes no-op; system reverts to file-ledger-only.
- Optional DB cleanup (PM only):
  `DELETE FROM assistant_feedback WHERE signal LIKE 'tier_%' OR signal LIKE 'token_burn_%';`

## Next Steps (require PM / running server)
1. Start Hermes v2 server (`:8731`).
2. Live smoke:
   curl -X POST http://127.0.0.1:8731/api/audit/events \
     -H "Authorization: Bearer $HERMES_V2_API_TOKEN" \
     -H "Content-Type: application/json" \
     -d '{"source":"smoke","eventType":"metrics","severity":"low","summary":"smoke test","payload":{"totalCalls":10}}'
3. Verify: dashboard Control Room -> "Learning Loop" card = synced, OR
   SELECT * FROM assistant_feedback WHERE signal LIKE 'token_burn_%'
   ORDER BY created_at DESC LIMIT 5;
4. Start n8n (Start-n8n-Local.bat); confirm 5 workflows Active in UI.

## Guardrails Preserved
- HERMES_AUTONOMOUS_ENABLED stays false (P-003 BLOCKED).
- HERMES_RUNTIME_ENABLED untouched (separate PM decision).
- Raw RAG runtime still blocked (Phase 0).
- No canonical truth created from n8n; PM remains final gate.
============================================
