# Hermes ⇄ Neus (Nous) Integration + n8n Local — Execution Plan

Status: DONE (read-only governance preserved; no rewrite to Python)
Owner: opencode agent
Date: 2026-06-08
Scope: Make Nous (Python runtime) consume Hermes v2 (TS governance) features via MCP,
expose LLM-roll/composer, add a single-door launcher, and wire n8n local UI.

## Decision (why NOT rewrite to Python)

1. The 1k metadata assets are MD/JSON — language-neutral. Python and Node read the same files.
2. Governance logic (`hermes-mcp-server.ts` + `lib/*`) is large and already tested (258 tests).
3. The two real goals (LLM roll via 9router + one-door auto-start) need no rewrite.
4. Separation via MCP is what keeps both sides independently updatable, not the language.
5. Composer is already complete in TS (context-pack → task-router → advisor-loop → llm/9router),
   shared by both Telegram (MCP) and n8n (HTTP). Rewriting means re-building 4 layers + 2 access paths.

Boundary that matters: runtime (Nous) vs governance (Hermes v2), bridged by MCP.

## Work items

### A. Single source of truth for LLM roll
- `config/hermes-llm.json`: added `"default": "Xiaomi"` to `models`.
- Aligned fallback defaults in `hermes-mcp-server.ts` and `hermes-v2-server.ts` so the roll is
  identical across Telegram (MCP) and n8n (HTTP). `modelFor()` reads config first.

### B. MCP composer for Nous
- New tool `compose_context(question, role?)` in `hermes-mcp-server.ts` → returns the routing plan
  (complexity, primaryRole, escalateTo, maxIterations, verdict) + suggestedModel. Read-only.
- Existing `synthesize_with_role` + `llm_models` kept.
- `AGENTS.md` updated: LLM-roll guidance + tool list.

### C. One door
- `Start-Hermes-Neus.bat`: preflight → stop legacy TS Telegram → start Hermes v2 HTTP (:8731) → start Nous gateway (MCP auto-spawned).
- `Stop-Hermes-Neus.bat`: clean shutdown of HTTP, MCP, legacy TS, Nous gateway, n8n.

### D. Safety (unchanged)
- `executor` BLOCKED by P-003, `HERMES_AUTONOMOUS_ENABLED=false`, `approvals.mode=manual`.
- Auto-start ≠ auto-execute. PM is the final gate.

### E. n8n local
- Installed n8n v2.23.4 (npm global).
- `Start-n8n-Local.bat`: reads token from `.env`, quiet flags, auto-import workflow once.
- Workflow `docs/guides/hermes-n8n-local-chat.json` (Local Control Room):
  Manual + Chat + Telegram(optional) + Health schedule + Compose + Reconcile + Answer + metadata.

### F. Config presets + cleanup
- `config/pipeline-presets.json` (mirror of built-in defaults; editable without rebuild).
- Removed legacy `config/hermes-llm.json.bak`.
- All toggles consolidated into `.env.example` sections 5d, 8b, 8c, 8d.

### G. Tests
- `lib/__tests__/compose-context.test.ts` (4 tests). Suite 254 → 258, all green.

## Files touched (mine)

```txt
config/hermes-llm.json
config/pipeline-presets.json                 (new)
architecture/scripts/hermes/hermes-mcp-server.ts
architecture/scripts/hermes/hermes-v2-server.ts
architecture/scripts/hermes/lib/__tests__/compose-context.test.ts   (new)
AGENTS.md
NOUS-GATEWAY-README.md
.env.example
Start-Hermes-Neus.bat                         (new)
Stop-Hermes-Neus.bat                          (new)
Start-n8n-Local.bat                           (new)
docs/guides/hermes-n8n-local-chat.json        (new)
docs/plans/HERMES_NEUS_N8N_INTEGRATION_PLAN.md (this file)
docs/handoffs/HANDOFF_2026-06-08_HERMES_NEUS_N8N_INTEGRATION.md (new)
```

## Cross-agent note
- `lib/advisor-loop.ts` tiered-escalation + token-burn was authored by another agent; I only added a
  minimal `durationMs` guard for `skipped` outcomes (typecheck). `lib/workspace-state.ts` had one SQL
  string syntax fix. `lib/commands.ts` `GateType` extended with `WRITE_HERMES` to match telegram-assistant.
  Do not assume these are mine; coordinate before committing shared files.

## Verification
- `npm run typecheck` → clean
- `npm test` → 258/258 pass
- MCP smoke: `llm_models`, `compose_context`, `synthesize_with_role`, `record_answer_learning`
- HTTP smoke: `/api/health` ok, `/v1/chat/completions` finish=stop, llmUsed=true
- n8n: editor 200 at :5678, workflow imported
