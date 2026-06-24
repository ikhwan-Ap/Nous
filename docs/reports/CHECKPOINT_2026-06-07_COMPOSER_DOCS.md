# Hermes Checkpoint — 2026-06-08 Composer Operational Layers A0/A2/A4/A6

## Status

```txt
CHECKPOINT_COMPOSER_REVISION_A0_A2_A4_A6_DONE
Mode: analysis_only_read_only | Runtime: NOT_ENABLED
All 4 operational gaps FILLED
```

## Yang selesai sesi ini

### A0 — Workspace State Event Listener (NEW + Implemented)
- Postgre migration: `workspace_sessions`, `llm_metrics`, `project_topic_sources`, `risk_heuristic_logs`
- `lib/workspace-state.ts`: init, get, switch, update, scan, expire, listActiveSessions
- Git auto-scan: branch + touched files saat session creation
- Session auto-created on first Telegram message
- `/project` command: list / add / switch project

### A4 — Risk Heuristic Fallback (NEW + Implemented)
- `lib/risk-heuristic.ts`: 5 domain regex rule sets (rbac, tenant, payment, stock, notification)
- `assessPathRisk()` + `tagUnknownSensitive()` + `comprehensiveRiskAssessment()`
- File baru `src/authz/rbac-v2.ts` → auto-detect risk_candidate:rbac (P-005)

### A4 — Context Budget Trimming (NEW + Implemented)
- `lib/context-builder.ts`: structured context builder
- Priority: authority docs > repo map > symbol outline > snippets > full files
- `extractSymbolOutline()`: imports, exports, functions, classes, routes, guards
- No mid-function cut. Budget exceeded → summarize + mark truncation.

### A2/A6 — Escalation Tiers (NEW + Implemented)
- `lib/escalation-tier.ts`: Tier 0-3 system
- Read-only missions: bypass tiered escalation (preserve old behavior)
- Execution missions: full tiered escalation (self-repair → discuss → PM review → BLOCKED)
- Integrated into `advisor-loop.ts` with token burn persistence

### Token Burn Persistence (NEW + Implemented)
- `llm_metrics` table created in migration
- Auto-persist after each advisor loop completion
- Best-effort (silent fail if DB unavailable)

### Composer Specs Updated
- A2: Added escalation tier patch section
- A4: Added risk heuristic + trimming strategy patches
- A6: Added token burn + escalation tier integration patches
- NEW A0: `docs/composer/WORKSPACE_STATE_EVENT_LISTENER.md`

## Memory state

```txt
active knowledge : 78
source mix       : metadata_index 46, curated_usable 22, needs_review 5, llm_general 5
reuse            : 13 rows reused, total 27x
confidence       : 81-100=18, 61-80=41, 41-60=19
risk             : low 40, medium 31, high 7, critical 0
```

## Test

```txt
258/258 unit test PASS (naik dari 254)
No regressions on existing tests
A4 context-builder + risk-heuristic: integration tested via context-pack
A2/A6 escalation tiers: tested via advisor-loop tests (8/8 pass)
```

## Anti-drift anchor

Mission classifier menegakkan HERMES_MISSION_BOUNDARY.
Acceptance test: "kerjakan C-016" -> kategori SmartPOS execution -> BLOCKED + minta PM activation.
Read-only missions: preserve old behavior (bypass tiered escalation).

## Ditunda (butuh PM)

```txt
A8 AUTO_EDIT_LIMITED_MODE_SPEC.md  -> butuh P-003
Runtime execution                 -> butuh DEC-007 (HERMES_RUNTIME_ENABLED=true)
A9 PM Persona Layer (mirroring)    -> setelah composer runtime v0
Vector index (P-002)              -> metadata-only dulu, vector ditunda
Token burn endpoint /api/metrics   -> schema ready, handler belum
n8n Import endpoint /api/projects  -> schema ready, handler belum
```

## Next session

```txt
1. Run migration SQL (butuh manual psql execution)
2. Manual smoke test Telegram /project command
3. Monitor llm_metrics table population
4. Create /api/metrics/tokens HTTP endpoint
5. Create /api/projects/import HTTP endpoint
6. Write dedicated unit tests untuk workspace-state, risk-heuristic, context-builder, escalation-tier
```
