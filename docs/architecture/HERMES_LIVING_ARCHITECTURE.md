# Nous — Living Architecture

Status: living reference, matches `NOUS_LIVING_PRD.md` v0.2 and `NOUS_DEFINITION_OF_DONE.md` v0.2.

## Thesis

Nous is a **durable lifecycle and context control plane for agentic software work**. The host (Claude Code today) executes the work. Nous makes it continuable, inspectable, governable, and portable across sessions and hosts without replacing the agent loop, models, tools, permissions, or worktree runtime.

```
Intent → ratified plan → bounded task capsules → host-native execution
       → durable events → projected state → evidence-backed achievement
       → verified resume → next safe action
```

## Data flow

```
Host (Claude Code)
  │ hooks (fast observers, dedicated database URL)
  ▼
Lifecycle events → hermes_events (PostgreSQL, idempotent, immutable)
  │
  ├─► Workers (serial, advisory-locked, one cursor per authority):
  │     projection    → lifecycle_projection_state (plans, tasks, main-resume)
  │     invalidation  → decision_authority_store (supersedes, never deletes)
  │     achievement   → atomic core ready; trusted candidate producer still blocked
  │     milestone     → memory_records via transition key
  │     retention     → soft-deletes expired payloads; preserves authority/evidence
  │     graphify_schedule   → prepared fingerprint/digest receipt (G2)
  │     graphify_publication → publish bundle, reconcile annotations (G3), advance cursor
  │     main_resume   → bounded resume capsule published to projection
  │     payload_janitor → expires disposable artifact payloads
  │
  ├─► Orchestration flow:
  │     plan → orchestration_submissions (active lease, generation fence, row-locked)
  │     task capsules (frozen, scope-bound, dependency-fingerprinted) → host dispatch
  │     submit_result (validates against active plan + generation + lease epoch)
  │
  └─► Agents query current state through 12-contract neutral MCP surface
```

## Ownership

| Layer | Owns | Must not own |
|---|---|---|
| Host (Claude Code) | Agent loop, models, native tools, permissions, cancellation, worktrees | Nous persistence or lifecycle policy |
| Lifecycle core (`lib/lifecycle/`) | Contracts, validation, identity, authority, safety, freshness | Host-specific execution |
| PostgreSQL | Immutable events and authoritative operational projections | Raw prompts, transcripts, stdout/stderr, source bodies, secrets |
| Workers (`lib/lifecycle/*-worker.ts`) | Projection, invalidation, milestones, retention, janitor, Graphify, main-resume; atomic achievement core is not yet fed by a trusted candidate producer | PM authority or unconstrained autonomous work |
| Evidence layer | Resolvable artifacts under `runtime/evidence/` plus durable pointers | Lifecycle authority or unrestricted raw output |
| Memory (`lib/persistence/memory-hybrid.ts`) | Bounded continuity and provenance-bound checkpoints | Current PASS proof |
| Graphify (`lib/integrations/graphify.ts`) | Replaceable source structure and freshness | Decisions, memory, or acceptance proof |
| Omni (`lib/integrations/omni-*.ts`) | Isolated measured output distillation in shadow | Security filter, orchestrator, graph, memory, or public MCP surface |
| Browser (`lib/browser/`) | Playwright CDP mechanics, evidence capture | Lifecycle authority or a 13th MCP contract |
| Tauri shell (future) | Local control room and notification UX, consuming projected state from PostgreSQL | A second backend authority |

## PostgreSQL topology

- PostgreSQL is the **only** Nous lifecycle persistence authority. No SQLite, file, or foreign store competes.
- Three deliberately non-interchangeable connection strings in `.env.example`:
  - `HERMES_DATABASE_URL` — developer/server DB (events, projection, memory, artifacts). Shared pool via `pg` (`lib/events/store.ts`, `lib/persistence/executor-persistence-internal.ts`).
  - `HERMES_WORKER_DATABASE_URL` — mandatory explicit for `npm run nous:worker`. Workers **never** fall back to the developer URL. Fail-closed: absent = refused start.
  - `HERMES_HOOK_DATABASE_URL` — activation-gated. Hooks **never** read developer or worker DBs. Absent = hook delivery degrades silently, zero side effect on host.
- SQLite appearances are always non-authoritative:
  - 9Router adapter opens the external 9Router app's own `db/data.sqlite` for model-import reads via `better-sqlite3`.
  - Omni shadow scratch databases are ephemeral/internal SQLite; Nous never queries them; only validated metadata reaches PostgreSQL.

## 12 neutral MCP contracts

The default public surface is exactly 12 logical contracts. Source: `architecture/src/mcp/facades/catalog.ts`. The 74 legacy tools remain callable through explicit compatibility opt-in (`HERMES_MCP_SURFACE=legacy`) but carry dispositions and replacement gates defined in `architecture/src/lib/lifecycle/contracts.ts`.

| Contract | Audience | Delegates to (legacy tools) |
|---|---|---|
| `route_request` | Diagnostic | detect_signal, classify_project_context, reconcile_high_risk |
| `authorize_action` | Default agent | action_gate, mission_boundary_check, runtime_state |
| `workspace` | Default agent | project_brief, task_index, list_briefs, project_ensure |
| `authority` | Default agent | quiet_decision_lookup, governance_memory_search |
| `answer_guard` | Default agent | critique_answer, retrieval_failure_message |
| `repo` | Default agent | repo_status, repo_diff_*, repo_read_file, repo_search |
| `graph` | Default agent | graphify_status, graphify_query, code_index_summary |
| `evidence` | Default agent | evidence_inspect, promote_to_evidence |
| `memory` | Default agent | memory_recall, memory_status, memory_checkpoint |
| `orchestrate` | Default agent | Validates host-supplied plan; returns validated capsule-ready plan |
| `submit_result` | Host adapter | Accepts bounded structured results from trusted host |
| `job_status` | Default agent | Composer/executor task lifecycle and progress |

Caller arguments **cannot** select trust, audience, or approval. The surface is selected at startup via `HERMES_MCP_SURFACE` (defaults to neutral).

## Orchestrate: validation-only

The `orchestrate` facade (`lib/orchestration/plan-provider.ts`) validates a host-supplied plan against `validateOrchestrationPlan`: task DAG (no cycles, up to 100 tasks, declared capabilities), isolation mode (`none` or `worktree`, host-owned), review policy, stop conditions. It returns the validated, deep-copied plan. The host owns execution; Nous validates structure.

`submit_result` (`lib/orchestration/submit-result.ts`) receives bounded structured results, validates against the active plan plus generation and coordinator lease epoch, rejects stale, duplicate, or wrong-capsule results, and appends idempotent lifecycle events (`lifecycle:task:updated`).

## Failure and degraded behavior

| Failure | Behavior |
|---|---|
| PostgreSQL unavailable | Event store fails closed. Memory degrades with `db: skipped` / `db: error` reason. Server startup may fail. No invented state. |
| Worker DB absent/unset | Worker refuses to start (fail-closed; no developer-DB fallback). |
| Hook DB absent/unset | Hook delivery degrades silently; zero side effect on host. |
| Corrupt projection | `validStoredProjection` detects cursor/state/schema mismatch; fails closed. Projection is rebuildable from the event ledger. |
| Graphify missing or stale | Structure hints degrade (`freshness: missing` or `stale_risk`). Live `repo_*` tools remain current-state authority. |
| Memory authority lookup fails | Decision-class hits excluded from recall/status. Continuity hits still served with explicit non-authoritative label. |
| Omni disabled | Non-blocking shadow evaluation; no production behavior depends on it. |
| Stale generation, lease, or capsule | `submit_result` and achievement reject with explicit error codes. |
| Exact retry | Idempotency keys make retries inert (`ON CONFLICT DO NOTHING`). Changed-input retry on same key returns `idempotency_conflict`. |
| MCP tool error | Return tool error; no autonomous fallback execution. |

## Omni: shadow, default-off

Omni (`architecture/src/lib/integrations/omni-shadow-evaluation.ts`, `omni.ts`, `omni-signal-sandwich.ts`) is a measured output distillation experiment. Runs only on eligible bounded command classes (`test_runner_output`), in isolated ephemeral attempts. The deterministic signal-sandwich scanner is **required-signal authority** — never the Omni binary. Raw output is ephemeral; PostgreSQL stores only bounded metadata: identities, version digests, byte/token counts, exit/terminal parity, signal counts, latency, fallback, and verdict — never raw stdout, stderr, transcript, or source. Attempt directories are removed after each evaluation; failed cleanup leaves a detectable `.omni-stale-attempt-marker` (explicitly not canonical evidence). Omni **never** controls execution or proof.

## CDP: optional stable-MVP adapter

Playwright-based CDP is confined to `architecture/src/lib/browser/` (`engine.ts`, `session.ts`, `store.ts`, `evidence.ts`, `url-policy.ts`) and is never the default runtime. Stable MVP accepts only controlled disposable browser provenance, explicit real target IDs, session/target/origin-bound scoped approval with expiry, per-target mutation locking, cancellation, post-redirect origin validation, and digest-only evidence; it never attaches implicitly to the first or an arbitrary user tab and never persists raw page text, DOM, storage, or screenshots. Browser capabilities remain an optional/host-native adapter rather than a 13th neutral MCP contract. Stable MVP deliberately supports one server-owned disposable target per session: a temp profile and loopback debug port are created server-side, Playwright's page is matched to the exact CDP target ID, mutations require scoped expiring origin-bound approval, evidence is digest-only, and cancellation closes the owned context and removes the profile. The React direct-control panel remains fail-closed; browser task status is separately visible. Rich multi-target recovery and the Tauri control-room experience remain post-stable.

## Tauri: future

The PRD reserves a Tauri/React shell as a local control room that consumes the same projected authority from PostgreSQL. It is not a second backend authority. React remains retained in the codebase for this purpose. Not yet implemented.

## Legacy compatibility

The legacy 74-tool MCP surface remains callable through `HERMES_MCP_SURFACE=legacy`. Every legacy tool has one disposition (`PUBLIC_CONTROL`, `POWER_USER`, `CORE_INTERNAL`, `HOST_NATIVE`, `HOOK_EVENT`, `WORKER_JOB`, `MODE_MERGED`, `OPTIONAL_ADAPTER`, `REMOVED`) and one replacement or removal gate in the capability disposition ledger (`contracts.ts`, `buildCapabilityDispositionLedger`). Soft-deprecated tools carry audience tags and description prefixes. Compatibility alias calls emit `mcp_compatibility_alias_call` events for observability. Neutral is the default and recommended surface.

## Graphify: code structure only

Graphify (`architecture/src/lib/integrations/graphify.ts`, `@sentropic/graphify@^0.15.0` pinned as devDependency) produces replaceable code-structure graphs. Prepare and publication/reconciliation worker lanes exist, but polyglot profile wiring and G2–G4 acceptance remain open. Their transaction and advisory-lock contracts must pass the current acceptance gate before the lanes are treated as complete. Task capsules consume bounded node references, graph digest, and freshness only — never the raw graph body. `mayTreatAsPassProof` is always `false`. Missing or stale graphs degrade structure hints without blocking live `repo_*` verification.

## Main resume

A deterministic worker (`architecture/src/lib/lifecycle/main-resume-worker.ts`) derives bounded resume input from projected authority: active plan/task, blockers, active decisions (max 3), latest checkpoint, freshness warnings, and next safe action. The renderer (`architecture/src/lib/context/resume-renderer.ts`) produces a capped capsule (1500 tokens max) with priority-aware shrink, secret redaction before text and digest, and a once-per-digest claim guard (256 digests/scope, bounded scope count). Publication (`architecture/src/lib/lifecycle/main-resume-publication.ts`) binds project, rendered digest, source-state digest, and renderer version (`8`). Delivery is tracked in `main_resume_deliveries` for exactly-once per `(project, session, digest)`.

## No raw durable data

The following are explicitly absent from durable PostgreSQL state, memory records, canonical evidence, and committed artifacts:
- Raw prompts, transcripts, assistant messages
- stdout, stderr, raw command output
- Source code bodies
- Credentials, tokens, API keys, secrets

Evidence is stored as **pointers** (`nous://`, `case://`, `artifact://`, `git://`, `omni-rewind://`) with trust, freshness, and durability metadata. The `findForbiddenPayloadKey` traversal (`contracts.ts`) rejects lifecycle payloads containing raw-key fields (transcript, tooloutput, stdout, stderr, sourcecode, prompt, diff, log, etc.) at the contract boundary. Content is redacted (`lib/security/redaction.ts`) at every output boundary. Lifecycle event payloads are capped at 10 KiB.

## Local acceptance

- Entry: `scripts/acceptance/run-acceptance.ts` — orchestrator that applies `architecture/db/migrations/` in filename order, then runs integration suites.
- Guard: `scripts/acceptance/guard.ts` — requires `HERMES_ACCEPTANCE_DATABASE_URL` to resolve to exactly `localhost:55433/nous_acceptance` and to differ from `HERMES_DATABASE_URL` and `HERMES_WORKER_DATABASE_URL`. A missing migration file is a hard abort.
- Disposable PG: `scripts/acceptance/local-pg.ts` — loopback port 55433, creates and destroys a temp data directory.
- Suites (9): memory-hybrid, lifecycle-event-persistence, orchestration-submissions, host-event-projector, decision-invalidation-worker, lifecycle-achievement, milestone-worker, main-resume-delivery, Graphify publication/reconciliation.
- Full: `npm test` = `tsx --test architecture/src/lib/__tests__/*.test.ts` (~125 test files).
- No GitHub Actions or Docker acceptance is required; verification completes locally before push.
