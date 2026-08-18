# Nous

**Host-agnostic lifecycle sidecar and control plane for agentic software work.**

Status: stable MVP checkpoint in progress. Nous currently operates with Claude Code as its reference host; PostgreSQL is the sole authoritative lifecycle store.

## What Nous is

Nous attaches to capable coding-agent hosts without replacing their agent loop, models, tools, permissions, or cancellation. The host executes the work. Nous makes the work **continuable, inspectable, governable, and portable** across agents, sessions, and time.

```
Intent -> ratified plan -> bounded task capsules -> host-native execution
       -> durable events -> projected state -> evidence-backed achievement
       -> verified resume -> next safe action
```

## Architecture boundaries

| Layer | Owns | Must not own |
|---|---|---|
| Host (Claude Code) | Agent loop, models, native tools, permissions, cancellation, worktrees | Nous persistence or lifecycle policy |
| MCP surface | Exactly 12 neutral contracts with fixed audiences | Duplicated core policy or tool sprawl |
| Skills/hooks/workers | Procedure, bounded sensor facts, deterministic async automation | LLM calls (hooks), a second plan tree (skills), PM authority (workers) |
| PostgreSQL | Immutable events and authoritative operational projections | Raw prompts, transcripts, source bodies, secrets |
| Graphify | Replaceable source structure | Decisions, memory, or acceptance proof |
| Omni | Isolated shadow output distillation | Orchestrator, graph, memory, or public MCP surface |
| CDP | Optional server-owned disposable one-target adapter; direct-control UI remains fail-closed | Default runtime or arbitrary user-tab attachment |

## Quick start

```bash
# Install
npm install

# Configure trusted startup values (never put secrets in the browser)
copy .env.example .env
# Set HERMES_ROOT, HERMES_PROJECT_SLUG, a 32+ character HERMES_V2_API_TOKEN,
# and the PostgreSQL URL/explicit lifecycle identity required for your local project.

# Typecheck
npm run typecheck

# Run tests
npm test

# Start the local development server and frontend
npm run dev

# Build
npm run build
```

## Security boundaries

- No raw prompts, transcripts, stdout/stderr, source bodies, or secrets persist to durable lifecycle state, memory, or Git.
- PostgreSQL (not filesystem SQLite) is the authority.
- Caller arguments cannot select trust, audience, or approval.
- `answer_guard` is mandatory; `submit_result` is trusted-host-only.
- Hooks are fast observers: no LLM, Graphify, Omni, or orchestration. Local hook activation remains a final operator-controlled gate.
- Subagents receive task-scoped capsules with explicit scope and dependency fingerprints.
- Local PostgreSQL acceptance uses only the guarded disposable workflow in `scripts/acceptance/README.md`; never point it at a developer or production database.

## Docs map

| Document | Purpose |
|---|---|
| `docs/product/NOUS_LIVING_PRD.md` | Product intent and boundaries |
| `docs/product/NOUS_DEFINITION_OF_DONE.md` | Acceptance contract |
| `docs/architecture/HERMES_LIVING_ARCHITECTURE.md` | Current architecture reference |
| `docs/governance/HERMES_MISSION_BOUNDARY.md` | Mission scope boundary retained at its runtime-referenced path |
| `docs/blueprints/PHASE_4_RISK_POLICY_MATRIX_DRAFT.md` | Risk policy retained at its runtime-referenced path |
| `docs/blueprints/P002_ACTIVATION_GATE.md` | Raw RAG gate retained at its runtime-referenced path |
| `docs/mcp/MCP_LAYER_FOLDERS.md` | Workspace folder layout |
| `docs/plans/contracts/` | Versioned host/lifecycle/artifact/Omni contracts |
| `scripts/acceptance/README.md` | Guarded disposable PostgreSQL acceptance |
| `AGENTS.md` | Agent instructions and governance |
| `CLAUDE.md` | Pointer to AGENTS.md |
