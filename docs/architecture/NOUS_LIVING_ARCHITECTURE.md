# Nous — Living Architecture

Status: living reference through the current documented checkpoints (2026-09-10): K3 rebuild equivalence, K4/K5 production context composition, exact-identity cache v2, and compiled-context janitor are integrated and proven at their recorded ceilings. The target host runtime is Tauri/Rust: it owns the installed Claude Code child process and PTY while PostgreSQL/TypeScript remain lifecycle authority; the website is a collaborator-owned UI/contract preview. K4 semantic quality and native K5 delivery remain separate parent acceptance gates. The Tauri adapter contract defines the implementation baseline. Packaged shell, bounded PTY reader, observation/reap and startup-timeout code exist at the exact checkpoints below; V1 canonical admission now reaches the TypeScript bridge, while pane identity binding, native readiness and K5 consumption remain unbound. Later on `main` (through `1e5e610`): the "Host PTY Diagnostics" pane binds the server-admitted execution via `GET /api/host-control/admission-status`, a `schemaVersion` `2` start is admitted when the active project root is resolved and the CLI's `SessionStart` hook collects the task context from `GET /api/host-control/start-context`, and the Rust host polls start readiness and promotes the launch with `startup_ready`. Still open on the PTY path: `/admission/resume` returns `resume_unavailable`, plus live Claude CLI PTY consumed-byte proof, process-tree crash-recovery proof, and expansion delivery. Matches the current PRD/DoD after this documentation reconciliation. Canonical detail specifications:
- Multi-project continuity, workspace boundaries, outage, and worker scheduling: [`NOUS_MULTI_PROJECT_CONTINUITY.md`](./NOUS_MULTI_PROJECT_CONTINUITY.md)
- Evidence deduplication, claim anchors, authority, confidentiality, invalidation, and supersession: [`NOUS_EVIDENCE_SPEC.md`](./NOUS_EVIDENCE_SPEC.md)
- Multi-project mission interpretation, typed knowledge identity/granularity/freshness, and decision authority: [`NOUS_KNOWLEDGE_AND_DECISIONS_SPEC.md`](./NOUS_KNOWLEDGE_AND_DECISIONS_SPEC.md)
- Deterministic context compiler, L1/L2 compiled-context cache, and Graphify structural integration: [`NOUS_CONTEXT_AND_CACHE_SPEC.md`](./NOUS_CONTEXT_AND_CACHE_SPEC.md)

## Desktop shell delta — 2026-09-09

`src-tauri/src/bin/nous-host.rs` now serves the packaged existing React UI and
routes local operator-webview IPC through `ipc.rs` to the Rust host library.
Explicit command ACL and navigation/current-origin checks retain the local
boundary. `custom-protocol` is the default direct-Cargo build; no Node PTY host
or production website host was added. At `6db95bd644a36a6adc94f0d77cca4b1dd8d61739`,
`LocalAdmissionAuthority` replaces the unavailable authority: V1 admission is
wired, while V2 context and native resume remain refused.
The reader budget and output/reap integration are implemented; process-tree
crash containment and end-to-end activation still need native proof. Build/probe steps and the measured
Cytoscape/prototype-freeze compatibility constraint are in the
[Tauri contract](../plans/contracts/NOUS_TAURI_HOST_ADAPTER_V1.md#7a-local-desktop-development-and-shell-proof).
This delta supersedes earlier whole-runtime-absence wording, not parent gates.

At `d1b4c12d3b50095f1865a796261704d02c8dc84f`, the supervisor drains the
bounded reader queue, decodes/chunks UTF-8, emits sequenced output/loss events,
retains ownership after read failure and releases only after exit and reader-end
observations. ConPTY finalization closes host-side terminal handles after the
child exit; native `cmd.exe` proof covers the normal observed-exit path, not
arbitrary descendants or crash recovery. The official Tauri API bridge and
session reducers exist; a bootstrap/Work indicator proves IPC reachability,
not workspace bootstrap or launch capability. No live terminal pane consumes
these events yet.

At `49ef2d0b158112824c3654cac8a7740b8f7a2655`, accepted start/resume replies arm
a one-shot 30-second startup deadline. Its unit proof preserves ownership and
suppresses timeout for Ready/Closing states. `UnavailableAuthority` still
prevents such accepted launches in the binary, and no readiness producer exists.
The deadline is preparation for activation, not a working handshake. Proof
counts, review verdicts and coverage invalidators live in the master plan.

The later `ca154c3624287d22cc01a1b6e3e02a1abaf6c924` helper extracts canonical
start preparation without binding admission or changing public replies.
`5eb770a5c94f5e0e34dd50d54b8766c2bd8b5d9e` separates readiness timeout from
transport failure in the renderer. The pane scaffold at
`71306dc06ce29773c6deba44b36a811b34cfe878` is mounted on desktop Work, but its
identity has no production binder: empty-state display and disabled controls
are not live terminal delivery. `eb2052fe15374d22b06d134867a2340e2acedde7` adds
shared JSON wire fixtures for representative TS bridge/Rust serde checks, not
native activation. Remaining pane regressions and exact proof ceilings are
tracked in the master plan; these slices do not close H0 or K5.

The local admission bootstrap is wired at `6db95bd644a36a6adc94f0d77cca4b1dd8d61739`.
The server generates a per-run native bearer and publishes its loopback endpoint
in the user-directory handoff after listening. Rust re-reads it per attempt and
sends both the bearer (host authentication) and `x-nous-session` (session scope).
The `/api/host-control/admission/start` and `/admission/resume` routes reuse
canonical execution resolution and the shared authority-first context composer;
they are not the web control operation routes. Missing/invalid handoff, auth,
scope, authority or context refuses rather than launching. Shutdown removes only
the owning token's handoff. The credential and staging filenames are gitignored;
same-user processes remain inside the filesystem trust boundary.

Cross-language proof covers Rust -> actual TypeScript route over loopback with a
stub resolver, not a production PostgreSQL launch. Only schemaVersion '1' intent
is admitted; V2 refuses `context_incomplete` until exact-byte transport exists,
and resume refuses `resume_unavailable`. The mounted pane now has status/control
and terminal-query reply code, but no production execution-identity binder.
Native readiness, context consumption and integrated desktop acceptance remain
open. The earlier absent-consumer/bootstrap-decision wording is superseded.

The checkpoint notes in this delta describe each slice as of its own
checkpoint. Later on `main` (through `1e5e610`), the "Host PTY Diagnostics" pane
binds the server-admitted execution via `GET /api/host-control/admission-status`,
a `schemaVersion` `2` start is admitted when the active project root is resolved
and the CLI's `SessionStart` hook collects the task context from
`GET /api/host-control/start-context`, and the Rust host polls start readiness and
promotes the launch with `startup_ready`. Still open on the PTY path:
`/admission/resume` returns `resume_unavailable`, plus live Claude CLI PTY
consumed-byte proof, process-tree crash-recovery proof, and expansion delivery.

## Thesis

Local developer diagnostics live in `scripts/local-doctor.ts`, exposed as
`npm run doctor`. They reuse acceptance binary discovery and URL validation,
inspect optional `.env` presence without loading it, and perform bounded TCP
and CLI-version probes. No SQL or lifecycle mutation is issued. This utility
is separate from the server, workers, and host adapter; see the
[acceptance guide](../../scripts/acceptance/README.md#local-setup-diagnostics).

Nous is a **durable orchestration, lifecycle, and context control plane for agentic software work**. Nous owns canonical work identity and continuity; the selected coding harness executes through a bounded adapter. Claude Code is the first proven reference adapter, not the product boundary. Nous does not replace a harness's model/tool loop, permissions, or private runtime state.

```
Intent → ratified plan → bounded task capsules → host-native execution
       → durable events → projected state → evidence-backed achievement
       → verified resume → next safe action
```

## Data flow

```
Selected harness (Claude Code reference adapter shown today)
  │ adapter events (fast, bounded, dedicated database binding)
  ▼
Lifecycle events → nous_events (PostgreSQL, idempotent, immutable)
  │
  ├─► One-shot worker CLI (host/external scheduler owns repetition):
  │     Current lanes (16 total, exact `lifecycle-worker` set):
  │     projection    → lifecycle_projection_state (plans, tasks, main-resume)
  │     invalidation  → decision_authority_store (supersedes, never deletes)
  │     workspace_projection → retryable workspace repair (not DB authority)
  │     milestone     → memory_records via transition key
  │     retention     → soft-deletes expired payloads; preserves authority/evidence
  │     payload_janitor → expires disposable artifact payloads
  │     compiled_context_janitor → bounds disposable compiled-context rows
  │     graphify_schedule   → prepared fingerprint/digest receipt
  │     graphify_publication → publish bundle, reconcile annotations, advance cursor
  │     orientation_projection → bounded file projection for adapter startup delivery
  │     main_resume   → current bounded resume slice published to projection
  │     evidence_publication → finalize verified bodies against the reservation authority
  │     evidence_recovery    → republish only from its own verified digest-addressed stage
  │     knowledge            → K1 eligibility projected from promoted evidence events
  │     knowledge_publication → publishes machine-attributable admitted candidates; holds human-decided ones
  │     knowledge_reconciliation → K3 freshness recomputed from state invalidation wrote
  │
  │     Project-local MCP pull/return bridge:
  │     knowledge_dispatch.claim → one trusted K1 lease + durably recorded bounded K2 capsule
  │     Claude Code reads the canonical source and owns Agent/model/tool execution
  │     knowledge_dispatch.submit → exact capsule/lease restore + validation + unpublished K3 candidates
  │                                + bounded attention receipts + atomic K1 completion
  │     Achievement is not a worker lane: atomic core exists; trusted candidate producer still blocked.
  │     Neither `knowledge` nor `knowledge_reconciliation` publishes, ratifies, persists lineage, nor accepts an alias; `knowledge_publication` mints no reviewer identity.
  │
  │     Integrated service: task composition + authority-first L1/L2 cache
  │     Pending: Tauri/Rust native context handoff and expansion resolver/delivery
  │
  ├─► Orchestration flow:
  │     plan → orchestration_submissions (active lease, generation fence, row-locked)
  │     [target, pending] task capsules (frozen, scope-bound, dependency-fingerprinted) → host dispatch
  │     submit_result (validates against active plan + generation + lease epoch)
  │
  └─► Agents query current state through 13-contract neutral MCP surface
```

## Ownership

| Layer | Owns | Must not own |
|---|---|---|
| Selected coding harness | Native model/tool loop, credentials, permissions, process behavior, and private runtime state | Nous persistence, orchestration identity, or lifecycle policy |
| Harness adapter/local host | Registered launch semantics, capability translation, bounded event/result transport, native-handle mapping | A second model/tool loop or lifecycle authority |
| Lifecycle core (`lib/lifecycle/`) | Contracts, validation, identity, authority, safety, freshness | Host-specific execution |
| PostgreSQL | Immutable events and authoritative operational projections | Raw prompts, transcripts, stdout/stderr, source bodies, secrets |
| One-shot worker CLI (`cli/lifecycle-worker.ts`, `lib/lifecycle/*-worker.ts`) | Run selected bounded projection, invalidation, workspace_projection, milestone, retention, janitor, Graphify schedule/publication, orientation-projection, main-resume, evidence-publication, evidence-recovery, knowledge, knowledge-publication, and knowledge-reconciliation lanes (16 total) once; atomic achievement core is not a lane and is not yet fed by a trusted candidate producer | Repetition, scheduling, PM authority, evidence binding admission, supplying source bytes for evidence recovery, full context compilation, or unconstrained autonomous work |
| Evidence layer | Resolvable immutable artifacts under `runtime/evidence/` plus bounded PostgreSQL identity, claim, digest, receipt, lineage, and retention metadata | Lifecycle authority, unrestricted raw output, or self-verification |
| Project knowledge (K3 integrated; broader acceptance remains open) | Typed project-scoped concepts/assertions, provenance, freshness facets, correction/supersession, and reviewed taxonomy | Decisions, implementation truth, conversation memory, or global domain vocabulary |
| Memory (`lib/persistence/memory-hybrid.ts`) | Bounded continuity and provenance-bound checkpoints | Project knowledge or current PASS proof |
| Graphify (`lib/integrations/graphify.ts`) | Replaceable source structure and freshness | Decisions, memory, or acceptance proof |
| Browser (`lib/browser/`) | Playwright CDP mechanics, evidence capture | Lifecycle authority or an automatic MCP entitlement |
| Local website preview | UI/reference surface and contract preview backed by projected state | Production process ownership, arbitrary process launch, or a second authority |
| Tauri/Rust host | Target local operator runtime; owns the installed Claude CLI child process, PTY, bounded input/output, interrupt, and native-session mapping | A second agent/model/tool loop, credential authority, lifecycle authority, or direct DB mutation |
| Host adapter contract | Stable translation between Tauri/Rust host operations and Nous lifecycle identity/events | Business rules, authority decisions, or unrestricted shell execution |

## PostgreSQL topology

- PostgreSQL is the **only** Nous lifecycle persistence authority. No SQLite, file, or foreign store competes.
- Three deliberately non-interchangeable connection strings in `.env.example`:
  - `NOUS_DATABASE_URL` — developer/server DB (events, projection, memory, artifacts). Shared pool via `pg` (`lib/events/store.ts`, `lib/persistence/executor-persistence-internal.ts`).
  - `NOUS_WORKER_DATABASE_URL` — mandatory explicit for `npm run nous:worker`. Workers **never** fall back to the developer URL. Fail-closed: absent = refused start.
  - `NOUS_HOOK_DATABASE_URL` — activation-gated. Hooks **never** read developer or worker DBs. Absent = hook delivery degrades silently, zero side effect on host.
- No SQLite database remains in the runtime. The one historical exception was scratch storage belonging to the deleted experiment runtime; the only surviving trace is the `ephemeral_sqlite` storage literal in the frozen experiment record validator, which accepts historical records and never opens a database.

## Current MCP audit baseline

The runtime currently exposes 13 logical contracts from `architecture/src/mcp/facades/catalog.ts`; this is current implementation fact, not a sacred product count. Each tool and mode must survive a live-caller, correct-owner, non-duplication, no-domain-hardcode, project-isolation, and acceptance audit. Unsupported compatibility-only or hypothetical surfaces are removed/merged/moved rather than preserved. Legacy catalogs remain non-selectable.

| Contract | Audience | Owner |
|---|---|---|
| `route_request` | Diagnostic | deterministic request classification and reconciliation |
| `authorize_action` | Default agent | action, mission, and runtime gates |
| `workspace` | Default agent | project bootstrap and task summaries |
| `authority` | Default agent | decision authority and bounded governance search |
| `answer_guard` | Default agent | deterministic critic and retrieval failure response |
| `repo` | Default agent | live repository reads |
| `graph` | Default agent | Graphify structure reads |
| `evidence` | Default agent | evidence inspection and promotion |
| `memory` | Default agent | continuity recall, status, and checkpoints |
| `orchestrate` | Default agent | validates host-supplied plans |
| `submit_result` | Host adapter | accepts bounded trusted-host results |
| `job_status` | Default agent | executor job lifecycle and progress |
| `knowledge_dispatch` | Default agent | current-session K1 claim and bounded K2 result submission under exact startup grants |

Caller arguments **cannot** select trust, audience, project binding, lease/fence identity, or approval. Trusted startup selects only the neutral audience catalog and exact mutating-operation grants. `knowledge_dispatch` is included only when a real database-backed dependency is configured; otherwise it is absent rather than published without a handler.

## Advisory verdicts, enforced policy

`authorize_action` classifies; it does not enforce. Every classifying response carries `AUTHORIZE_ACTION_ADVISORY` (`mcp/facades/authorize-action.ts`), which declares `authoritative: false`, names `host_permission_system` as the enforcement authority and `pm` as the approval authority, and is metadata that never participates in computing a verdict. A high-risk classification does not block a host tool call — the host permission system does that, and PM owns approval.

The advisory object is frozen because it is shared **by reference** with every response: without the freeze, one consumer mutating the advisory it was handed would rewrite the enforcement and approval framing of every later verdict the facade returned.

The one refusal Nous does enforce is on its own mutating contract surface, and that policy is immutable at runtime rather than only in the type system (`mcp/facades/policy.ts`, hardened at `0306c42`):

- `MODE_EFFECTS` is deep-frozen — the outer facade map and every per-facade mode map. `as const` is compile-time only, and the table is exported, so an importer could otherwise downgrade a mutating mode to `read` and walk past the PM approval gate.
- The derived allowed-mode arrays are frozen, so an importer cannot `push('wipe')` an undeclared mode into the gate `authorizeNeutralFacadeCall` consults.
- `NEUTRAL_APPROVABLE_OPERATIONS` does not alias the private set at all. Shadowing `add`/`delete`/`clear` would be insufficient, because a `Set` keeps contents in internal slots and `Set.prototype.add.call(exported, x)` reaches through any own-property shadow. The export is a view owning no `Set` internal slots: prototype mutators throw, while `has`, `size`, and iteration read a private copy. That prevents minting an approval key a trusted startup grant would honour, and prevents dropping a real one.

Because the approvable-operation keys, allowed modes, and protected-operation lookup are all derived from the one effect declaration, a mutating mode cannot be introduced without also introducing its approval key.

## Orchestrate: validation-only

The `orchestrate` facade (`lib/orchestration/plan-provider.ts`) validates a host-supplied plan against `validateOrchestrationPlan`: task DAG (no cycles, up to 100 tasks, declared capabilities), isolation mode (`none` or `worktree`, host-owned), review policy, stop conditions. It returns the validated, deep-copied plan. The host owns execution; Nous validates structure.

`submit_result` (`lib/orchestration/submit-result.ts`) receives scoped v2 bounded structured results, validates against the active plan and immutable submission generation, resolves the current coordinator lease epoch server-side, and exact-equality checks each task's persisted host-supplied capsule/dependency identity before appending idempotent lifecycle events (`lifecycle:task:updated`) transactionally. Lease epoch remains coordinator-liveness metadata and is not part of logical result identity. The host-supplied `dependencyDigest` is an opaque immutability token: Nous validates shape and equality but does not independently recompute its dependency set. The deleted task-capsule builder stays absent; this is an admission fence, not a Nous-owned compiler.

## Failure and degraded behavior

| Failure | Behavior |
|---|---|
| PostgreSQL unavailable | Event store fails closed. Memory degrades with `db: skipped` / `db: error` reason. Server startup may fail. No invented state. |
| Worker DB absent/unset | Worker refuses to start (fail-closed; no developer-DB fallback). |
| Hook DB absent/unset | Hook delivery degrades silently; zero side effect on host. |
| Corrupt projection | `validStoredProjection` detects cursor/state/schema mismatch; fails closed. Projection is rebuildable from the event ledger. |
| Graphify missing or stale | Structure hints degrade (`freshness: missing` or `stale_risk`). Live `repo_*` tools remain current-state authority. |
| Memory authority lookup fails | Decision-class hits excluded from recall/status. Continuity hits still served with explicit non-authoritative label. |
| Stale generation, lease, or task context | `submit_result` rejects a stale immutable generation or mismatched capsule/dependency identity; the transactional appender separately fences the server-resolved current lease epoch. `knowledge_dispatch.submit` separately restores only a live K1 lease held by this MCP process whose persisted K2 attempt/epoch/generation and capsule identity still match. |
| Exact retry | Idempotency keys make retries inert (`ON CONFLICT DO NOTHING`). Changed-input retry on the same key conflicts. Candidate receipts additionally compare every bounded field before reporting a duplicate. |
| MCP tool error | Return tool error; no autonomous fallback execution. |

## CDP: optional stable-MVP adapter

Playwright-based CDP is confined to `architecture/src/lib/browser/` (`engine.ts`, `store.ts`, `evidence.ts`, `url-policy.ts`) and is never the default runtime. Stable MVP accepts only controlled disposable browser provenance, explicit real target IDs, session/target/origin-bound scoped approval with expiry, per-target mutation locking, cancellation, post-redirect origin validation, and digest-only evidence; it never attaches implicitly to the first or an arbitrary user tab and never persists raw page text, DOM, storage, or screenshots. Browser capabilities remain an optional host-native adapter rather than a second lifecycle authority or an automatically entitled public MCP contract. Stable MVP deliberately supports one server-owned disposable target per session: a temp profile and loopback debug port are created server-side, Playwright's page is matched to the exact CDP target ID, mutations require scoped expiring origin-bound approval, evidence is digest-only, and cancellation closes the owned context and removes the profile. The React direct-control panel remains fail-closed; browser task status is separately visible. Rich multi-target recovery and the Tauri control-room experience remain post-stable.

## Website preview and Tauri/Rust host runtime

The existing local React website is a UI and contract preview. It remains useful for
visualizing projected work/evidence/structure data and validating bounded intent
shapes, but it is not the production process host and must not grow a competing
Node PTY runtime. The UI lane may evolve independently under its declared owner.

Tauri/Rust is the target local operator runtime. Each admitted execution has
one owned CLI process/PTY within the contract's bounded desktop process cap.
Rust does not implement the Claude model loop, tools, permissions, worktree
policy, credentials, or lifecycle authority. The renderer supplies bounded
canonical lookup identity, never executable, argv, cwd, environment, model,
credential or native-session handle.

```text
Transient: Tauri UI ⇄ Rust owned PTY ⇄ installed coding CLI
Authority: Rust ⇄ authenticated TypeScript admission/context bridge ⇄ PostgreSQL
Lifecycle: correlated CLI hooks/results → bounded validation → durable metadata
```

Raw terminal frames never flow into lifecycle events or evidence. The TypeScript
bridge resolves admission and K5 bytes; Rust transports them. `input_written`
is not consumption, and `interrupt_requested` is not a confirmed turn stop.
Explicit process `close` is separate and never a silent escalation. Resume uses
only correlated native mappings. Windows/version-specific behavior and exact
K5 V2 consumption require native proof under the
[H0 contract](../plans/contracts/NOUS_TAURI_HOST_ADAPTER_V1.md). No operation is a
free-form shell or Agent SDK loop. Hooks never launch the host. Website preview
and desktop may share projections/fixtures, but the first H0 implementation is
Tauri/Rust, not a Node host followed by packaging.

## Graphify: code structure only

Graphify (`architecture/src/lib/integrations/graphify.ts`, `@sentropic/graphify@0.17.1` pinned exactly as devDependency) produces replaceable code-structure graphs. Annotation persistence, `graphify_schedule` prepare, `graphify_publication` reconcile, and digest-bound hint reads exist with unit tests; isolated PostgreSQL covers publication/reconciliation. That is implemented/tested code, not a closed release/acceptance gate. Do not use master-plan lane IDs as Graphify slice names. Polyglot-profile acceptance and remaining D8 proof (including capsule consumption of digest-bound hints after the deleted task-capsule builder, plus native/integrated host proof) remain open. Published annotations yield bounded node/path/digest hints only — never the raw graph body — and Nous never builds a task capsule from them. `mayTreatAsPassProof` is always `false`. Missing or stale graphs degrade structure hints without blocking live `repo_*` verification.

View-DTO alignment includes exact node/edge omission counts (`bbe3db6`), backend-aligned freshness vocabulary (`9e61172`), bounded neighborhood focus (`3cf2233`), producer-schema field mapping (`be9a784`), and deterministic communities (`b04f9e5`). The prepare worker calls `cluster(graph)` before `toJson`; the DTO computes community truth over the full parsed graph before the 500-node cap, bounds the list to 64, distinguishes total/present/omitted membership, and digest-covers the metadata. The React view exposes verified complete membership as `Contents` and persists relation-carrying breadcrumbs so a community-member transition survives re-render without inventing an edge or parent/child hierarchy. Missing, incomplete, withdrawn, or cross-community membership fails closed. Graphify remains non-authoritative and the broader D8 capsule/native acceptance gate remains open.

## Main resume today; deterministic context compiler target

The current deterministic worker (`architecture/src/lib/lifecycle/main-resume-worker.ts`) derives bounded resume input from projected authority: active plan/task, blockers, active decisions (max 3), latest checkpoint, freshness warnings, and next safe action. The renderer (`architecture/src/lib/context/resume-renderer.ts`) produces a capped capsule (1500 tokens max) with priority-aware shrink, secret redaction before text and digest, and a once-per-digest claim guard (256 digests/scope, bounded scope count). Publication (`architecture/src/lib/lifecycle/main-resume-publication.ts`) binds project, rendered digest, source-state digest, and renderer version (`8`). Delivery is tracked in `main_resume_deliveries` for exactly-once per `(project, session, digest)`.

This resume path is not the complete target compiler. A separate orientation-only pure compiler core exists at `0288fa97325924804aad4be546990b8ca130e716`: it deterministically validates, sorts, deduplicates, budgets, and digest-covers metadata-only P0–P6 records; drops optional tiers P6→P3; and refuses mandatory overflow. The pure `context_orientation_record_mapping/v2` seam now maps exact `knowledge_overview/v2` items to verbatim P2 `exact_knowledge` records. Only ungoverned `explicit_fact` publications carry `descriptive_knowledge`; governed normative assertions remain qualified/degraded anonymous counts and cannot map. Synthetic governed `answered/current` input may conservatively collapse to `unknown`/`none`, and mapped P2 records alone cannot satisfy the mandatory P0 floor. Guarded PostgreSQL proves the overview producer and authority projection across the then-current 38 migrations with 5/5 assertions. A pure frozen `task` compiler and a pure capped `expansion` compiler exist at `f2769aa27e0d0764e6251d1f5a87e800bbf6a6d7`. Canonical host-control resolution preserves validated host-attested task identity, and server-owned default-ON mandatory composition can produce a revalidated metadata-only v2 start intent after admission; explicit disable retains the v1 identity-only intent. At `bb575ab4d05ff22bf07f6d178c3ee4a921aa0beb`, the accepted K4 mapper is consumed through a narrow task adapter: exact descriptive knowledge becomes current P2 after four independent role-distinct P0 witnesses, while the durable knowledge UUID remains private. The task and overview controls are independently default-ON, and guarded PostgreSQL preserves explicit-disable P0-only behavior with zero knowledge SQL. The Tauri process host is not implemented, and expansion has no delivery integration. The compiled cache is production-wired at `a27275f`, as detailed below. A bounded project-derived evaluator at `ffe80f9` measures one mechanically classified repository with a lane-declared P0 floor and hard `activationEligible: false`; it does not close representative sampling or activation. K4/K5 parent closure remains open.

Compiled results are rebuildable projections. The cache library integrated at `1c7223ce6323a0b4f677a5ea75f3f90675c65323` implements bounded L1/L2 exact-key behavior and authority-first failure. A pure deterministic retention planner is accepted at `3a527e7e2c9d13b94c297b9eb6c2dd71ae9deadc`; the bounded parameterized project-scoped PostgreSQL executor is accepted at `6255622b040273b8ce680608e8011e32e665e9e4`, including foreign-project preservation and idempotent retry. Pure cache-input derivation and a pure bounded candidate reader are accepted at `8f9d5c8bbd524f5a7a6f28a1ad2915154becffed`. The read path is now production-wired: `server.ts` builds one `createPostgresCompiledContextCache` and `composeMandatoryTaskProjection` consumes it authority-first — exact task authority is resolved on every call including warm hits, the exact-identity v2 key (capsuleId, dependencyDigest, and full candidate classification) is derived from candidates before compile, and `validateTaskContextOutput` gates the L2 serve/write boundary. The `compiled_context_janitor` lane owns bounded lifetime under the frozen `COMPILED_CONTEXT_JANITOR_POLICY` (resource ceilings only, never authority lifetime), with active rows witnessed by dispatched executions of the active submission plus exactly four distinct current mandatory-floor heads. Cache is never authority; no Redis, filesystem payload cache, or provider/model tokenizer is introduced.

There is **no task-capsule builder** in the tree. The former module was deleted after a caller audit found no production admission path, and no replacement may be added: a future task-context contract requires a real host-produced identity that Nous can verify, never one Nous invents and then validates against itself.

## K4 knowledge consumption: production consumers connected, activation gated

K4 production consumption is integrated through `8f0aafa`.

- **Truth resolution** (`lib/knowledge/truth-resolution.ts`) returns the closed outcome set — `answered`, `qualified`, `drift`, `conflict`, `unknown`, `unavailable` — with provenance, on top of `resolveCurrentKnowledge`.
- **Bounded overview** (`lib/knowledge/knowledge-overview.ts`) is a pure projection with item and byte caps that reports its own truncation reason (`item_cap` or `byte_cap`).
- **Production overview caller** (`lib/knowledge/orientation-overview.ts`) is default-ON behind `NOUS_ORIENTATION_KNOWLEDGE_OVERVIEW_ENABLED`, explicitly disableable, and read-only. When explicitly enabled, the scheduled orientation lane resolves the registered slug to `projects.id`, lists at most 64 candidate identities plus one disclosure sentinel, slices out the sentinel before K3 resolution, and builds the bounded overview. The lifecycle project identity remains independent TEXT; the durable UUID travels only as a private scheduler-to-worker binding. Guarded disposable-PostgreSQL proof at `e374d36843da05ef68d46e2b9f42d70d03786618` covers zero SQL while disabled, project isolation, the 64-plus-sentinel bound with no 65th resolution, and deterministic read-only resolution; genuine default-ON production consumption remains unproven.
- **SessionStart aggregate projection** validates the private UUID against the overview body, drops the UUID, and publishes lifecycle-TEXT-bound counts, one attention word, producer/listing truncation disclosure, and a digest — never a record identity, statement, label, local key, or path. The hook reads only already-published files, opens no database, resolves nothing, scans no source, and calls no model.
- **Mission-advisory production consumers** (`lib/knowledge/orientation-advisory.ts` plus `mcp/facades/mission-knowledge.ts`) are independently default-ON behind `NOUS_MISSION_KNOWLEDGE_ADVISORY_ENABLED`, with explicit disable retained. The two live mission classifiers share one fail-soft caller that reads only the validated published orientation manifest. It projects one attention word onto the closed advisory vocabulary and can only raise the restriction floor; it cannot lower a verdict, clear activation, choose a model, or enforce a host permission.
- **Task-context consumption** (`lib/context/task-record-mapping.ts` plus `mandatory-task-projection.ts`) reuses the accepted K4 authority/identity mapper and adds only the task compiler's current-state marker. Exact descriptive items enter as mandatory P2 only after the independent four-witness P0 floor. Resolution is lazy after the task flag, fails soft only for optional overview unavailability, and refuses malformed, changing, or cross-project resolved bodies. The task and overview controls remain independently default-ON with explicit disable retained.

**Current activation evidence and next action:** a scoped disposable-PostgreSQL pilot used synthetic semantic fixtures through real production persistence/callers and explicitly enabled the overview, mission-advisory, and mandatory-task flags across all 42 migrations. The overview suite passed 6/6 and mandatory-context authority suite 13/13 with zero skips; descriptive exact knowledge entered P2 while P0 remained, governed normative knowledge degraded, foreign-project knowledge was excluded, and resolution remained deterministic/read-only. The exact-HEAD Hermes pointer-metadata pilot is accepted at `7a99e0fd05a2ad30243153d2e92ac867cfe86c02`: 0/20 historical eligible pointers overlapped Git HEAD, all 20 degraded because their namespace is runtime/untracked, guarded PostgreSQL passed 13/13 after all migrations, mandatory production composition produced P0=4 and P2=0, the active K4 resolver was invoked but projected no overview, and `activationEligible` remained false. The compiled result was 1,060 bytes/characters with a 1,060 token ceiling and digest `b87ddf37d01b242b6d1435e90eb801a30871427359f2d58bf01b539eeb3130b7`; cost was not measured. These pilots prove mechanics and honest absence, not learned Hermes semantics. The four controls default ON in code at `c067f8ba50edc93090526339c70602083d870e7b` under PM direction for the live trial, with explicit false/malformed values retaining the fail-closed path; that code default is not parent activation acceptance, which stays open. The historical 42-migration receipt and `activationEligible=false` evaluator result remain historical only. The current tree carries 49 migrations. Next is genuine production flow over the authorized read-only `my-monorepo`, `routersmartpos`, and `fraud-report-system` corpus, measured quality/provenance/recall/capsule-size/fallback/latency/cost, observed-defect fixes, and live host delivery.

## Incremental verification and future service boundary

Accepted proof is keyed to an exact immutable Git SHA and carries a bounded coverage closure. Later changes reuse it only after demonstrating non-interference; unknown impact escalates to the broader gate. Pure logic uses focused tests/importers, shared contracts add transitive consumers/typecheck/build, schema touches guarded PostgreSQL, authority/security touches audit and adversarial review, and toolchain changes invalidate reuse. Parallel capsules run boundary checks; one convergence pass closes each wave.

The current runtime is one local product and has no cloud authority. Any post-stability open-core/hosted split must first prove one-way dependency separability. Local lifecycle authority, harness execution, deterministic context, evidence identity, and private project data remain fully useful without an account. A hosted tier may operate only on bounded derived pointers, hashes, receipts, and projections by default; it never becomes lifecycle authority, permission enforcement, provider/model gateway, or a sink for raw source, prompts, transcripts, outputs, credentials, or secrets. The repository is licensed under `AGPL-3.0-only` (see `LICENSE` and `NOTICE`). Any future open-core package/workspace split, relicensing, contribution agreement, and trademark policy remain explicit future publication gates.

## Evidence, knowledge, and decision target laws

These mechanisms are ratified architecture but remain implementation/acceptance work unless identified above as current code:

- Evidence separates `metadata_only`, `durable_bounded`, `ephemeral_input`, and `prohibited` storage behavior. Immutable raw-byte SHA-256 bodies stay in contained runtime storage; PostgreSQL holds bounded identity, pointer, digest/size, claim binding, receipts, dependency edges, lineage, and retention state. Exact retry, same-result rerun, complementary proof, and successor version remain distinct. Reference-safe deletion uses grace plus two scans and retains bounded tombstones.
- Claim binding uses deterministic class-specific anchors: frozen CommonMark heading ancestry/section digest, RFC 6901 JSON Pointer with RFC 8785 only for validated canonical subtrees, and native LSP/syntax identities for supported source. Fuzzy/LLM similarity cannot establish identity, equivalence, freshness, or PASS.
- Producer, proposer, deterministic inspector, semantic reviewer, promotion transaction, and acceptance evaluator are separate authorities. Tier A mechanical proof/choice may proceed within frozen bounds; Tier B project meaning needs user or trusted scoped delegate; Tier C high-impact action needs explicit authorized approval.
- Project knowledge separates concepts from assertions. Initial universal shapes are glossary term, entity, relation, workflow, workflow rule, capability, constraint, requirement, acceptance obligation, architecture driver, risk, open question, and assumption. LLMs propose typed decomposition/aliases/relations; Nous validates; applicable local authority ratifies. Freshness separately tracks source, authority, implementation alignment, and terminology. Current implementation drift never rewrites normative intent.
- Decisions are immutable project-scoped lineages with explicit alternatives, authority tier, premises, conflict, supersession, and revocation. Evidence supports but cannot ratify a normative selection; timestamps do not resolve incompatible active decisions.
- Typed project-scoped dependency edges drive bounded blast-radius invalidation. Historical achievement remains immutable while current assurance may degrade.

## Lazy workspace and runtime publication

`nous-workspace/` is a readable navigation/control bundle, not a second store. Current `project_ensure` creates only `README.md` and `INDEX.md` when needed; existing canonical documents remain in place and optional paths are lazy. The orientation worker now publishes a digest-bound non-authoritative view, while full W crash-recovery and cross-lane publication acceptance remain open.

Runtime classes are separated under contained project storage: evidence, Graphify, pending registration, quarantine, staging, and cache. Only the owning deterministic one-shot lane creates its fixed relative destination. Hooks and website requests never create folders directly, and caller paths cannot choose destinations. Target publication prepares bounded staging bytes, admits/reserves through short idempotent PostgreSQL transactions, atomically publishes, then finalizes availability; incomplete publication is recoverable and never verified evidence. Current Graphify publication implements that path for graph bundles. Evidence publication/recovery now implements it for bounded evidence bodies through `lib/evidence/publication-worker.ts`, which joins the filesystem state machine to the `evidence_publication_reservations` authority and is proven against guarded PostgreSQL for publication, both crash windows, exact retry, project isolation, and fail-closed unknown/reparse destinations. It remains incomplete in one respect: no durable source-byte store and no non-test producer exist, so the scheduled lane carries no bodies and cannot republish a body whose bytes never landed — it defers that work rather than finalizing or inventing it.

## No raw durable data

The following are explicitly absent from durable PostgreSQL state, memory records, canonical evidence, and committed artifacts:
- Raw prompts, transcripts, assistant messages
- stdout, stderr, raw command output
- Source code bodies
- Credentials, tokens, API keys, secrets

Evidence is stored as bounded metadata plus contained pointers (`nous://`, `artifact://`, `git://`) with project, trust, freshness, digest/size, claim, lineage, and durability metadata. The `findForbiddenPayloadKey` traversal (`contracts.ts`) rejects lifecycle payloads containing raw-key fields (transcript, tooloutput, stdout, stderr, sourcecode, prompt, diff, log, etc.) at the contract boundary. Content is redacted (`lib/security/redaction.ts`) at every output boundary. Lifecycle event payloads are capped at 10 KiB.

## Local acceptance

- Entry: `scripts/acceptance/run-acceptance.ts` — orchestrator that applies `architecture/db/migrations/` in filename order, then runs integration suites.
- Guard: `scripts/acceptance/guard.ts` — requires `NOUS_ACCEPTANCE_DATABASE_URL` to resolve to exactly `127.0.0.1:55433/nous_acceptance` (`localhost` and `::1` are rejected) and to differ from `NOUS_DATABASE_URL` and `NOUS_WORKER_DATABASE_URL`. A missing migration file is a hard abort.
- Disposable PG: `scripts/acceptance/local-pg.ts` — loopback port 55433, with OS temp default or an explicit disposable `NOUS_PG_DATA_DIR`; this workstation's verified cluster lives at `D:/App/laragon/data/nous-acceptance-pg`.
- Suites (40 registered, reported with provenance, never flattened): 31 PostgreSQL, including the guarded K4 orientation-overview, compiled-context-cache, current-session knowledge-dispatch, decision-ratification, Graphify annotation-authority, and evidence-verified-event suites, plus 9 logic suites including the task-started dispatch producer and the Graphify annotation producer. PostgreSQL counts never include logic suites, and a logic-only `--suites` selection is refused as database evidence with `postgres_suites_required`. The tree carries 49 migrations; older aggregate suite/migration counts in historical receipts remain true at their recorded SHAs but are not current-tree counts.
- Full: canonical `npm test` package script runs the maintained architecture guards/tests plus the `src/lib`, `src/pages`, `src/components`, and `src/integrations` frontend suites named in that script; the real-PG acceptance harness remains separate.
- One-command desktop supervisor & US-09 golden-path proof: `scripts/nous-desktop.ts` (with helpers under `scripts/desktop/{logger,managed-postgres,migrations,process-runner}.ts`; `npm run desktop` / `desktop:dev` / `desktop:smoke`) manages local PostgreSQL 17, applies all 49 migrations via the `nous_schema_migrations` ledger, bootstraps `slug='nous'`, checks `dist/` freshness, starts `architecture/src/server.ts` (HTTP/route wiring under `architecture/src/lib/server/{http-app,route-handlers}.ts`) with debounced post-turn projection, and launches `nous-host` with reverse-order zero-orphan teardown. The modular Rust ACP runtime (`src-tauri/src/acp/`: core modules `mod.rs`, `child_transport.rs`, `session_lifecycle.rs`, `catalog_and_options.rs`, `permission_broker.rs`, `update_stream.rs`, `turn_watchdog.rs`, `turn_settlement.rs`, `session_recovery.rs`, `resume.rs`, `continue_thread.rs`, canonical `permissions.rs`, `2 MiB` bounded stdout reader; per-integration drivers under `src-tauri/src/acp/integrations/{cursor,antigravity,claude,grok}/` for `CursorDriver`, `AgyDriver`, held `ClaudeDriver` / `GrokDriver`; K5 first-prompt `context_bridge.rs`, `thread_index.rs` `cwdDigest`, cold-restart `session_token` binding, cross-harness `acp_continue_thread`, commands under `src-tauri/src/acp/commands/` including hardened `git_inspector.rs`, and Rust OS credential-store seam `keychain.rs` / `settings_store/{mod,types,validation}.rs` with Windows/macOS/unprovisioned-Linux keychains explicitly `UNPROVEN`, paired with frontend `src/integrations/{cursor,antigravity,claude,grok}/`, `src/lib/{acp-desk,acp-desk-types,acp-desk-options,acp-desk-actions}.ts`, and `src/components/workspace/{AgentDesk,AgentConfigOptionsPicker,AgentDeskHeader,AgentThreadToolbar,AgentFallbackReplayBar,AgentPromptComposer}.tsx`) is exercised on throwaway PG 17 (`127.0.0.1:55433/nous_acceptance`) by `scripts/acceptance/golden-path-usability-smoke.ts` + `src-tauri/tests/desktop_acp_e2e.rs` (mock-ACP default, 0 live `agy` / `grok`). Per `OQ-7`, `WP-05` (`grok-build`) was acceptance held until Adit's 2026-12-08 waiver (`mock-proven only`, live `grok` `UNPROVEN`; `adit-grok-deferral.md` (in Git history) was a deferral, not a close-out waiver), and US-09 was recorded as stopping short of final acceptance awaiting owner confirmation. Update 2026-12-08: OQ-7 waived by Adit (mock-only proof accepted; live grok smoke deferred), see [`docs/decisions/adit-oq7-waiver.md`](../decisions/adit-oq7-waiver.md).
- No GitHub Actions or Docker acceptance is required; verification completes locally before push.
