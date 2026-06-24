# Hermes Hybrid Bridge — Nous Shell + Hermes TS via MCP

**Date:** 2026-06-08
**Branch:** feat/hybrid-nous-bridge
**Mode:** build (analysis-only runtime; PM final gate; HERMES_AUTONOMOUS_ENABLED=false)
**Scope:** Add an MCP-compatible server inside this repo that exposes Hermes governance/evidence to Nous hermes-agent. SmartPOS source remains read-only.

---

## 0. Locked Decisions (PM)

```txt
- Strategy: hybrid (Nous shell + Hermes TS via MCP). Not full migration.
- Telegram: keep current bot token; Nous gateway will use the same token (Hermes TS server will be stopped during Nous gateway runtime to avoid webhook/polling conflict).
- Repo: continue in this repo on branch feat/hybrid-nous-bridge; archive nothing yet.
- Hermes TS keeps deterministic governance; Nous gets the assistant shell, learning loop, multi-platform, cron.
```

---

## 1. Why hybrid (one paragraph)

Nous gives the runtime conveniences (CLI, gateway, FTS5 memory, skills, cron, auto-update) we don't want to rebuild. Hermes TS already enforces the parts Nous does not have (Project Context Router v2, MD↔code reconciliation, registry per-path enforcement, task resolver, PM gate, retrieval-failure-not-LLM rule). Bridging them via MCP means we add one stable contract instead of porting 30+ hours of TS to Python.

---

## 2. MCP Tools Hermes Will Expose (initial set)

```txt
classify_project_context(question, manualOverride?)
   -> { subjectProject, taskTarget, knowledgeSource, evidenceRequirement,
        answerMode, llmRole, confidence, reasons, manualOverride }

reconcile_high_risk(question, evidenceHits?)
   -> { domain, applies, status, oneLine, claims:[...] }

task_index()
   -> { hermes:[...], smartpos:[...], duplicates:[...], summary:{...} }

registry_lookup(path)
   -> { entry, classification, blocked }

retrieval_failure_message(ctx)
   -> string

posture_footer(ctx)
   -> string
```

All tools are **read-only**. None of them edits SmartPOS source or Hermes governance docs.

---

## 3. Stages (this branch)

### Stage A — Hybrid plan MD (this file)
status: done

### Stage B — MCP server scaffold
- `architecture/scripts/hermes/hermes-mcp-server.ts`
- Exposes 6 tools above using existing Hermes lib functions.
- Transport: stdio (most compatible with Nous MCP integration).

### Stage C — npm script + minimal docs
- `npm run hermes:mcp` -> starts MCP stdio server.
- `docs/handoffs/HANDOFF_2026-06-08_HYBRID_NOUS_BRIDGE.md`: how Nous registers this MCP server, env vars, Telegram token reuse note.

### Stage D — Smoke test
- One Node script that invokes the same lib calls the MCP wraps, to catch regressions.
- 254 tests stay green; typecheck clean.

### Stage E — Commit + push branch
- Commit per stage; final review before merge to main.

---

## 4. Telegram Token Reuse Rule

```txt
- Same bot token: only ONE process may use it at a time.
- During Nous gateway runtime, stop:
    npm run assistant       (telegram-assistant.ts)
    npm run hermes:v2:server (hermes-v2-server.ts) is HTTP only — safe to run in parallel.
- If Nous gateway is OFF, you may resume the TS Telegram assistant.
- Do not run both Telegram bots on the same token simultaneously.
```

---

## 5. Guardrails

```txt
- HERMES_AUTONOMOUS_ENABLED=false (unchanged)
- writeAccess=false; executor wiring absent (unchanged)
- MCP tools are read-only; no SmartPOS code mutation
- PM is final decision gate; mission boundary respected
- Nous skills/MCP must call our tools BEFORE answering project-specific questions
```

---

## 6. Next Step (after this commit)

Build Stage B (MCP server) in this branch. PM will review and merge to main when comfortable.

---

## 7. Stage Status (updated 2026-06-08)

| Stage | Status | Notes |
|-------|--------|-------|
| A plan MD | done | this file |
| B MCP server | done | hermes-mcp-server.ts, 6 tools, stdio JSON-RPC, smoke PASS |
| C npm script + docs | done | `npm run hermes:mcp`; HANDOFF_2026-06-08_HYBRID_NOUS_BRIDGE.md |
| D smoke + tests | done | stdio smoke PASS; 254 tests PASS; typecheck clean |
| E commit + push branch | in progress | feat/hybrid-nous-bridge |

Next session: install Nous, register MCP, author Nous policy context-file/skill, decide memory bridge.
