# HANDOFF — Hermes ⇄ Neus (Nous) + n8n Local Integration

Date: 2026-06-08
Status: READY FOR PM REVIEW / MERGE WHEN OTHER AGENT WORK IS SETTLED
Owner: opencode agent

## Summary

Hermes v2 remains TypeScript governance. Nous remains Python runtime. The integration boundary is MCP.
No rewrite to Python was done. Composer/LLM roll is reused through both channels:

- Telegram path: Nous gateway → MCP `hermes-governance` → Hermes v2 tools
- n8n path: n8n local → Hermes v2 HTTP server `:8731` → same composer/libs

New local n8n Control Room workflow is available and auto-importable.

## New/updated runtime helpers

### `Start-Hermes-Neus.bat`
One-door startup:
1. Preflight Node/npm/npx/hermes/.env
2. Stop legacy TS Telegram assistant if running
3. Start Hermes v2 HTTP server (`npm run hermes:v2:server`) for n8n/OpenAI-compatible clients
4. Start Nous gateway (`hermes gateway start`) so MCP starts automatically

### `Stop-Hermes-Neus.bat`
Stops:
- Hermes v2 HTTP server
- MCP governance server
- legacy TS Telegram assistant
- Nous gateway
- n8n port 5678

### `Start-n8n-Local.bat`
Starts n8n local at `http://localhost:5678`:
- reads `HERMES_V2_API_TOKEN`, `HERMES_V2_PORT`, `N8N_*` toggles from `.env`
- disables diagnostics/templates/version notifications by default
- auto-imports Control Room workflow once using `.n8n-workflow-imported`

## Workflow

File:

```txt
docs/guides/hermes-n8n-local-chat.json
```

n8n workflow id/name:

```txt
hermesLocalChat01 | Hermes v2 - Local Control Room
```

Nodes:
- Manual Trigger
- Chat Trigger
- Telegram Trigger (optional; requires n8n Telegram credential)
- Health Schedule (optional; every 5 minutes)
- Health Check
- Compose Context / Roll (`/api/compose`)
- Reconcile Risk (`/api/reconcile`)
- Call Hermes Answer (`/v1/chat/completions`)
- Format Answer + Metadata
- Format Composer Result
- Format Reconcile Result
- Telegram guarded send (`Is Telegram Source?`)

## MCP changes

`hermes-mcp-server.ts` now includes:

```txt
compose_context(question, role?)
```

Returns:
- summary
- mission
- posture
- authority
- scope
- evidenceCount
- confidenceBase
- route: complexity, primaryRole, escalateTo, maxIterations, verdict, reason
- suggestedModel

Existing LLM MCP tools were kept:

```txt
synthesize_with_role(question, role, useProjectEvidence?)
llm_models()
record_answer_learning(question, answer, source?)
```

`AGENTS.md` was updated so Nous knows the composer flow:

```txt
compose_context → synthesize_with_role → critique/record when useful
```

## LLM roll

Source of truth:

```txt
config/hermes-llm.json
```

Important model map:

```txt
default   → Xiaomi
architect → Thinking-agent
planner   → ValueCombo
audit     → ValueCombo
reviewer  → ValueCombo
rag       → ValueCombo
general   → Xiaomi
light     → mimo-v2.5
executor  → Executor (BLOCKED by P-003)
```

`hermes-mcp-server.ts` and `hermes-v2-server.ts` fallback defaults are aligned, but config wins.

## Environment documentation

`.env.example` now centralizes toggles:

- 5d: Advisor pipeline preset file (`config/pipeline-presets.json`)
- 8b: n8n local toggles (`N8N_PORT`, diagnostics, templates, auto-import)
- 8c: Windows PowerShell execution policy note
- 8d: Nous `%LOCALAPPDATA%\hermes\config.yaml` dependency

## Pipeline presets

File:

```txt
config/pipeline-presets.json
```

It mirrors built-in defaults and can be edited without rebuild.
If invalid/missing, `advisor-loop.ts` falls back to built-in defaults.

## Safety posture

Unchanged:

```txt
HERMES_AUTONOMOUS_ENABLED=false
executor BLOCKED by P-003
PM is final decision gate
No project code write wiring
```

The one-door launcher starts services only. It does not enable autonomous execution.

## Verification performed

Commands:

```bash
npm run typecheck
npm test
```

Results:

```txt
typecheck: clean
tests: 258/258 pass
```

Smoke checks:

- MCP `llm_models` ok
- MCP `compose_context` ok
- MCP `synthesize_with_role` ok via 9router local
- MCP `record_answer_learning` ok (correctly did not store low-confidence answer)
- HTTP `/api/health` ok
- HTTP `/v1/chat/completions` ok (`finish=stop`, `llmUsed=true`)
- n8n editor reachable at `http://localhost:5678`
- Control Room workflow import ok

## Cross-agent caution

There was separate agent work around:

```txt
lib/advisor-loop.ts
lib/workspace-state.ts
lib/escalation-tier.ts
lib/risk-heuristic.ts
lib/context-builder.ts
architecture/db/migrations/
```

Current `advisor-loop.ts` now has no pending diff in the latest status check. If shared files reappear as modified,
coordinate with that agent before staging/committing.

Known minimal compatibility fixes previously needed during verification:

- `advisor-loop.ts`: guard `durationMs` when outcome status is `skipped`
- `workspace-state.ts`: SQL interval string syntax fix
- `commands.ts`: `GateType` include `WRITE_HERMES`

If those are already absorbed by the other agent, do not duplicate them.

## How to run

1. Ensure `.env` has:

```txt
HERMES_V2_API_TOKEN=...
HERMES_9ROUTER_LOCAL_KEY=...
HERMES_DATABASE_URL=...
```

2. Start core services:

```txt
Start-Hermes-Neus.bat
```

3. Start n8n local:

```txt
Start-n8n-Local.bat
```

4. Open:

```txt
http://localhost:5678
```

5. Use workflow:

```txt
Hermes v2 - Local Control Room
```

## Remaining PM decisions

1. Whether to keep n8n Telegram path active or use Nous Telegram as the only Telegram gateway.
   Avoid two Telegram pollers using the same bot token.
2. Whether to activate Health Schedule workflow in n8n.
3. Whether to edit `config/pipeline-presets.json` beyond built-in defaults.
4. When to merge this work relative to the other agent's advisor-loop/token-burn work.
