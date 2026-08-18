# Nous — Living Product Requirements Document

**Status:** Living product compass
**Version:** 0.2
**Updated:** 2026-08-18
**Implementation authority:** approved Nous stable-MVP master plan (operator-owned, outside Git)
**Companion acceptance contract:** [`NOUS_DEFINITION_OF_DONE.md`](./NOUS_DEFINITION_OF_DONE.md)

> This PRD defines the destination and product boundaries. It does not authorize runtime changes, migrations, host activation, releases, or autonomous action. The master implementation plan and live code remain authoritative for sequencing and current state.

## 1. Product thesis

Nous is a **durable lifecycle and context control plane for agentic software work**. It attaches to capable coding-agent hosts—first Claude Code, later other CLI/SDK hosts—without replacing their agent loop, models, tools, permissions, cancellation, or worktree runtime.

A host executes the work. Nous makes the work **continuable, inspectable, governable, and portable** across agents, sessions, hosts, and time.

```text
Intent → ratified plan → bounded task capsules → host-native execution
       → durable events → projected state → evidence-backed achievement
       → verified resume → next safe action
```

The product is not “another AI coding CLI.” It is the layer that answers:

- What was authorized?
- What is actually active, blocked, stale, or achieved?
- Which evidence supports that state?
- Which decisions govern it now?
- What context can the next agent safely resume?
- Can the same lifecycle survive a change of host?

## 2. End-state experience — start from the finish

A mature Nous installation lets a person open any supported agent host and continue a project without reconstructing its history manually.

### 2.1 The finished workflow

1. The person states an outcome and retains final authority.
2. Nous validates one versioned plan with requirements, tasks, dependencies, constraints, approvals, and acceptance criteria.
3. The chosen host receives bounded task capsules and executes using its native agents, tools, permissions, cancellation, and isolation.
4. Thin adapters capture bounded lifecycle facts; raw prompts, transcripts, source bodies, and command output do not become durable lifecycle state.
5. Deterministic workers project current state, invalidate stale assumptions, manage retention, and produce verified continuity. The atomic achievement core remains fail-closed until a trusted producer supplies current dependency fingerprints.
6. Graphify supplies replaceable source-structure hints; live repository inspection remains current-state authority.
7. Optional Omni shadow evaluation measures whether noisy output can be distilled without signal loss; it never controls execution or proof.
8. A later session—or a different compatible host—receives a concise verified resume with current authority, known gaps, and the next safe action.
9. A plan becomes achieved only when current evidence closes every required gate. Claims do not become true because an LLM, memory record, graph, or old report says so.

The lifecycle task queue (plan, capsule, execute, evidence, achievement, resume) is the core flow. Browser task orchestration through the optional CDP adapter is a parallel concern owned by the host and scoped to explicit named sessions/targets; it does not add a 13th lifecycle contract or a second task authority.

### 2.2 User-visible promise

> **Leave the session, not the work. Change the agent, not the project memory.**

The user should spend less time re-explaining context, policing stale assumptions, tracing parallel agents, and deciding whether a “done” claim is real.

## 3. Target users and jobs

### Primary: technical owner / PM

- Delegate multi-agent work while retaining approval and risk authority.
- See blockers, progress, decisions, and proof without reading raw agent logs.
- Resume after compaction, interruption, or a new session without trusting stale summaries.

### Secondary: coordinator agent

- Orient from one active lifecycle state.
- Create task-scoped capsules instead of broadcasting global memory.
- Dispatch compatible host-native work and reject stale or duplicate results.
- Know the next safe action and the evidence still missing.

### Secondary: individual coding/review agent

- Receive only the scope, authority, dependencies, and evidence needed for one task.
- Verify live source inside that scope.
- Return bounded structured results and evidence pointers.

### Later: tool and host integrators

- Attach a new CLI/SDK host through a versioned protocol without reimplementing lifecycle policy.
- Advertise capabilities and map host events while keeping host-specific behavior outside Nous core.

## 4. Product principles

1. **Host executes; Nous remembers and verifies.**
2. **One lifecycle authority, many adapters.** PostgreSQL is authoritative durable state; files and foreign SQLite stores are not competing authorities.
3. **Live reality outranks continuity.** Live repo/runtime > Graphify structure > inspected evidence > memory continuity.
4. **Evidence before achievement.** Progress, confidence, judge output, and old PASS labels do not close acceptance.
5. **Deterministic policy, optional intelligence.** LLMs may propose, classify, summarize, or review; they may not ratify authority or bypass gates.
6. **Bounded by default.** Context, payloads, retries, scopes, identities, and retention are explicit and capped.
7. **At-least-once delivery, effectively-once effects.** Stable identities, locks, generations, transactions, and rechecks own correctness.
8. **Portable contracts, native ergonomics.** Do not flatten every host into the least common denominator.
9. **No data exhaust moat.** The product advantage is trusted structure and verified continuity, not hoarding private raw content.
10. **Deletion over duplication.** A host-native capability is not rebuilt as a Nous subsystem without demonstrated need.

## 5. Product architecture and ownership

| Layer | Owns | Must not own |
|---|---|---|
| Host | Agent loop, models, native tools, permissions, cancellation, worktrees/processes | Nous persistence or lifecycle policy |
| Host adapter | Capability declaration, protocol/event translation, bounded result submission | Business rules or authority decisions |
| Skill/plugin | Orientation and procedure for that host | Durable truth or a second plan tree |
| Hook/sensor | Fast bounded host facts | LLM calls, graph builds, orchestration, achievement, retention |
| MCP/SDK/CLI | Explicit query and control boundary | Duplicated implementations of core policy |
| Lifecycle core | Contracts, validation, identity, authority, safety, freshness | Host-specific execution |
| PostgreSQL | Immutable events and authoritative operational projections | Raw prompts, transcripts, stdout/stderr, source bodies, secrets |
| Workers | Projection, invalidation, milestones, retention, janitor, Graphify scheduling/publication, optional Omni eligibility; achievement core awaits a trusted candidate producer | PM authority or unconstrained autonomous work |
| Nous Workspace | Human-readable plans, projected state, and evidence index | Proof payloads, chat dumps, source graph, database authority |
| Evidence layer | Resolvable artifacts under `runtime/evidence/` plus durable pointers | Lifecycle authority or unrestricted raw output |
| Memory | Bounded continuity and provenance-bound checkpoints | Current PASS proof |
| Graphify | Replaceable source structure and freshness | Decisions, memory, or acceptance proof |
| Omni | Isolated measured output distillation in shadow | Security filter, orchestrator, graph, memory, or public MCP surface |
| Future Tauri shell | Local control room and notification UX, consuming projected state from PostgreSQL | A second backend authority |

## 6. Required product capabilities

### R1 — One versioned lifecycle

Nous must represent plan, requirement, acceptance, task, run, session, evidence, decision, blocker, approval, generation, and achievement with stable versioned identities.

### R2 — Durable host observations

Supported host events must append idempotently through dedicated adapter credentials, degrade without blocking the host, and persist bounded metadata only.

### R3 — Host-native execution contract

Nous must validate a collaboration plan and task DAG, issue frozen task-scoped capsules, fence work with generation/lease identity, and accept bounded structured results. The host continues to own execution.

### R4 — Evidence-backed projection

Current state must be rebuildable from the event ledger. `verified` and `achieved` require resolvable current evidence, approvals, no blockers, and matching dependency fingerprints.

### R5 — Durable decisions and invalidation

Active decisions must supersede rather than erase history. Changed plan, authority, repository, file, evidence, Graphify, or capsule fingerprints must invalidate dependent claims and resumes.

### R6 — Verified resume

A main agent receives one deterministic continuity capsule per project/session/digest, including a disclaimer and bounded next action. Dedupe, corruption, or unavailable authority yields no invented context.

### R7 — Bounded working memory and artifacts

Routine reads and unchanged state create no memory. Meaningful transitions may create bounded continuity. Achieved milestones create new provenance-bound checkpoints. Retention preserves authorities and referenced evidence while expiring disposable payloads.

### R8 — Source structure without authority confusion

Graphify may annotate lifecycle records through opaque node references and graph fingerprints. Consumers must treat these as structure hints and revalidate current claims against live source.

### R9 — Thin public control plane

The default MCP surface remains exactly 12 neutral logical contracts:

- default agent: `authorize_action`, `workspace`, `authority`, `answer_guard`, `repo`, `graph`, `evidence`, `memory`, `orchestrate`, `job_status`;
- diagnostic only: `route_request`;
- trusted host only: `submit_result`.

Capabilities that belong to hooks, workers, core, or host-native execution do not reappear as public tool sprawl.

### R10 — Optional measured output distillation

Omni runs only on eligible bounded command classes, in isolated ephemeral attempts, with raw output remaining ephemeral authority. Durable state contains only identities, versions, digests, counts, latency/fallback, signal parity, and verdict.

### R11 — Multi-host portability

After the reference host is stable, a second heterogeneous host must implement frozen capability/protocol fixtures and pass the same lifecycle acceptance without importing Claude-specific core behavior.

### R12 — Operable local product

A future Tauri/React shell may visualize lifecycle state, approvals, browser targets, evidence, Graphify, Omni metrics, and notifications. It consumes the same projected authority and does not create another state model.

### 6.1 Capability status at current checkpoint

Status key: **Available** -- implemented, test evidence present. **Gate-blocked** -- implemented but pending acceptance gate closure. **Post-MVP** -- design ratified, not yet implemented. See DoD for current gate detail.

| Capability | Status | Notes |
|---|---|---|
| R1 — Versioned lifecycle identities | Available | Contracts, events, projections, achievement core |
| R2 — Durable host observations | Gate-blocked | Code + dedicated-DB binding complete; hook activation is final operator gate |
| R3 — Host-native execution | Gate-blocked | Orchestrate + submit_result + frozen capsules are green; native Claude demo pending |
| R4 — Evidence-backed projection | Gate-blocked | Event ledger + projectors live; trusted achievement producer remains unwired |
| R5 — Decision invalidation | Available | Supersession chain, authority-aware recall |
| R6 — Verified resume | Available | Main-resume production path, digest-token verification, once-per-digest dedupe |
| R7 — Bounded memory/retention | Available | Milestone continuity, reference-safe retention, payload janitor |
| R8 — Graphify structure hints | Gate-blocked | G0–G1 accepted; polyglot profile and G2–G4 acceptance gates remain open |
| R9 — 12-contract MCP | Available | Neutral surface live; legacy compat aliases retained |
| R10 — Omni shadow | Gate-blocked | Rev 10 code accepted; activation disabled pending fresh corpus |
| R11 — Multi-host portability | Post-MVP | Design ratified; after stable Claude Code checkpoint |
| R12 — Tauri shell | Post-MVP | React retained; src-tauri scaffold not present |

## 7. Moat hypothesis

Nous becomes defensible through the compound system, not one model or one integration.

### 7.1 Durable cross-host lifecycle graph

A growing history of versioned plans, decisions, evidence, supersession, invalidation, outcomes, and fingerprints creates project-specific operational continuity that a stateless host cannot reproduce from chat history.

### 7.2 Verified context compiler

The valuable output is not “more memory”; it is the **smallest context that remains valid now**, compiled from authority, live source, evidence, structure, and task scope. Invalid context is withheld or rebuilt.

### 7.3 Host-neutral execution semantics

Adapters can change while plan/result/evidence/lease contracts remain stable. Users can adopt better agent hosts without abandoning lifecycle history or governance.

### 7.4 Evidence flywheel

Every completed run can improve task decomposition, stale-state detection, acceptance templates, and context selection through bounded metadata—without retaining raw private content.

### 7.5 Trust through restraint

Clear ownership, fail-closed authority, auditable transitions, bounded storage, and no silent autonomous promotion form a trust moat for serious long-running work.

### 7.6 What is not the moat

- A wrapper around Claude Code.
- A large MCP catalog.
- Prompt or transcript accumulation.
- A proprietary source-code graph.
- An LLM judge declaring PASS.
- Reimplementing terminals, IDEs, browsers, or model gateways.

## 8. Product boundaries and non-goals

### Stable product boundary

- Lifecycle, decisions, evidence, verified resume, context capsules, host adapters, and deterministic workers are core.
- React remains for the future Tauri shell.
- Stable MVP includes an optional controlled CDP adapter with explicit target identity, scoped expiring approvals/actions, cancellation, origin revalidation, and digest-only evidence. It is not the default runtime or a new lifecycle authority; richer multi-target recovery and Tauri operation remain later-horizon work.
- Telegram remains a thin default-off notification/transport adapter.
- Graphify remains replaceable source structure.
- Omni remains optional shadow evaluation until a measured promotion gate.

### Outside core

- Provider/account vault, 9router proxy, model discovery, and OpenAI-compatible gateway move to a separate product after the stable checkpoint.
- Nous does not become an OS, generic terminal emulator, model provider, account manager, or universal autonomous agent.
- Rust migration is justified only by measured bottlenecks and contract parity—not by architectural fashion.

## 9. Milestone outcomes

| Horizon | User-visible outcome | Product proof |
|---|---|---|
| Stable reference | Claude Code work survives sessions with evidence-backed achievement and verified resume | One closed native host demonstration on isolated PostgreSQL |
| Portable core | Lifecycle contracts no longer assume Claude-specific execution | Frozen fixtures plus second heterogeneous fake/real host parity |
| Multi-host product | Another CLI/SDK host can execute the same bounded plan/result flow | Cross-host lease, cancellation, stale-result, restart, and resume tests |
| Local control room | User can inspect and steer the same authority through Tauri | UI reads projected state; no duplicated backend truth |
| Orchestrated browser | Named CDP sessions/targets participate in lifecycle and approvals | Scoped action/evidence/redaction/restart proof |
| Measured runtime evolution | Bottleneck-specific Rust components replace Node incrementally | Benchmarked benefit, fixture parity, shadow mode, reversible cutover |

The detailed implementation sequence remains in the master plan; this table defines product outcomes, not a second task roadmap.

## 10. Success measures

Initial targets are hypotheses and must be baselined before release:

- **Resume correctness:** 100% of injected resumes pass digest and dependency validation; invalid/deduped state injects zero context.
- **Achievement integrity:** 0 achievements without all required current gates and resolvable evidence.
- **Raw-data boundary:** 0 forbidden raw prompt/transcript/stdout/stderr/source/secret values in durable lifecycle stores and committed evidence.
- **Replay correctness:** repeated events/results produce one effective state transition.
- **Recovery:** a fresh projection rebuild equals incremental state for the same ledger.
- **Host safety:** observer failure never blocks or changes host execution authority.
- **Context efficiency:** measure tokens delivered per successfully resumed task and re-explanation avoided; optimize only without required-signal loss.
- **Portability:** core lifecycle acceptance passes unchanged for each supported host adapter.
- **Operator clarity:** every terminal job state has a bounded reason, evidence pointer, and next action.

## 11. Risks and countermeasures

| Risk | Countermeasure |
|---|---|
| Product becomes a second agent runtime | Preserve host ownership and reject duplicate native capabilities |
| Memory becomes stale truth | Require live revalidation; continuity never proves current state |
| Agent swarm races or duplicate results | Coordinator lease, generation fencing, stable idempotency, row locks |
| Private raw data becomes the business model | Persist metadata/digests/pointers only; test forbidden sinks |
| Tool surface expands with each integration | Hold the 12-contract boundary; add adapter modes, not top-level tools |
| Graph or LLM output becomes authority | Encode `mayTreatAsPassProof=false`; deterministic acceptance only |
| Multi-host abstraction harms native UX | Standardize lifecycle semantics, not every host interaction |
| Documentation drifts into competing plans | PRD states “why/what”; DoD states proof; master plan alone states execution order |

## 12. Living-document protocol

Update this PRD when product intent, user promise, core boundary, success measure, or moat hypothesis changes.

Each update must:

1. change `Version` and `Updated`;
2. add one short entry to the change log;
3. label uncertain metrics or future capabilities as hypotheses;
4. link accepted contract/evidence when a hypothesis becomes proven;
5. update the companion DoD if the meaning of “done” changes;
6. never rewrite historical implementation evidence or silently declare current code complete.

Do **not** use this PRD to schedule implementation, activate runtime, approve risk, or override live code. Those changes belong in the one authoritative master plan and explicit user gates.

## 13. Change log

| Version | Date | Change |
|---|---|---|
| 0.1 | 2026-08-17 | Initial backward-from-end-state product definition: host-agnostic lifecycle control plane, product moat, boundaries, horizons, and measurable outcomes. |
| 0.2 | 2026-08-18 | Added lifecycle-vs-browser task queue distinction; MVP capability status table with Available/Gate-blocked/Post-MVP; Tauri shell ownership clarified. |
