# HANDOFF — 2026-06-06 — Hermes v2 Runtime Assistant

## Status

```txt
Hermes v2 runtime assistant implemented.
Mode: analysis-only runtime assistant, NOT auto-fix executor.
Phase 4 runtime execution: NOT_ENABLED.
P-003 autonomous action / auto-fix: BLOCKED.
```

## What Changed

Hermes now has a real assistant loop:

```txt
User input -> parse -> memory check -> search all readable sources -> LLM senior loop -> Hermes critic -> final answer -> learning store
```

Key behavior:

- Natural language via `/ask <question>`.
- Hermes searches before answering.
- If knowledge is missing/weak/challenged, Hermes calls the LLM.
- LLM output is internal draft; Hermes critic checks evidence, confidence, conflict, anti-repeat.
- Resolved knowledge is stored in Postgre.
- Challenge/correction signals supersede old knowledge instead of deleting it.
- All readable sources can be searched; authority tier is a trust label, not a read blocker.

## New Files

| File | Purpose |
|---|---|
| `HERMES_V2_RUNTIME_ASSISTANT_BLUEPRINT.md` | Blueprint + runtime control loop |
| `architecture/db/hermes_v2_assistant.sql` | `assistant_knowledge` + `assistant_feedback` tables |
| `architecture/scripts/hermes/hermes-v2-assistant-migrate.ts` | migration runner |
| `architecture/scripts/hermes/lib/search.ts` | multi-source search + confidence |
| `architecture/scripts/hermes/lib/memory.ts` | recall/store/supersede/feedback |
| `architecture/scripts/hermes/lib/critic.ts` | challenge detector + quality gate |
| `architecture/scripts/hermes/lib/orchestrator.ts` | Hermes v2 assistant loop |
| `architecture/scripts/hermes/hermes-v2-server.ts` | UI server + OpenAI-compatible API |
| `ui/index.html`, `ui/hermes.css`, `ui/hermes.js` | web cockpit |
| `architecture/scripts/hermes/lib/__tests__/critic.test.ts` | critic tests |
| `architecture/scripts/hermes/lib/__tests__/search.test.ts` | search tests |

## Commands

```txt
npm run hermes:v2:migrate
npm run hermes:v2:server
npm run typecheck
npm test
npm run assistant:dry -- "ask review laundry"
```

## Open WebUI

Hermes v2 server exposes OpenAI-compatible endpoints. No bundled UI; use any local OpenAI-compatible UI:

```txt
Base URL: http://localhost:8731/v1
Model: hermes-v2
API key: any placeholder, e.g. hermes-local (server does not validate keys)
GET  /v1/models
POST /v1/chat/completions
```

Recommended local UIs (run on your machine, no deploy, no third-party hit):

```txt
Open WebUI       (docker, local)
NextChat         (docker yidadaa/chatgpt-next-web, local)
Chatbot UI       (git clone + npm run dev, local)
LobeChat         (git clone + npm run dev, local)
```

All traffic stays local: UI -> localhost:8731 -> local 9router/LLM provider configured in `config/hermes-llm.json`.

## Verification

```txt
npm run hermes:v2:migrate: PASS (assistant_feedback, assistant_knowledge)
npm run typecheck: PASS
npm test: PASS (32 tests)
npm run assistant:dry -- "ask tolong audit laundry flow terbaru": PASS (LLM loop + critic output)
server /api/health: PASS
server /: PASS
server /v1/models: PASS
server /v1/chat/completions: PASS
```

## Important Runtime Semantics

```txt
Readable != canonical.
All tiers can be searched.
Trust label is shown in output.
Knowledge can be superseded.
Wrong now can become corrected later; right now can become stale later.
```

## Guardrails Still Active

```txt
No auto-fix.
No SmartPOS code mutation.
No production deploy/migrate/seed.
No stock cutover.
No Phase 4 execution runtime.
```

## Known Follow-up

```txt
- Improve search ranking for very broad words (done partially via stopwords).
- Add UI controls for evidence filtering and memory history.
- Add source-change invalidation for old memory answers.
```
