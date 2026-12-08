# Nous

**A durable lifecycle, orchestration, and context control plane for agentic software work.**

Nous sits beside the coding agents you already run and keeps track of what was authorized, what is actually finished, and what proof exists, so the next session can resume from a small, verifiable context instead of a chat transcript. It does not replace an agent's loop, models, tools, or permissions. The desktop app (Tauri with a Rust host) reaches installed CLIs through the **Agent desk**, which drives `cursor-agent` (default), `agy`, `claude-code` (via `claude-agent-acp`, mock-proven, held from auto-fallback), and `grok-build` over the Agent Client Protocol; a separate **PTY terminal lane** is kept frozen for the official `claude` CLI in a terminal (`do not extend`). The website is a UI and contract preview, not a competing production host runtime.

> Leave the session, not the work. Change the agent, not the project memory.

## Quick start

```bash
npm install
npm run desktop
```

`v0.1` runs from source via `npm run desktop` — there is no standalone installer yet (`bundle.active` is `false` in `src-tauri/tauri.conf.json`). `npm run desktop` runs the local desktop supervisor (`scripts/nous-desktop.ts`): it starts a managed local PostgreSQL when PostgreSQL binaries are installed (or uses an external `DATABASE_URL` / `NOUS_DATABASE_URL`), applies the database schema and migrations, bootstraps the `nous` project, builds the UI if needed, starts the backend, and opens the Tauri window. You need Node `>=26.14.0` (the current Active LTS, pinned in `.nvmrc`), Rust `>=1.100.1` (Rust 2024 edition), WebKitGTK/Tauri system libraries on Linux, and PostgreSQL 17 (16–18 supported), plus one installed and signed-in harness. There is no project-folder picker in the UI yet — set `NOUS_HARNESS_CWD=/path/to/your/project` before launching to target another repository. Prerequisites, harness sign-in, and the manual two-terminal startup are under [Running the desktop](#running-the-desktop).

## How it works

```mermaid
flowchart TD
    A["Person states an outcome<br/>and keeps final authority"] --> B["Plan validated by Nous<br/>task DAG, deps, acceptance criteria"]
    B --> D["Harness executes natively<br/>its own models, tools, permissions"]
    D --> E["Adapter emits bounded facts<br/>no prompts, transcripts, or raw output"]
    E --> F[("nous_events<br/>immutable, idempotent")]
    F --> G["Deterministic worker lanes<br/>project, invalidate, publish, reconcile"]
    G --> H["Projected state<br/>active, blocked, stale, verified"]
    H --> I{"Does current evidence<br/>close every required gate?"}
    I -->|No| J["Visible blocker<br/>with reason and next action"]
    I -->|Yes| K["Evidence-backed achievement"]
    J --> L["Checkpoint + next safe action"]
    K --> L
    L --> M["Resume: revalidate repo,<br/>authority, evidence, digests"]
    M --> B
```

Fresh start and checkpoint continuation are equal entry modes. Resume accelerates continuation but never blocks starting from orientation when no usable checkpoint exists.

## Status

**This is not a stable release.** Nous is under active development, and no release acceptance gate has closed.

| Area | Where it stands |
|---|---|
| ACP Agent desk | Drives `cursor-agent` (default) and `agy` over ACP, plus `claude-code` (via `claude-agent-acp`) and `grok-build` (both held from auto-fallback), with harness switching, permission prompts, resume, cross-harness continuation, and a Diff Drawer. Model selection lists the models and options each harness advertises over ACP. No project-folder picker in the UI yet (`NOUS_HARNESS_CWD` env selects the working directory). Proven with mock ACP servers; live multi-harness proof is still open. `claude-code` (US-25 phase 1) is `mock-proven only`, live `UNPROVEN`, and held from auto-fallback (`bypassPermissions` and `allow_always` stripped; defaults to your own Claude Code login, or `--hide-claude-auth` when "API key only" is enabled in Settings). `grok-build` is `mock-proven only`, live `UNPROVEN`, and held from auto-fallback; `OQ-7` was waived by Adit on 2026-12-08 (mock-only proof accepted). |
| Claude Code PTY terminal lane | **FROZEN terminal lane (US-25):** kept for the official `claude` CLI in a terminal; do not extend. Claude on the desk runs over ACP via `claude-agent-acp` (`src-tauri/src/acp/integrations/claude/mod.rs`). The shell binds native admission and the "Host PTY Diagnostics" pane binds the execution the server admits; PTY resume, a live Claude CLI PTY run, and crash-recovery proof remain open/unproven. |
| Lifecycle core | Durable events, projections, decision invalidation, retention, and verified resume have production paths with test evidence. Achievement stays fail-closed until a trusted producer exists. |
| Knowledge and context | Knowledge consumers and the task-context cache are wired into production code. On the ACP desk, Turn 1 attaches bounded metadata-only `[Nous K5 Task Context v1]` when admitted (mock-ACP verified). Measured quality on real multi-project corpora and live PTY consumed-byte proof are still open. |
| Delivery | `US-01`..`US-14` and `US-25` (phase 1 Claude ACP harness) are on `main`; see [`docs/STATUS.md`](docs/STATUS.md) for the delivery-wave log. |
| Desktop release | `v0.1` runs from source via `npm run desktop`. No standalone installer yet (`bundle.active` is `false` in `src-tauri/tauri.conf.json`); requires the local development toolchain (Node, Rust, Linux WebKitGTK libraries, and PostgreSQL binaries). |

The detailed checkpoint log and the delivery-wave table are in [`docs/STATUS.md`](docs/STATUS.md).

## Why it exists

Coding agents are good at doing work and bad at remembering what was authorized, what is actually finished, and what proof exists. Every new session restarts from a chat transcript that nobody can verify.

Nous answers the questions a transcript cannot:

- What was authorized, and by whom?
- What is actually active, blocked, stale, or achieved?
- Which evidence supports that state right now?
- Which decisions govern it today?
- What is the smallest context the next agent can safely resume from?
- Does any of this survive changing the harness?

The product is not another AI coding CLI. It is a local orchestration and presentation layer around the coding CLIs you already have installed, reached through the ACP Agent desk or the separate Claude Code PTY host path. The website is a UI reference/preview during development; the target operator runtime is Tauri with a Rust host adapter.

## Running the desktop

The Tauri host is the operator app. It shows the React workspace and, on the Work page, an Agent desk that drives one local CLI over the Agent Client Protocol (`cursor-agent`, `agy`, `claude-code` via `claude-agent-acp`, or `grok-build`). The separate Claude Code PTY terminal lane is frozen (`do not extend`).

### Install

- Node `>=26.14.0` (Node 26 Active LTS; `.nvmrc` pins `26.14.0`, and `npm run doctor` enforces the same range as `engines.node`), Rust `>=1.100.1` (Rust 2024 edition, enforced via `rust-version` in `src-tauri/Cargo.toml`), and PostgreSQL 17 (PostgreSQL 16–18 supported; `npm run desktop` starts and manages a local loopback cluster automatically if PostgreSQL server binaries — `initdb`, `pg_ctl`, `createdb`, `postgres` — are installed, picking the newest major among 18/17/16 or `NOUS_PG_BIN`, or uses an external `DATABASE_URL` / `NOUS_DATABASE_URL`). `architecture/db/migrations/` is not self-contained on an empty database: `architecture/db/schema.sql` (which provides `uuid-ossp` and `projects`) and the code-owned `NOUS_EVENTS_SCHEMA_SQL` must be applied first, and the migration files must then run in `orderMigrations()` order, which differs from plain filename order. The desktop supervisor does all of this for you; see Start below.
- Linux also needs the WebKitGTK/Tauri and D-Bus system libraries (`libwebkit2gtk-4.1-dev`, `libgtk-3-dev`, `libayatana-appindicator3-dev`, `librsvg2-dev`, `libsoup-3.0-dev`, `libjavascriptcoregtk-4.1-dev`, `libdbus-1-dev`, `build-essential`, `pkg-config`, `libssl-dev`, `patchelf`). A headless machine can launch the window with `xvfb-run`.
- Install one harness and sign in. The desk does not call a model API itself.

```bash
# Cursor CLI (default ACP desk harness when signed in).
# The installer also links `agent`; Nous looks up `cursor-agent`.
# curl -fsSL https://cursor.com/install.sh | bash
# Headless sign-in prints a browser URL. Approve it, then `cursor-agent status` says logged in.
# NO_OPEN_BROWSER=1 cursor-agent login

# Antigravity CLI (`agy acp`). Shows `claude-*` badged "third-party via agy" (never defaulted, OQ-2).
# Sign in manually outside Nous; Nous never spawns `login`.

# Claude via `claude-agent-acp` (`mock-proven only`, live `UNPROVEN`, held from auto-fallback).
# Install the adapter (Node >= 22) and Claude Code, then sign in manually outside Nous:
# npm i -g @agentclientprotocol/claude-agent-acp
# claude
# (Or turn on "API key only" in Settings to pass `--hide-claude-auth` and use an API key, Bedrock, or Vertex.)

# Grok Build CLI (`grok agent stdio`; `mock-proven only` / live CLI `UNPROVEN`; OQ-7 waived by Adit on 2026-12-08 (mock-only proof accepted; live grok smoke deferred), see [`docs/decisions/adit-oq7-waiver.md`](docs/decisions/adit-oq7-waiver.md)).
# curl -fsSL https://x.ai/cli/install.sh | bash
# On a machine with a browser: grok login
# On SSH or a remote VM: grok login --device-auth
# If a build also lists `xai.api_key`, export XAI_API_KEY="xai-..." instead.
```

### Start

One-command local desktop supervisor (`scripts/nous-desktop.ts`, starts a managed local PostgreSQL 16–18, choosing the newest installed major or `NOUS_PG_BIN`, and applies the base schema and all 49 migrations via `nous_schema_migrations`, bootstraps `slug='nous'`, builds `dist/` if stale, starts `architecture/src/server.ts` with post-turn projection, and launches `nous-host` with reverse-order zero-orphan teardown):

```bash
npm install
npm run desktop                 # persistent local PG + build-if-needed + server + nous-host
npm run desktop:dev             # Vite dev server (:4501) + server (:4500) + nous-host
npm run desktop:smoke           # headless supervisor boot smoke (PG + 49 migrations + /api/health + teardown)
npm run acceptance:golden-path  # US-09 scripted PG 17 :55433 mock-ACP Golden-Path proof (OQ-7 waived by Adit, mock-only proof accepted)
```

Manual two-terminal startup (against an external PostgreSQL instance) remains available:

```bash
export NOUS_DATABASE_URL="postgresql://USER:PASSWORD@127.0.0.1:5432/nous"
export NOUS_V2_API_TOKEN="$(openssl rand -hex 32)"
export NOUS_V2_BIND=127.0.0.1
export NOUS_V2_PORT=4500
export NOUS_PROJECT_SLUG=nous
export NOUS_ROOT="$PWD"
npm install
npm run build
npm run nous:v2:server
# second terminal, from this repo:
cargo run --manifest-path src-tauri/Cargo.toml
```

Prepare that external database first. The commands above do not create the schema, apply migrations, or register the project in PostgreSQL. Run `NOUS_DATABASE_URL=... npm run desktop:smoke` once against it: the supervisor uses your external PostgreSQL instead of starting its own, applies `architecture/db/schema.sql` if `projects` is missing, creates `uuid-ossp`, applies `NOUS_EVENTS_SCHEMA_SQL`, runs the pending migrations in `orderMigrations()` order (recorded in `nous_schema_migrations`), registers `slug='nous'` in `projects`, checks `/api/health`, and then tears down in reverse order. It does not stop an external PostgreSQL.

There is no project-folder picker in the UI yet. Set `NOUS_HARNESS_CWD` to an absolute project directory before launching `npm run desktop` (or `cargo run`) to point the agent at another repository; when unset, the CLI starts in the host's current working directory (the Nous checkout).

One harness per window. The backend from the commands above must already be running.

```bash
NOUS_HARNESS=cursor-agent NOUS_CURSOR_MODEL=gpt-5 cargo run --manifest-path src-tauri/Cargo.toml
NOUS_HARNESS=agy cargo run --manifest-path src-tauri/Cargo.toml
NOUS_HARNESS=claude-code cargo run --manifest-path src-tauri/Cargo.toml
NOUS_HARNESS=grok-build cargo run --manifest-path src-tauri/Cargo.toml
```

Open the window. The Agent desk has a harness picker with installed, signed-in, and version status, plus a compact Settings drawer (`activeSource`, OS keychain redacted key input, permission switches, `OQ-1` fallback default `true`, `OQ-4` per-replay confirmation, `OQ-5` `useOsKeychain`/`authMode` `"default, owner skipped"`). `NOUS_HARNESS` is only the starting choice. For model selection, Nous lists the models and configuration options each harness advertises over ACP for the active session. Choose **New thread**, then **Send** (first prompt attaches bounded `[Nous K5 Task Context v1]` when admitted). Interrupt, post-restart Resume (`acp_list_resumable` -> `acp_resume`), and cross-harness Continuation (`acp_continue_thread`, bounded `<= 2 KiB` `[Nous Continuity Handoff v1]`) are wired on the desk. A non-sensitive tool path inside the workspace is allowed when `workspaceAutoAllow` is enabled; any path outside the workspace is denied; in-workspace sensitive files (`OQ-3`) and pathless commands ask the operator interactively via `AgentPermissionBar` (`60s` timeout -> `cancelled`). The thread shows collapsed thinking, files the agent opened, tool calls, a hardened transient Diff Drawer (`acp_git_snapshot` / `acp_file_diff`), and a short SHA badge (`acp_record_git_sha`). Diff text stays in the window. Nous stores only bounded facts (`label`, `status`, `toolName`, relative `path`, `baseSha`/`headSha`, closed permission enums, `activeSource`, `digest`) in `nous_events` under **Recorded in Nous**. They are not a copy of the chat.

### Switch harness and K2

| Variable | Values | Effect |
|---|---|---|
| `NOUS_HARNESS` | `cursor-agent` (desk default), `agy`, `claude-code`, `grok-build` | Starting harness. `cursor-agent` uses `cursor-agent acp`. `agy` uses `agy acp` (shows `claude-*` badged `"third-party via agy"`, never default or fallback per `OQ-2`). `claude-code` uses `claude-agent-acp` (`CLAUDE_AGENT_ACP_PROTOCOL=v1`; default uses your own Claude Code login, or `--hide-claude-auth` when "API key only" is enabled; `bypassPermissions` & `allow_always` stripped; `180s` `session/load` / `60s` `session/new` timeouts; **`mock-proven only`**, live **`UNPROVEN`**, held from auto-fallback; PTY terminal lane frozen). `grok-build` uses `grok agent stdio` (no `--always-approve`; `20s` watchdog; **`mock-proven only`** / live `grok` CLI **`UNPROVEN`**; `OQ-7` waived by Adit on 2026-12-08 (mock-only proof accepted; live grok smoke deferred), see [`docs/decisions/adit-oq7-waiver.md`](docs/decisions/adit-oq7-waiver.md)). Never auto-invokes `login` / `--login`. The picker can change this while no thread is running. |
| `NOUS_CURSOR_MODEL` | one model id | Cursor only. Sent with `session/set_config_option` after the CLI advertises it. Unset leaves the provider default. An id the session did not list is not sent. |
| `NOUS_K2_ADAPTER` | unset, `grok-build`, `cursor-agent`, `jev` | Unset leaves K2 unavailable (`agy`, empty, and unknown values fail closed). `grok-build` (`grok agent stdio`) and `cursor-agent` (`cursor-agent acp`) drive the local CLI through `architecture/src/lib/knowledge/k2-acp-adapter.ts` without `--always-approve`; the live `grok-build` run is deferred by the owner. `jev` is the System One HTTP seam. |
| `NOUS_K2_JEV_ENDPOINT` | one `http(s)` URL | Used only when the adapter is `jev`. A list is refused. |
| `NOUS_K2_MODEL` | one model id | Confined classifier id from operator settings or checked-in list; zero network discovery. |
| `NOUS_K2_JEV_TOKEN` | bearer token | Optional override. Sent only as an authorization header, never stored in files/DB/logs. **Non-empty process env wins over the Rust-owned OS credential store** (empty/whitespace env never shadows). OS keychain custody applies strictly to Tauri-spawned K2 runs (`k2-dispatch-once.ts` / Tauri-spawned MCP child); standalone host-spawned `architecture/src/mcp-server.ts` reads `process.env` only. On headless Linux without a Secret Service daemon, env-only applies with zero file fallback (`providers.secrets.json` forbidden). |

A missing binary, a missing key, or an unset Jev endpoint fails closed. The desk says which command or variable is missing. It does not invent an agent reply.

## Core capabilities

| Capability | What it does |
|---|---|
| Versioned lifecycle | Stable identities for plan, requirement, acceptance, task, run, session, evidence, decision, and generation, with bounded blocker and approval state |
| Durable event ledger | Idempotent, immutable events in PostgreSQL; the lifecycle projection is rebuildable from the ledger |
| Deterministic workers | One-shot CLI lanes that project state, invalidate stale claims, publish evidence, manage retention, and reconcile knowledge freshness |
| Decision authority | Immutable project-scoped decision lineages that supersede rather than erase, with authority-aware recall |
| Blast-radius invalidation | Typed dependency edges mark dependents stale when a plan, repository, evidence, or governing decision moves |
| Verified resume | One bounded continuity capsule per project/session/digest, capped and redacted, delivered at most once until the host supports acknowledgment |
| Evidence layer | Immutable content-addressed artifacts plus bounded PostgreSQL identity, claim, receipt, lineage, and retention metadata |
| Neutral MCP surface | 13 logical contracts with fixed audiences; caller arguments cannot select trust, audience, or approval |
| Structure hints | Engram 0.29.1 (`@sentropic/engram`, successor to Graphify) supplies replaceable, digest-bound source structure plus bounded deterministic communities and verified membership drill-down that never prove acceptance |
| Local workspace | A React app reading projected PostgreSQL state, with unavailable controls kept visibly closed |

## Authority and achievement

### Authority boundary

The single most important property is who owns what. Nous never becomes a second agent runtime, and the harness never becomes a second source of truth.

```mermaid
flowchart LR
    subgraph HOST["Harness — owns execution"]
        H1["Agent loop and models"]
        H2["Native tools"]
        H3["Permissions and cancellation"]
        H4["Worktrees and processes"]
        H5["Private runtime state"]
    end

    subgraph ADAPTER["Adapter — owns translation only"]
        AD1["Capability declaration"]
        AD2["Bounded event transport"]
        AD3["Bounded result submission"]
    end

    subgraph NOUS["Nous — owns continuity"]
        N1["Contracts, identity, validation"]
        N2["Immutable events and projections"]
        N3["Decisions and invalidation"]
        N4["Evidence links and freshness"]
        N5["Checkpoints and resume"]
    end

    HOST --> ADAPTER --> NOUS
    NOUS -.->|"bounded capsules,<br/>never a second agent loop"| HOST
```

Neither side may cross the line: the harness must not own Nous persistence or lifecycle policy, and Nous core must not own a harness's model/tool loop or decide permissions. The Tauri/Rust host adapter, acting as the ACP client (`cursor-agent`, `agy`, `claude-code` via `claude-agent-acp`, and held `grok-build`), decides permission requests (`inside_workspace` auto-allow when enabled, outside-workspace always deny, in-workspace sensitive files and pathless commands ask the user interactively; operator-window IPC only); the MCP surface and TypeScript services never do. Rust also owns the OS credential store for declared K2 Jev and harness credentials (`XAI_API_KEY`, `CURSOR_API_KEY`, `GEMINI_API_KEY`, `ANTHROPIC_API_KEY`), injecting secrets strictly into spawned child environments for Tauri-spawned runs (`k2-dispatch-once.ts` / ACP child processes), while standalone `architecture/src/mcp-server.ts` remains `process.env`-only.

### Why a plan does not become "achieved" easily

```mermaid
stateDiagram-v2
    [*] --> proposed
    proposed --> approved: plan ratified
    approved --> active: execution admitted
    active --> blocked: blocker recorded
    blocked --> active: blocker cleared
    active --> verified: focused evidence resolves
    verified --> stale: dependency fingerprint moves
    stale --> active: revalidated against live source
    verified --> achieved: every required gate closed by current evidence
    proposed --> superseded: newer plan replaces it
    approved --> superseded: newer plan replaces it
    active --> superseded: newer plan replaces it
    achieved --> [*]
    superseded --> [*]

    note right of achieved
        Fail-closed today.
        No trusted candidate producer
        is wired, so plans stay open
        rather than being guessed
        into achievement.
    end note
```

Progress indicators, confidence scores, LLM judgements, memory records, graph output, and old PASS labels are inputs to acceptance — never substitutes for it.

## Architecture

### Ownership

| Layer | Owns | Must not own |
|---|---|---|
| Harness (Claude Code is the first reference) | Agent loop, models, native tools, permissions, cancellation, worktrees | Nous persistence or lifecycle policy |
| Harness adapter | Capability translation, bounded event/result transport | A second model loop or lifecycle authority |
| Lifecycle core | Contracts, validation, identity, authority, safety, freshness | Harness-specific execution |
| MCP surface | 13 neutral contracts with fixed audiences | Duplicated core policy or tool sprawl |
| Worker CLI | Running one selected bounded lane once | Scheduling itself, PM authority, autonomous work |
| PostgreSQL | Immutable events and authoritative projections | Raw prompts, transcripts, source bodies, secrets |
| Memory | Bounded continuity with authority pointers | Project knowledge or current PASS proof |
| Graphify | Replaceable source structure and freshness | Decisions, memory, or acceptance proof |
| CDP adapter | Optional server-owned disposable browser target with digest-only evidence | Default runtime or arbitrary user-tab attachment |
| Website preview | Collaborator-owned UI reference and bounded intent fixtures | Production CLI/PTY control, direct DB mutation, or a second authority |
| Tauri/Rust host | ACP client (`cursor-agent`, `agy`, `claude-code` via `claude-agent-acp`, and held `grok-build`), frozen CLI process/PTY lane (`claude`), native control transport, local UI IPC, OS credential store custody, host-side ACP permission policy (workspace auto-allow, outside deny, sensitive/pathless ask) | Model/tool loop, permission bypass, general credential vault, plaintext keyfiles, or lifecycle-policy rewrite |

### Persistence

PostgreSQL is the **only** lifecycle persistence authority — no SQLite, file store, or foreign store competes. Three deliberately non-interchangeable connection strings enforce isolation:

| Variable | Used by | Fail-closed behavior |
|---|---|---|
| `NOUS_DATABASE_URL` | Server and developer tooling | Event store fails closed; no invented state |
| `NOUS_WORKER_DATABASE_URL` | `npm run nous:worker` | Absent means the worker refuses to start; never falls back to the developer URL |
| `NOUS_HOOK_DATABASE_URL` | Activation-gated hooks | Absent means hook delivery degrades silently with zero side effect on the harness |

### No raw durable data

These are explicitly absent from durable PostgreSQL state, memory records, canonical evidence, and committed artifacts:

- Raw prompts, transcripts, and assistant messages
- stdout, stderr, and raw command output
- Source code bodies
- Credentials, tokens, API keys, and secrets

Evidence is stored as bounded metadata plus contained pointers carrying project, trust, freshness, digest/size, claim, lineage, and durability. A forbidden-key traversal rejects offending payloads at the contract boundary, output is redacted at every boundary, and lifecycle event payloads are capped at 10 KiB.

### Worker lanes

`lifecycle-worker` is a deterministic **one-shot** CLI. It never schedules itself; a harness or external scheduler owns repetition. The current 16 lanes (`architecture/src/cli/lifecycle-worker.ts`) are:

`projection`, `invalidation`, `workspace_projection`, `milestone`, `retention`, `payload_janitor`, `compiled_context_janitor`, `graphify_schedule`, `graphify_publication`, `orientation_projection`, `main_resume`, `evidence_publication`, `evidence_recovery`, `knowledge`, `knowledge_publication`, `knowledge_reconciliation`.

Lane order is deliberate — for example, `knowledge_reconciliation` runs after `invalidation` so it reads the staleness verdict that lane just wrote, while `knowledge_publication` publishes only machine-attributable admitted candidates and holds human-decided ones without minting a reviewer identity.

### MCP surface

13 logical contracts, audited rather than fixed. Trusted startup selects the audience; caller arguments never do.

| Contract | Audience | Responsibility |
|---|---|---|
| `route_request` | Diagnostic | Deterministic request classification |
| `authorize_action` | Default agent | Action, mission, and runtime gates |
| `workspace` | Default agent | Project bootstrap and task summaries |
| `authority` | Default agent | Decision authority and bounded governance search |
| `answer_guard` | Default agent | Deterministic critic and retrieval failure response |
| `repo` | Default agent | Live repository reads |
| `graph` | Default agent | Graphify structure reads |
| `evidence` | Default agent | Evidence inspection and promotion |
| `memory` | Default agent | Continuity recall, status, and checkpoints |
| `orchestrate` | Default agent | Validates host-supplied plans; does not execute them |
| `submit_result` | Host adapter | Accepts bounded trusted-host results |
| `job_status` | Default agent | Executor job lifecycle and progress |
| `knowledge_dispatch` | Default agent | Current-session K1 claim and bounded K2 result submission under exact startup grants |

## Developer setup and checks

Requires Node.js with npm and a reachable PostgreSQL instance.

```bash
npm install
```

Check local prerequisites after installing dependencies:

```bash
npm run doctor
# Machine-readable output
npm run --silent doctor -- --json
```

The doctor checks Node compatibility, dependency resolution, PostgreSQL binaries,
explicit acceptance URL configuration, optional `.env` presence, the local
acceptance port, and Claude CLI availability. It never loads `.env`, starts a
database, runs migrations, or changes configuration. Missing optional setup is
reported as a warning; passing diagnostics does not prove runtime or acceptance
readiness. Details: [`scripts/acceptance/README.md`](scripts/acceptance/README.md#local-setup-diagnostics).

Configure trusted startup values. Never put secrets in the browser.

```bash
cp .env.example .env
```

Every `/api` route except health requires the bearer token. The per-minute request limit defaults to 120 in code (`NOUS_V2_RATE_LIMIT_PER_MINUTE`; mutating routes default to 20 via `NOUS_V2_MUTATION_RATE_LIMIT_PER_MINUTE`), but `.env.example` ships `NOUS_V2_RATE_LIMIT_PER_MINUTE=60`, which overrides the default once copied.

At minimum set `NOUS_ROOT`, `NOUS_PROJECT_SLUG`, `NOUS_PROJECT_ID`, `NOUS_DATABASE_URL`, and a random `NOUS_V2_API_TOKEN` of at least 32 characters. `.env.example` documents the common startup variables, including the separate worker and hook database URLs; bounded server limits also have safe defaults in runtime configuration.

```bash
# Static gates and unit/guard tiers (no PostgreSQL or browser required)
npm run typecheck
npm run test:unit
npm run test:guards

# Full TypeScript test suite (run `npm run build` first so browser tests see a fresh dist/)
npm run build
npm test

# Backend on 127.0.0.1:4500 plus the Vite frontend on 127.0.0.1:4501
npm run dev

# Repository security scan (exits non-zero only on high-severity findings)
npm run security:audit

# Rust host clippy and tests (TAURI_CONFIG avoids requiring a prebuilt dist/)
TAURI_CONFIG='{"build":{"frontendDist":"icons"}}' cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings
TAURI_CONFIG='{"build":{"frontendDist":"icons"}}' cargo test --manifest-path src-tauri/Cargo.toml

# Typecheck, build, and test in one pass
npm run smoke:prod
```

Other entry points:

```bash
# Serve the neutral MCP surface
npm run nous:mcp

# Run one deterministic worker lane once
npm run nous:worker -- --lane projection

# Scaffold the local projects/<slug>/ workspace files (needs a slug; creates no PostgreSQL row)
npm run project:bootstrap -- nous
```

The local workspace serves `/` for active work, `/evidence` for proof artifacts, and `/structure` for source structure, with `/health`, `/alerts`, and `/checks` retained as deep-linkable secondary surfaces. Controls whose backing seam is not connected stay visibly disabled rather than pretending to work. [`docs/design/mockups/nous-product-workspace.html`](docs/design/mockups/nous-product-workspace.html) is the approved product UI target; the current React implementation is partial and does not yet satisfy that mockup or D0 website acceptance.

### Acceptance runs — read this first

> **Warning:** lifecycle acceptance mutates schema. It must only ever run against a disposable local cluster on `127.0.0.1:55433`. Never point it at a developer or production database.

The guard refuses to connect unless `NOUS_ACCEPTANCE_DATABASE_URL` resolves to exactly `127.0.0.1:55433/nous_acceptance` and differs from both `NOUS_DATABASE_URL` and `NOUS_WORKER_DATABASE_URL`. `localhost` and `::1` are rejected. The harness never reads `.env`.

```bash
npx tsx scripts/acceptance/local-pg.ts start
NOUS_ACCEPTANCE_DATABASE_URL=postgresql://nous_acceptance:nous_acceptance_password@127.0.0.1:55433/nous_acceptance \
  npx tsx scripts/acceptance/run-acceptance.ts
npx tsx scripts/acceptance/local-pg.ts stop
```

`stop` destroys the throwaway data directory. Always run it, including after failed runs. Full procedure and fail-closed invariants: [`scripts/acceptance/README.md`](scripts/acceptance/README.md).

Verification is local by design. No GitHub Actions or Docker acceptance is required.

## Limitations and roadmap

Stated plainly, because overstating them is the failure mode this project exists to prevent.

**Not available today**

- **Claude Code PTY terminal lane is frozen and unproven live.** The **ACP Agent desk** is separate: it drives admitted local sessions (`cursor-agent` and `agy`, plus mock-proven/held `claude-code` and `grok-build`) and has a mock-ACP Golden-Path proof (see [docs/STATUS.md](docs/STATUS.md)). On the frozen PTY terminal lane, `src-tauri/` contains the transport library, the bounded PTY reader/output queue and output/reap handling, and a packaged desktop shell serving the existing React UI, with local operator IPC and navigation containment. The shell's `LocalAdmissionAuthority` calls the authenticated TypeScript native-admission routes and returns `authority_unavailable` only when that local handoff or server cannot be reached. A V2 start can be admitted, while `/admission/resume` always returns `resume_unavailable`. The "Host PTY Diagnostics" pane binds the server-admitted execution and sends controls. Still open on the PTY lane: PTY resume, a live Claude CLI PTY run with consumed-byte proof, process-tree crash recovery, and integrated desktop acceptance. The unbound web `HostControlService` still reports all four controls (`start`, `stop`, `liveInput`, and `nativeResume`) as `false`. [Local shell build/proof procedure](docs/plans/contracts/NOUS_TAURI_HOST_ADAPTER_V1.md#7a-local-desktop-development-and-shell-proof).
- **No project-folder picker in the UI yet.** The ACP desk reads `NOUS_HARNESS_CWD` at startup and otherwise launches agents in the host's current working directory (the Nous checkout).
- **No accepted semantic intelligence.** K4 truth resolution, the bounded knowledge overview, its production orientation caller, and the read-only mission-advisory consumers exist and now default ON in code at `c067f8ba50edc93090526339c70602083d870e7b` for the live trial, with explicit false/malformed values retaining the fail-closed path. That code default is not acceptance: a single-repository project-derived corpus remains a mechanically classified bounded ceiling with a lane-declared P0 floor and historical `activationEligible: false`, and multi-project corpus proof plus measured quality/provenance/recall/capsule-size/fallback/latency/cost thresholds remain open.
- **Task-context delivery is partial (ACP Turn 1 wired; PTY live proof and expansion open).** On the **ACP Agent desk**, `src-tauri/src/acp/context_bridge.rs` fetches bounded metadata-only task context and prepends `[Nous K5 Task Context v1]` on Turn 1 when admitted (mock-ACP verified). The pure frozen `task` compiler has a default-ON mandatory-authority caller at the canonical host-control start seam, with explicit disable retained, and the production cache path is wired. On the frozen PTY lane, a V2 start is admitted when the active project root is resolved and the started CLI's `SessionStart` hook collects context from `GET /api/host-control/start-context`; admission only checks that delivery is reachable, so live PTY consumed-byte proof is still open. The pure capped `expansion` compiler remains without a delivery caller. The deleted legacy builder must not be restored.
- **No automatic achievement.** Blocked until a trusted producer supplies current dependency fingerprints.
- **No automatic knowledge ratification.** Publication, lineage retirement, and alias acceptance each require a reviewer identity that database constraints refuse to let a worker mint for itself. These stay human-driven by design.
- **No wired three-purpose context compiler.** Pure compiler cores now exist for all three output purposes — orientation, frozen `task`, and capped `expansion` — plus a pure overview-v2 record mapper; the mapper translates only ungoverned `explicit_fact` items into P2 metadata and cannot satisfy mandatory P0 by itself. The compiled-context cache is production-wired: the task composer consumes it authority-first through the forward-only v2 store with exact-identity keys and payload-schema validation, and the registered `compiled_context_janitor` lane bounds its lifetime. ACP Turn 1 attaches `[Nous K5 Task Context v1]` via `context_bridge.rs`, and the frozen PTY path exposes `GET /api/host-control/start-context`, while live PTY consumed-byte proof and `expansion` delivery remain open. The task compiler has synthetic and single-repository project-derived measurements, neither of which closes representative sampling or activation.
- **Multi-harness proof is mock-only.** `cursor-agent` and `agy` are supported over ACP and exercised against mock ACP servers by the Golden-Path proof; a headless real-turn smoke for Cursor exists (`scripts/acceptance/cursor-acp-real-turn-smoke.ts`), though this README does not claim a full live multi-harness acceptance pass. `claude-code` (US-25 phase 1, via `claude-agent-acp`) is `mock-proven only`, live `UNPROVEN`, and held from auto-fallback. `grok-build` is `mock-proven only`, live `UNPROVEN`, and held from auto-fallback; `OQ-7` was waived by Adit on 2026-12-08 (mock-only proof accepted; live grok smoke deferred), see [`docs/decisions/adit-oq7-waiver.md`](docs/decisions/adit-oq7-waiver.md). The separate Claude Code PTY terminal lane is frozen (`do not extend`).
- **No standalone desktop installer yet.** `v0.1` runs from source via `npm run desktop`. `src-tauri/tauri.conf.json` has `"bundle": { "active": false, "targets": [] }`, so running the desktop app requires the installed development toolchain/runtime. The website remains a visual and contract preview, not a competing host runtime.

**In progress**

- **Desktop usability & packaging** — UI project-folder (`cwd`) picker, cross-platform CLI discovery/doctor probes, and future release packaging.
- **K4** — bounded truth resolution and consumers on top of the accepted K3 resolver.
- **Website acceptance** — the local workspace is integrated with its acceptance gate still open.
- **Evidence and workspace publication** — crash-recoverable lanes exist; an originating production producer and cross-lane acceptance remain open.

**Out of scope**

Nous does not become an OS, terminal emulator, model provider, account manager, general credential vault, model-routing gateway, or universal autonomous agent. Provider and model gateway scope was deliberately removed rather than retained. The narrow exception is BYOK: Rust (Tauri host) stores declared K2 Jev and optional harness keys in the OS credential store (Windows Credential Manager, macOS Keychain, Linux Secret Service — never in a plaintext file such as `providers.secrets.json`, with headless Linux falling back strictly to non-empty `process.env` and UI/API exposing only `configured` + source metadata) and injects the K2 secret strictly into Tauri-spawned K2 runs, leaving standalone `architecture/src/mcp-server.ts` env-only.

### Recorded K4 pilot receipt

Kept here as the recorded pilot receipt. The full checkpoint log is in [`docs/STATUS.md`](docs/STATUS.md).

- Knowledge lane **K4 has flag-gated production consumers** and exact descriptive P2 task composition; checkpoint `c067f8ba50edc93090526339c70602083d870e7b` makes overview, mission advisory, mandatory task, and mandatory orientation default ON for the live trial, with explicit disable retained. A scoped disposable-PostgreSQL pilot used synthetic semantic fixtures through the real production persistence/caller path and enabled the overview, mission-advisory, and mandatory-task flags across all 42 migrations: overview 6/6 and mandatory-authority 13/13 passed with zero skips; descriptive exact knowledge entered P2 while P0 remained mandatory, governed normative knowledge degraded, foreign-project knowledge was excluded, and reads stayed deterministic/read-only. The exact-HEAD Hermes pointer-metadata pilot is accepted at `7a99e0fd05a2ad30243153d2e92ac867cfe86c02`: 0/20 historical eligible pointers overlapped Git HEAD, all 20 degraded because the baseline namespace is runtime/untracked, real mandatory composition produced P0=4 and P2=0, the K4 resolver was invoked but projected no overview, and `activationEligible` remained false. These pilots prove mechanics and honest absence, not learned Hermes semantics. The code default is ON for the live trial while an explicit false or malformed value stays fail-closed; closure still requires the authorized read-only `my-monorepo`, `routersmartpos`, and `fraud-report-system` corpus, measured quality/provenance/recall/capsule-size/fallback/latency/cost thresholds, and live host delivery. The current tree carries 49 migrations including the task-scoped mandatory-context successor and the `lifecycle_events` alias view; the pilot's 42-migration receipt remains true at its recorded checkpoint.

## Delivery and future service boundary

Reviewed work lands as exact-SHA checkpoints. A later slice reuses accepted proof only after demonstrating that its changed paths do not intersect the proof's bounded coverage; schema, authority/security, and toolchain changes deliberately invalidate broader gates. Independent lanes may run in parallel, but semantic fan-in is serial and each reviewed green slice is committed and pushed immediately instead of waiting for the entire roadmap.

Nous currently remains one local product. After stability, a possible open-core/hosted split must preserve a fully useful account-free local core: lifecycle authority, harness execution, deterministic context, evidence identity, and private project data stay local. A hosted tier may synchronize or manage bounded pointers, hashes, receipts, and projections, but never becomes lifecycle authority, permission enforcement, a provider/model gateway, or the default recipient of raw source, prompts, transcripts, output, credentials, or secrets. The product license is the GNU AGPL v3 (see [License](#license)). No repository split is selected yet.

## Repository layout

| Path | Contents |
|---|---|
| `architecture/src/` | TypeScript server (`server.ts`, `lib/server/{http-app,route-handlers}.ts`), MCP surface (`mcp/`), lifecycle/context/knowledge/integration libraries (`lib/`, including `lib/integrations/claude/`), worker CLIs (`cli/`), routes, and guard tests |
| `architecture/db/` | `schema.sql` and the 49 SQL migrations in `migrations/` |
| `src/` | React operator UI (`App.tsx`, `components/` including `workspace/{AgentDesk,AgentConfigOptionsPicker,AgentDeskHeader,AgentThreadToolbar,AgentFallbackReplayBar,AgentPromptComposer}.tsx`, `integrations/{cursor,antigravity,claude,grok}/`, `pages/`, `lib/` including `acp-desk{,-types,-options,-actions}.ts`) |
| `src-tauri/` | Rust/Tauri host: ACP runtime core (`src/acp/{mod,child_transport,session_lifecycle,catalog_and_options,permission_broker,update_stream,turn_watchdog,turn_settlement,session_recovery,resume,continue_thread,permissions,context_bridge}.rs`), per-integration drivers (`src/acp/integrations/{cursor,antigravity,claude,grok}/`), IPC commands (`src/acp/commands/`), OS keychain custody (`keychain.rs`), settings store (`src/settings_store/{mod,types,validation}.rs`), and `tests/` |
| `scripts/` | Desktop supervisor (`nous-desktop.ts`, `desktop/{logger,managed-postgres,migrations,process-runner}.ts`), local doctor, security audit, project bootstrap, and `acceptance/` harnesses |
| `docs/` | Product, architecture, plans, contracts, decisions, and contributor docs (see Documentation) |

## Security posture

- **Network surface:** the backend binds `127.0.0.1` by default (`NOUS_V2_BIND`), requires a bearer token of at least 32 characters, and denies every `/api` route except health by default. Rate limits are bounded per client.
- **Secrets:** provider and K2 credentials live in the Rust OS credential store or a non-empty environment override, never in plaintext files, database rows, logs, or API responses. Native OS keychain backends are `UNPROVEN` outside the headless-Linux env-only path.
- **Permissions and process trust boundary:** the Tauri/Rust ACP client decides tool permission requests sent over ACP: workspace paths auto-allow when enabled, outside-workspace paths are denied, and sensitive or pathless requests ask the operator (60 s timeout, then cancel). ACP child processes run with the local user's OS privileges and are **not** kernel-sandboxed; permission prompts depend on the harness requesting approval. Nous core and MCP never enforce host permissions.
- **Durable data:** no raw prompts, transcripts, stdout/stderr, source bodies, or secrets in PostgreSQL, memory, or Git; lifecycle event payloads are capped at 10 KiB.
- **Scanning:** `npm run security:audit` scans tracked text, dotfiles, and Rust/TOML sources for secret patterns. Never commit `.env`.
- **Disclosure policy:** report vulnerabilities privately via [`SECURITY.md`](SECURITY.md) (GitHub Security Advisories).

## Documentation

| Document | Purpose |
|---|---|
| [`docs/README.md`](docs/README.md) | Documentation index |
| [`docs/STATUS.md`](docs/STATUS.md) | Detailed checkpoint/SHA status log and delivery-wave record |
| [`docs/product/NOUS_LIVING_PRD.md`](docs/product/NOUS_LIVING_PRD.md) | Product intent, boundaries, and success measures |
| [`docs/product/NOUS_DEFINITION_OF_DONE.md`](docs/product/NOUS_DEFINITION_OF_DONE.md) | Acceptance contract and evidence ladder |
| [`docs/plans/NOUS_MASTER_PLAN.md`](docs/plans/NOUS_MASTER_PLAN.md) | Authoritative implementation sequence and lane status |
| [`docs/architecture/NOUS_LIVING_ARCHITECTURE.md`](docs/architecture/NOUS_LIVING_ARCHITECTURE.md) | Current runtime architecture reference |
| [`docs/architecture/NOUS_MULTI_PROJECT_CONTINUITY.md`](docs/architecture/NOUS_MULTI_PROJECT_CONTINUITY.md) | Continuity, workspace boundaries, outage, and scheduling |
| [`docs/architecture/NOUS_EVIDENCE_SPEC.md`](docs/architecture/NOUS_EVIDENCE_SPEC.md) | Evidence identity, claim anchors, authority, and invalidation |
| [`docs/architecture/NOUS_KNOWLEDGE_AND_DECISIONS_SPEC.md`](docs/architecture/NOUS_KNOWLEDGE_AND_DECISIONS_SPEC.md) | Typed knowledge identity, freshness, and decision authority |
| [`docs/architecture/NOUS_CONTEXT_AND_CACHE_SPEC.md`](docs/architecture/NOUS_CONTEXT_AND_CACHE_SPEC.md) | Deterministic context compiler and compiled-context cache |
| [`docs/mcp/MCP_LAYER_FOLDERS.md`](docs/mcp/MCP_LAYER_FOLDERS.md) | Agent-owned workspace folder layout |
| [`docs/plans/contracts/`](docs/plans/contracts/) | Versioned host, lifecycle, and artifact contracts, including the ACP desk vs. host-control ADR |
| [`docs/decisions/adit-oq7-waiver.md`](docs/decisions/adit-oq7-waiver.md) | Owner waiver of `OQ-7` (mock-only proof accepted for `grok-build`; live grok smoke deferred) |
| [`scripts/acceptance/README.md`](scripts/acceptance/README.md) | Guarded disposable PostgreSQL acceptance |
| [`CONTRIBUTING.md`](CONTRIBUTING.md) | Contributor setup, test commands, PR conventions, and AGPL-3.0-only terms |
| [`SECURITY.md`](SECURITY.md) | Private vulnerability reporting, supported versions, and trust boundaries |
| [`AGENTS.md`](AGENTS.md) | Product, authority, data-safety, workspace, and delivery governance |
| [`docs/contributing/SUBAGENTS.md`](docs/contributing/SUBAGENTS.md) | Coordinator/subagent dispatch, review, fan-in, checkpoint, and documentation protocol |

## Contributing

See [`CONTRIBUTING.md`](CONTRIBUTING.md) for local setup, test commands, branch/PR conventions, and AGPL-3.0-only licensing terms. Read [`AGENTS.md`](AGENTS.md) for the product governance rules, delivery-channel boundaries, and evidence precedence that every change is held to.

Two rules matter more than the rest:

1. **Evidence before achievement.** "Implemented", "tests pass", and "an agent said PASS" are inputs to done, not synonyms for it.
2. **Live reality outranks continuity.** Live repository and runtime beat structure hints, which beat inspected evidence, which beats memory. Verify current-state claims against live source.

## License

Nous is licensed under the GNU Affero General Public License v3.0 only. The full license text is in [LICENSE](LICENSE).

Copyright (C) 2026 Ikhwan Aditya Putra (ikhwan-Ap).

Modified versions, including versions offered over a network or as a service, must release their corresponding source under the same license and keep this attribution. See [NOTICE](NOTICE).
