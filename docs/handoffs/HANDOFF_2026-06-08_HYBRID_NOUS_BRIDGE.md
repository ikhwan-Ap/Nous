# HANDOFF — Hermes Hybrid Bridge (Nous shell + Hermes TS via MCP)

**Date:** 2026-06-08
**Branch:** feat/hybrid-nous-bridge
**Status:** MCP server built + smoke-tested; 254 tests PASS; typecheck clean. Not merged to main.
**Mode:** analysis-only; HERMES_AUTONOMOUS_ENABLED=false; PM final gate.

---

## 1. What This Adds

A read-only MCP server inside this repo that exposes Hermes governance/evidence to Nous hermes-agent:

```txt
File   : architecture/scripts/hermes/hermes-mcp-server.ts
Run    : npm run hermes:mcp
Wire   : stdio JSON-RPC 2.0 (MCP-compatible)
Tools  : classify_project_context, reconcile_high_risk, task_index,
         registry_lookup, retrieval_failure_message, posture_footer
```

All tools call existing Hermes libs (no logic fork):
- `lib/project-context-router.ts`
- `lib/reconcile.ts`
- `lib/task-source.ts`
- `lib/registry-index.ts`
- `lib/search.ts`

---

## 2. Register With Nous hermes-agent

Nous supports MCP servers. Add an entry pointing at this stdio command.

Example MCP config (adapt to Nous' mcp config location/format):

```json
{
  "mcpServers": {
    "hermes-governance": {
      "command": "npx",
      "args": ["tsx", "architecture/scripts/hermes/hermes-mcp-server.ts"],
      "cwd": "D:/App/laragon/www/JS-Project/hermes",
      "env": {
        "HERMES_ROOT": "D:/App/laragon/www/JS-Project/hermes",
        "HERMES_PROJECT_SLUG": "my-monorepo"
      }
    }
  }
}
```

Then in Nous: confirm the tools appear via the agent's MCP/tool list.

---

## 3. How Nous Should Use These Tools (recommended policy)

```txt
Before answering any project-specific question:
1. call classify_project_context(question)
   - if subjectProject in (smartpos, hermes) -> do NOT answer from general LLM
   - if answerMode == needs_evidence and no authoritative evidence ->
       call retrieval_failure_message(question) and return that verbatim
2. for rbac/tenant/stock/payment questions:
   - call reconcile_high_risk(question) and surface its oneLine status badge
3. for task questions:
   - call task_index() and present Hermes vs SmartPOS layers separately
4. always append posture_footer(question) to the response
```

Encode this as a Nous context file / skill instruction so the agent calls the bridge first.

---

## 4. Telegram Token Reuse (IMPORTANT)

```txt
Same bot token = only ONE poller at a time.
- When Nous gateway is running Telegram: STOP the TS Telegram assistant
    (do not run `npm run assistant` / telegram-assistant.ts concurrently).
- hermes-v2-server.ts is HTTP-only and safe to keep running in parallel.
- hermes-mcp-server.ts is stdio-only (no network port) and safe in parallel.
```

---

## 5. Verification Done

```txt
- stdio smoke: initialize, tools/list, tools/call (classify, task_index, registry_lookup, posture_footer) all returned valid JSON-RPC.
- registry_lookup('md_mapping/ARCHIVED.md') -> blocked=true (block_default + restricted) — enforcement intact.
- classify 'cek frontend tenant branch isolation' -> smartpos / repo_tree_required / synthesis_only.
- npm run typecheck: clean.
- npm test: 254 PASS.
```

---

## 6. Not Done / Next

```txt
- Install Nous hermes-agent locally and register this MCP server (PM step / next session).
- Author Nous context file + skill that enforces the policy in section 3.
- Decide memory bridge: keep Postgres assistant_knowledge as archive vs seed into Nous memory.
- After Nous live + happy: stop TS Telegram assistant; keep TS libs as the deterministic brain behind MCP.
- Merge feat/hybrid-nous-bridge to main when PM approves.
```

---

## 7. Guardrails (unchanged)

```txt
- Read-only MCP; no SmartPOS source mutation.
- No autonomous execution; recommends only.
- PM final gate; mission boundary respected.
- Hermes stays asisten: willHermesDoIt defaults false.
```
