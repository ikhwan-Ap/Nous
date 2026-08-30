# Nous — Living Product Requirements Document

**Status:** Living product compass
**Version:** 2.0
**Updated:** 2026-08-31
**Implementation authority:** tracked [`../plans/NOUS_MASTER_PLAN.md`](../plans/NOUS_MASTER_PLAN.md), which is the only plan file in the tree — no operator-path mirror remains
**Companion acceptance contract:** [`NOUS_DEFINITION_OF_DONE.md`](./NOUS_DEFINITION_OF_DONE.md)
**Canonical architecture specifications:**
- Multi-project continuity: [`../architecture/NOUS_MULTI_PROJECT_CONTINUITY.md`](../architecture/NOUS_MULTI_PROJECT_CONTINUITY.md)
- Evidence and acceptance: [`../architecture/NOUS_EVIDENCE_SPEC.md`](../architecture/NOUS_EVIDENCE_SPEC.md)
- Knowledge and decisions: [`../architecture/NOUS_KNOWLEDGE_AND_DECISIONS_SPEC.md`](../architecture/NOUS_KNOWLEDGE_AND_DECISIONS_SPEC.md)
- Context and cache: [`../architecture/NOUS_CONTEXT_AND_CACHE_SPEC.md`](../architecture/NOUS_CONTEXT_AND_CACHE_SPEC.md)

> This PRD defines the destination and product boundaries. It does not authorize runtime changes, migrations, host activation, releases, or autonomous action. The master implementation plan and live code remain authoritative for sequencing and current state.

## 1. Product thesis

Nous is a **durable orchestration, lifecycle, and context control plane for agentic software work**. It owns canonical work identity and continuity while using capable coding harnesses—Claude Code first, later other CLI/SDK adapters—for native model/tool execution. It does not replace their model loop, tools, permissions, cancellation semantics, or private runtime state.

A host executes the work. Nous makes the work **continuable, inspectable, governable, and portable** across agents, sessions, hosts, and time.

```text
Fresh start: intent → orientation/discovery → ratified plan ┐
                                                            ├→ bounded task capsules
Resume: project/checkpoint → current-state revalidation ─────┘
  → host-native execution → durable events → projected state
  → evidence-backed achievement or visible blocker
  → checkpoint + next safe action → optional continuation
```

Fresh start and checkpoint continuation are equal product entry modes. Resume accelerates continuation but never blocks a person from starting with orientation/discovery when no usable checkpoint exists or when they deliberately want to reformulate the outcome.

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
7. A local orchestration workspace pulls projected PostgreSQL state so progress, pending work, blockers, discussion-required items, checkpoints, worker health, notifications, and next safe actions remain visible.
8. A person may start fresh or ask the local website/host to continue a selected checkpoint through any compatible harness adapter. Continuation always revalidates current authority, repository, evidence, and state digest before work continues.
9. A later session or different compatible harness receives concise bounded continuation state: current authority, known gaps, checkpoint, and next safe action—not a copied full transcript or private runtime state.
10. A plan becomes achieved only when current evidence closes every required gate. Claims do not become true because an LLM, memory record, graph, progress indicator, checkpoint, or old report says so.

The lifecycle task queue (plan, capsule, execute, evidence, achievement, resume) is the core flow. Browser task orchestration through the optional CDP adapter is a parallel host-owned concern scoped to explicit named sessions/targets; it does not add another lifecycle authority or justify a public contract without a distinct audited caller.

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

1. **Nous orchestrates and preserves continuity; the selected harness executes.**
2. **One lifecycle authority, many adapters.** PostgreSQL is authoritative durable state; files and foreign SQLite stores are not competing authorities.
3. **Live reality outranks continuity.** Live repo/runtime > Graphify structure > inspected evidence > memory continuity.
4. **Evidence before achievement.** Progress, confidence, judge output, and old PASS labels do not close acceptance.
5. **Deterministic policy, optional intelligence.** LLMs may propose, classify, summarize, or review; they may not ratify authority or bypass gates.
6. **Bounded by default.** Context, payloads, retries, scopes, identities, and retention are explicit and capped.
7. **At-least-once delivery, effectively-once effects.** Stable identities, locks, generations, transactions, and rechecks own correctness.
8. **Portable contracts, native ergonomics.** Do not flatten every host into the least common denominator.
9. **No data exhaust moat.** The product advantage is trusted structure and verified continuity, not hoarding private raw content.
10. **Deletion over duplication.** A host-native capability is not rebuilt as a Nous subsystem without demonstrated need.
11. **Multi-project without cross-project authority.** Folder discovery may auto-bind one registered project, but every lifecycle record and cache remains project-scoped; other-project knowledge is discussion input only.
12. **No sacred surface count.** Existing MCP functions and worker lanes survive only when a current caller, correct owner, isolation boundary, and acceptance prove their necessity.
13. **Finish the complete pre-Tauri plan before packaging.** Close K4 consumption, the deterministic orientation/task/expansion compiler, compiled-context cache parity, remaining pre-Tauri authority/workspace gates, website acceptance, and trusted H0 transport; then pass one full convergence gate. Only then package the same frozen UI and adapter contract in Tauri. Tauri cannot bypass unfinished core work, but it proceeds immediately once those predecessors are green rather than being deferred indefinitely.
14. **Local authority before cloud convenience.** The local product remains fully useful without an account. A future hosted tier may synchronize or manage bounded derived pointers/projections, but it never becomes lifecycle authority, host-permission enforcement, a provider/model gateway, or the default sink for private raw project data.
15. **Proof carries forward only by non-interference.** An accepted exact-SHA checkpoint remains valid when a later delta demonstrably does not intersect that proof's bounded coverage; uncertainty escalates to a broader gate rather than restarting history by habit or reusing evidence optimistically.

## 5. Product architecture and ownership

| Layer | Owns | Must not own |
|---|---|---|
| Host | Agent loop, models, native tools, permissions, cancellation, worktrees/processes | Nous persistence or lifecycle policy |
| Host adapter | Capability declaration, protocol/event translation, bounded result submission | Business rules or authority decisions |
| Skill/plugin | Orientation and procedure for that host | Durable truth or a second plan tree |
| Hook/sensor | Fast bounded host facts | LLM calls, graph builds, orchestration, achievement, retention |
| MCP/SDK/CLI | Explicit query and control boundary | Duplicated implementations of core policy |
| Action classification (`authorize_action`) | Advisory risk/mission verdicts labelled non-authoritative, with the host permission system named as enforcement and PM as approval | Blocking a host tool call, substituting for PM approval, or letting a caller mutate the policy that gates its own mutating modes |
| Lifecycle core | Contracts, validation, identity, authority, safety, freshness | Host-specific execution |
| PostgreSQL | Immutable events and authoritative operational projections | Raw prompts, transcripts, stdout/stderr, source bodies, secrets |
| Workers | Deterministic one-shot lifecycle automation (projection, invalidation, evidence publication/recovery, milestones, retention, janitor, Graphify scheduling/publication, knowledge eligibility, knowledge freshness reconciliation, and future context compilation) plus a separately bounded asynchronous semantic distiller; achievement core awaits a trusted candidate producer | Scheduling themselves, PM/semantic authority, ratifying or publishing knowledge, hook-latency analysis, or unconstrained autonomous work |
| Nous Workspace | Minimal lazy human-readable control bundle, canonical-document pointers, final referenced reports, and digest-bound generated views | Proof payloads, chat dumps, source graph, duplicated canonical documents, or database authority |
| Evidence layer | Immutable content-addressed artifacts under `runtime/evidence/` plus bounded PostgreSQL identity, claim, receipt, lineage, and retention metadata | Lifecycle authority, unrestricted raw output, or self-verification |
| Memory | Bounded continuity and provenance-bound checkpoints | Current PASS proof or unreviewed project semantics |
| Project knowledge | Validated domain vocabulary, entities, workflows, constraints, architecture drivers, risks, and open decisions projected from evidence | Raw source storage, current-repo authority, policy, or approval |
| Knowledge distiller | Bounded LLM-assisted extraction of typed candidates with provenance, confidence, and explicit inference labels | Publishing authority, silent fact promotion, or raw prompt/source persistence |
| Graphify | Replaceable source structure and freshness | Decisions, business semantics, memory, or acceptance proof |
| Retired experiment | Historical evidence only; its runtime and dedicated contract are deleted and guarded. The deprecated inbound `omni-rewind://` token remains solely to parse old ephemeral pointers and fail closed | Target token saver, production dependency, or lifecycle authority |
| Local website | First projected-state orchestration workspace and bounded Continue intent | Direct authority mutation, arbitrary process launch, or a second backend |
| Future Tauri shell | Optional packaging of the accepted website experience | First orchestration-workspace dependency or a second backend authority |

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

### R9 — Minimal justified public control plane

The current runtime has 12 neutral logical contracts, but the product requires the smallest coherent surface—not a fixed count. Every **public tool and mode** must have a live caller/outcome, correct owner, unique responsibility, no domain hardcode, trusted project isolation, and tested failure semantics. Otherwise it is merged, moved, deleted, or deferred. Capabilities that belong to hooks, workers, core, host-native execution, or the website do not reappear as public tool sprawl.

This necessity test scopes the public control plane. It does not govern internal reviewer-gated persistence: knowledge publication, lineage retirement, and alias acceptance each require a reviewer identity that an automatic caller cannot lawfully mint, so their lack of a scheduled caller is the intended authority boundary rather than dead surface.

### R10 — Native deterministic context economy

Nous eventually compiles three bounded context purposes—`orientation`, frozen `task`, and capped `expansion`—from trusted exact project/task/checkpoint identities and typed dependencies. Authority layers remain labelled; mandatory project/task/acceptance/blocker/scope/conflict context never silently truncates, and overflow fails closed. Live repo/runtime verification remains required for current-code claims.

Compilation is deterministic and model-neutral: stable ordering, SHA-256 source/output identity, conservative byte/token accounting, no compile-time LLM/provider/model selection, and no retired-experiment dependency. A disposable L1 in-process cache plus bounded L2 PostgreSQL compiled cache is implemented as a library and migration at `1c7223c`; dependency, generation, compiler/renderer/schema, purpose, or limit changes produce a natural miss, and cached/uncached bytes match. Cache is never authority and cannot serve executable context when PostgreSQL authority is unavailable. Production resolver/caller/delivery and eviction lifecycle remain open.

### R11 — Multi-host portability

After the reference host is stable, a second heterogeneous host must implement frozen capability/protocol fixtures and pass the same lifecycle acceptance without importing Claude-specific core behavior.

### R12 — Operable local product

The local website first presents project-scoped progress, pending/running/blocked/failed/discussion-required state, checkpoints, next safe action, worker/recovery health, and notifications from PostgreSQL projections. Lifecycle tasks come only from the trusted lifecycle projection. Any retained browser-adapter queue is labelled and filtered as a separate optional queue and cannot appear eligible as lifecycle work. [`docs/design/mockups/nous-product-workspace.html`](../design/mockups/nous-product-workspace.html) is the approved product UI target; the current React implementation is partial and does not yet satisfy that mockup or D0 acceptance. After H0, it may submit bounded Continue intents through the selected registered harness adapter; that harness revalidates current state. Tauri later packages the same accepted UI and adapter semantics without creating another state model.

### R13 — Evidence-to-knowledge lifecycle

Nous must eventually transform bounded inspected project evidence—such as PRDs, architecture records, schemas, APIs, approved decisions, and live source structure—into a typed, evolving project knowledge model. One source may project multiple linked views: claims, glossary, entities, workflows, capabilities, data ownership, constraints, architecture drivers, risks, open decisions, and required acceptance evidence.

The extraction path is event-driven, proposal-first, and authority-safe:

```text
eligible durable evidence event + inspected pointer/digest
  → asynchronous bounded distillation job
  → typed candidates (explicit fact / inference / unknown)
  → deterministic schema, provenance, redaction, and size validation
  → lifecycle review or ratification where authority is required
  → versioned project-knowledge projection
  → task-scoped retrieval and semantic interpretation
```

Hooks only observe bounded host facts and deliver already-prepared context. They never inspect evidence bodies or run semantic extraction. A distillation worker may read an eligible source transiently through the evidence boundary, but durable state retains only bounded typed knowledge, provenance pointers/digests, dependency identities, validation outcomes, and lifecycle state—not raw prompts, transcripts, source bodies, command output, or secrets. SessionStart reads a precomputed bounded orientation projection; it does not re-analyze the project.

Knowledge records must be small, independently addressable, evidence-linked, dependency-aware, supersedable, and invalidated when their source digest or governing decision changes. Each record distinguishes `explicit_fact`, `inference`, or `unknown`; carries a typed domain kind, project identity, source references/digests, governing authority references, schema version, and freshness state; and keeps confidence as metadata rather than authority. Records must never collapse into one opaque project-summary blob. LLM output may propose domain meaning and architecture implications, and may raise one bounded `discussion_required`, `review_required`, or `approval_requested` need with a closed machine-readable reason. That marker remains a request on a candidate: it cannot grant approval, ratify or publish meaning, declare current code state, or convert an inference into fact.

Graphify contributes live source-structure references to this model; it does not infer or ratify business semantics. Memory preserves continuity about validated knowledge and unresolved work; it does not become a second knowledge authority. Project-domain knowledge may inform semantic mission interpretation, but universal safety floors, lifecycle authority, facade policy, and host permissions remain deterministic final enforcement boundaries. The current global classifier remains a bounded fallback until project-aware interpretation passes its own regression and degradation gates.

Evidence uses four closed storage behaviors: `metadata_only`, `durable_bounded`, `ephemeral_input`, and `prohibited`. Durable bodies are immutable raw-byte SHA-256 artifacts; PostgreSQL stores bounded identity/claim/receipt/dependency/lineage metadata. Standards-first claim anchors use frozen CommonMark headings, RFC 6901 JSON pointers with RFC 8785 only for validated canonical subtrees, or native source symbol identities; fuzzy/LLM similarity cannot establish equivalence, freshness, or PASS. Producer, proposer, inspector, reviewer, promoter, and acceptance evaluator remain separate, with Tier A mechanical, Tier B project-semantic, and Tier C explicit high-impact authority.

Typed knowledge uses stable project/context identities, scoped aliases, append-only merge/split lineage, concepts separate from assertions, and usefulness-gated taxonomy. Universal record shapes cover glossary terms, entities, relations, workflows/rules, capabilities, constraints, requirements/acceptance obligations, architecture drivers, risks, open questions, and assumptions. Freshness separately tracks source, authority, implementation alignment, and terminology. Current implementation drift is visible additive truth; it never rewrites normative intent.

### R14 — Lazy workspace and runtime storage boundary

`nous-workspace/` is a human-readable navigation/control bundle, not a second store. Bootstrap creates only `README.md` and `INDEX.md` when needed; existing canonical documents remain in their project-owned locations and generated views declare source digest/freshness as non-authoritative projections. Knowledge does not become one file per record.

Evidence, Graphify, pending registration, quarantine, staging, and cache runtime paths are created lazily by their owning deterministic lane at fixed contained destinations. Hooks and website intents do not create folders directly, worktrees never copy runtime data, and publication remains crash-recoverable through prepare, short idempotent admission, atomic byte publication, and finalization.

### R15 — Operator-supplied inference credentials (BYOK)

Nous does not sell inference, resell capacity, or become a provider. BYOK exists because two lanes in this product require a semantic worker and today have none: K2 bounded distillation, whose dispatch transport has no production caller and fails closed as `unavailable`, and the bounded small-worker decisions that deterministic logic provably cannot settle. Without an operator-supplied credential those lanes can only run through a coding host that already holds its own subscription, which is why neither has produced a candidate outside a test.

Under BYOK the operator declares exactly one execution binding: one endpoint, one model identifier, and one credential *reference*. The secret value lives in the operator's own OS credential store or process environment. It is never written to PostgreSQL, Git, memory, logs, evidence, or any projection, and it is never echoed back through an API.

One invariant separates BYOK from the provider/model gateway this repository deleted under P0 and still guards: **Nous never chooses.** It does not discover providers, enumerate or rank models, resolve aliases or lineups, route, load-balance, substitute, or fail over. A declared binding is used exactly as declared or the call is refused. There is no routing table, no compatibility wrapper, and no OpenAI-compatible surface — those stay outside core and deleted. BYOK supplies a credential and binds one execution target; it is not a gateway.

Absence stays a first-class outcome. With no binding declared, every dependent lane fails closed exactly as it does today, no lifecycle state becomes unreachable, and the local product remains complete without an account, a key, or a network.

What crosses the network is bounded by the existing evidence boundary and nothing wider: the frozen K2 capsule and the declared model identity. Raw prompts, transcripts, source bodies, command output, credentials, and secrets do not cross by default. Paid operation records bounded per-call receipts — binding identity, capsule digest, declared model identifier, provider-reported usage counts when the provider returns them, and outcome — never payload.

**Open decision, not settled by this document:** whether the outbound call is made by a Nous worker process or delegated to a host adapter that already owns process and credential custody. The first is simpler and makes Nous the caller of record; the second preserves the existing "host owns execution" boundary and reuses the adapter contract. This choice determines which DoD gates apply and must be ratified before implementation begins, not during it.

### 6.1 Capability status at current checkpoint

Status key: **Available** -- implemented, test evidence present. **Gate-blocked** -- implemented but pending acceptance gate closure. **Post-MVP** -- product direction accepted, implementation contract or code not yet complete. See DoD for current gate detail.

| Capability | Status | Notes |
|---|---|---|
| R1 — Versioned lifecycle identities | Available | Contracts, events, projections, achievement core |
| R2 — Durable host observations | Gate-blocked | Code + dedicated-DB binding complete; hook activation is final operator gate |
| R3 — Host-native execution | Gate-blocked | Orchestrate + submit_result and one genuine Claude Code receipt path are proven. Scoped dispatch/result v2 persists and exact-equality fences bounded host-supplied capsule/dependency identity while resolving lease liveness server-side. The deterministic task compiler and default-off P0+P2 production composer now exist, but the dependency token remains an opaque host attestation rather than an independently recomputed fingerprint, web/dev binds no outbound host adapter, and full release acceptance remains pending |
| R4 — Evidence-backed projection | Gate-blocked | Event ledger + projectors live; trusted achievement producer remains unwired |
| R5 — Decision invalidation | Available | Supersession chain, authority-aware recall |
| R6 — Verified resume | Available | Main-resume production path, digest-token verification, once-per-digest dedupe |
| R7 — Bounded memory/retention | Available | Milestone continuity, reference-safe retention, payload janitor |
| R8 — Graphify structure hints | Gate-blocked | Prepare/publication/reconcile/hint code + unit tests exist; isolated PostgreSQL covers publication/reconciliation. Implemented tests are not a release gate. Polyglot-profile acceptance and remaining D8 proof stay open |
| R9 — Minimal MCP surface | Gate-blocked | Current 12-contract surface is live but must pass keep/merge/move/delete necessity audit; legacy branded tools remain non-selectable |
| R10 — Native context economy | Gate-blocked | The orientation-only pure compiler core, pure `knowledge_overview/v2` mapper, pure frozen `task` compiler, and pure capped `expansion` compiler are integrated. Canonical host resolution plus server-owned default-off mandatory task composition now reach a revalidated metadata-only v2 start intent after admission; disabled behavior retains v1 and enabled refusal fails closed. Guarded PostgreSQL proves the real authority path. Web/dev still binds no outbound host adapter, so live delivery remains open. A bounded single-repository evaluator at `ffe80f9` remains mechanically classified, uses a lane-declared P0 floor, and cannot activate. Exact-key L1/L2 cache proof exists at `1c7223ce6323a0b4f677a5ea75f3f90675c65323`, pure retention planning at `3a527e7e2c9d13b94c297b9eb6c2dd71ae9deadc`, and bounded project-scoped deletion at `6255622b040273b8ce680608e8011e32e665e9e4`; authoritative key inputs, candidate reading, production cache resolution, measured janitor policy/registration, expansion delivery, representative multi-project thresholds, and parent acceptance remain open. The retired experiment is historical only |
| R11 — Multi-host portability | Post-MVP | Deferred until native lifecycle, the website orchestration workspace, and CLI detection are accepted |
| R12 — Local orchestration workspace | Gate-blocked | The web/dev base and adaptive workspace modes are integrated at `381da04`, extended through `4260cfd` by the activity workspace, bounded Graphify neighborhood focus, ported operator workspace views, and the operator rail with build-freshness and shell runtime proof. Projected work/evidence/structure surfaces are wired and routing collapsed to primary `/`, `/evidence`, `/structure` with secondary deep links retained. H0 selected-adapter Continue controls, bounded activity, and final website acceptance remain open. Tauri stays later packaging of the same contract. |
| R13/K0 — Knowledge foundation | Available | Frozen v1 discovery contracts, truthful evidence inspection, bounded receipt construction, and project-bound atomic pointer/event promotion passed focused and isolated-PostgreSQL proof; this is not a knowledge store or distiller |
| R13/K1 — Eligibility and durable jobs | Gate-blocked | Deterministic eligibility, durable jobs/leases/cursors, evidence recheck, and quarantine are integrated with a live `knowledge` lane, and the eligible-event seam is wired inside `promoteVerifiedArtifact`; that promotion function has no non-test caller, so the upstream production producer and parent acceptance remain open |
| R13/K2 — Bounded semantic capsule | Gate-blocked | Frozen capsule core, result validation, and durable capsule identity are proven; `c2342f6df484e78d97b46543a9f9cd45c17bd1e0` adds versioned candidate-only discussion/review/approval requests without authority. The dispatch transport has no production caller and fails closed as `unavailable`, so no candidate or request is produced through a live host today |
| R13/K3 — Canonical knowledge lifecycle | Gate-blocked | Canonical identity, reviewed publication, exact current-version resolution, append-only lineage, scoped aliases, and durable four-facet freshness are accepted at `4260cfd`. Pure checkpoint `c2342f6df484e78d97b46543a9f9cd45c17bd1e0` preserves bounded producer attention through deterministic classification while keeping `authorityGranted: false`; persistence and live-host production remain open. Publication, lineage retirement, and alias acceptance remain host/PM-reviewed. Rebuild equivalence is proven at `1d11c7651e34cc5b1a73fdbbb8b80a55d2184382` under ratified derived-baseline semantics (first-publication anchor; a rebuild never clears staleness; declared wall-clock ordering ceiling pending a separate migration gate) |
| R13/K4 — Truth resolution and bounded consumers | Gate-blocked | Default-off consumers and exact descriptive P2 task composition are shipped. A scoped disposable-PostgreSQL pilot used synthetic semantic fixtures through real production persistence/callers and enabled overview, mission advisory, and mandatory task composition across all 42 migrations: 6/6 overview and 13/13 mandatory-authority assertions passed with zero skips; P0 remained mandatory, descriptive exact knowledge entered P2, governed normative knowledge degraded, foreign-project knowledge was excluded, and reads stayed deterministic/read-only. The exact-HEAD Hermes pointer-metadata pilot at `7a99e0fd05a2ad30243153d2e92ac867cfe86c02` found 0/20 overlap and 20 degraded runtime/untracked pointers; real composition produced P0=4 and P2=0, invoked K4 without projecting an overview, and kept `activationEligible=false`. This proves mechanics and honest absence, not learned Hermes semantics. Defaults remain off. The current tree carries 43 migrations after the E5 `invalidation_pending` frontier; the 42-migration receipt stays true at its checkpoint. **The reason `knowledge_records` carries no production-authored row is now established and is not a missing caller.** (The guarded acceptance database's 690 rows are test fixtures only — keys such as `alpha` and `candidate 000` under contexts `ordering-domain`/`billing-domain` — not project knowledge; that distinction is what this paragraph is about.) `admitKnowledgeVersion` is the last of four stages and is fail-closed by a capsule/lease provenance gate: without a genuinely dispatched K2 capsule it returns `capsule_not_dispatched` and writes nothing, so any caller wired today would hit that guard and only a fabricated capsule could get past it. Three blockers stand upstream — `promoteVerifiedArtifact` has no non-test caller; `createDurableK2TransportService` has zero importers and fails closed as `unavailable` with no adapter bound; and decisively, K3 derives `knowledgeId` from `contextId`/`localKey`/`displayLabel`, none of which `ValidatedSemanticProposal` carries and none of which a host may supply, because `PROPOSAL_KEYS` rejects unknown fields. There is therefore no designed-but-unwired K2→K3 seam to complete. Remaining: an explicit decision on where record identity originates (proposal schema, operator-supplied scope, or a new reviewer surface), a real H0 adapter, second reviewed project corpus, measured thresholds, explicit activation decision, and live host delivery |
| R14 — Lazy workspace/runtime boundary | Gate-blocked | Minimal `README.md`/`INDEX.md` bootstrap, artifact content identity, orientation view publication, and scheduled evidence publication/recovery lanes with digest-addressed durable staging are integrated incremental slices; an originating publication producer, cross-lane publication, and end-to-end acceptance remain open |
| R15 — Operator-supplied inference credentials (BYOK) | Post-MVP | Product direction accepted as the settled paid model and scoped as checkpoint two. No contract, no code, no schema, and no gate exists today. The caller-of-record decision (Nous worker vs. host adapter) is unresolved and blocks implementation |

### 6.2 Checkpoint order

Capability status answers *what is built*. This answers *what is built next*, and it is deliberately short — a checkpoint that is not one of these three is not scheduled.

| # | Checkpoint | Bar | State |
|---|---|---|---|
| 1 | **Local website UI** | Every projected surface a live operator reaches actually works against real data with its lane flags on. Defects that would break launch are fixed; the rest are recorded, not fixed | In progress; the launch checkpoint |
| 2 | **BYOK (R15)** | Contract, gates, and one refused-by-default proof exist before any outbound call | Not started; blocked on checkpoint 1 and on the caller-of-record decision |
| — | Tauri packaging | Unchanged: packages an already-accepted website experience | Deferred behind both |

K4 and K5 are not a fourth checkpoint. They are DoD scope this document already claims, so they close inside checkpoint 1 rather than beside it — claiming them as product scope while their writers have no production caller is the specific dishonesty this ordering exists to prevent.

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

### 7.6 Validated project knowledge

The long-term semantic advantage is not generic recall. It is an evolving project model compiled from evidence and separated into explicit facts, bounded inferences, unresolved questions, ratified decisions, source structure, architecture consequences, and acceptance obligations. A PRD can therefore yield domain, workflow, data-authority, architecture-driver, risk, and evidence projections without forcing later agents to repeat the same discovery from scratch.

This model remains trustworthy only when every record carries provenance and freshness, source changes invalidate dependents, and domain interpretation remains distinct from policy and authority. Project-specific LLM interpretation may replace brittle global keyword growth, but deterministic safety floors and current lifecycle decisions always outrank it.

### 7.7 What is not the moat

- A thin wrapper whose value is only launching Claude Code or another harness.
- A large MCP catalog.
- Prompt or transcript accumulation.
- A proprietary source-code graph.
- An LLM judge declaring PASS.
- Reimplementing terminals, IDEs, browsers, or model gateways.

## 8. Product boundaries and non-goals

### Stable product boundary

- Lifecycle, decisions, evidence, verified resume, context capsules, host adapters, and deterministic workers are core.
- Deterministic worker lanes run as bounded one-shot CLI invocations selected by a host or external scheduler; Nous does not own a resident worker service or scheduler.
- React is retained for the local orchestration workspace first; Tauri is optional later packaging of the accepted website experience.
- Stable MVP includes an optional controlled CDP adapter with explicit target identity, scoped expiring approvals/actions, cancellation, origin revalidation, and digest-only evidence. It is not the default runtime or a new lifecycle authority; richer multi-target recovery and Tauri operation remain later-horizon work.
- Telegram remains a thin default-off notification/transport adapter.
- Graphify remains replaceable source structure.
- The retired experiment runtime and its dedicated current-tree contract are deleted and guarded; historical evidence remains historical, while the deprecated inbound `omni-rewind://` token exists only to parse old ephemeral pointers and fail closed. The documentation cleanup and product-facing rebrand are settled and guarded — the product, package name, and active project slug are `nous`, and the Git remote is `github.com/ikhwan-Ap/Mantha`, a hosting-location change and not a second product name — leaving no target promotion path or production dependency. The local checkout directory still ends in the historical `hermes` basename; that filesystem path is not project identity or branding.

### Outside core

- Provider/account vaults, provider/model discovery, model aliases/lineups/selection/routing, direct inference, branded proxies, OpenAI-compatible gateways, and neutral compatibility wrappers preserving those semantics are outside Nous core and are removed rather than retained as advice. R15 (BYOK) does not reopen any of them: it accepts one operator-declared endpoint/model/credential-reference and uses it verbatim. The moment a candidate design needs to *pick* between two providers or models, it has left BYOK and re-entered the deleted gateway, and is refused on that ground alone.
- Nous does not become an OS, generic terminal emulator, model provider, account manager, or universal autonomous agent.
- Rust migration is justified only by measured bottlenecks and contract parity—not by architectural fashion.

### Future local/open-core and hosted boundary

This is a post-stability product boundary, not a current repository split or license decision:

- The local product remains complete without an account and owns lifecycle authority, local harness execution/adapters, deterministic context, evidence identity, and private project data.
- A future paid/hosted service may provide derived synchronization, collaboration, fleet visibility, policy reporting, or management over bounded pointers, hashes, receipts, and projections.
- Hosted services never become lifecycle authority, host-permission enforcement, a provider/model gateway, or a prerequisite for local continuity. Raw source, prompts, transcripts, stdout/stderr, credentials, tokens, and secrets do not cross the network by default.
- Mechanical one-way dependency/separability proof precedes any split. Package/workspace layout, license, CLA or DCO, and trademark decisions are explicit later publication gates; none is selected by this PRD today.

## 9. Milestone outcomes

| Horizon | User-visible outcome | Product proof |
|---|---|---|
| Stable reference | Work survives sessions with evidence-backed achievement and bounded continuation | One closed Claude Code reference-adapter demonstration on isolated PostgreSQL |
| Project-aware continuity | Inspected evidence becomes validated, invalidatable domain knowledge without project-specific global hardcodes | One representative project corpus produces reviewed typed records, source-change invalidation, bounded orientation, and task-scoped retrieval with zero raw durable leakage |
| Portable core | Lifecycle contracts do not assume harness-specific execution | Frozen fixtures plus second heterogeneous fake/real adapter parity |
| Multi-harness product | Another CLI/SDK harness can execute the same bounded plan/result flow | Cross-adapter lease, cancellation, stale-result, restart, and continuation tests |
| Local orchestration workspace | User can inspect progress/proof, review attention, and send bounded Fresh Start/Continue intents through the local website | Website reads projected state and invokes only the selected registered adapter; no duplicated backend truth |
| Optional packaging | Accepted website orchestration-workspace experience can later run inside Tauri | Same APIs/projections and authority; no second state model |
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
- **Knowledge provenance:** 100% of projected knowledge records resolve to inspected source identity/digest and expose `explicit_fact`, `inference`, or `unknown` status.
- **Knowledge freshness:** a changed source digest or governing decision invalidates every reachable dependent projection before it is served as current.
- **Semantic fallback safety:** unavailable, malformed, or low-confidence project knowledge falls back to deterministic universal policy without granting additional authority.

## 11. Risks and countermeasures

| Risk | Countermeasure |
|---|---|
| Product becomes a second agent runtime | Preserve host ownership and reject duplicate native capabilities |
| Memory becomes stale truth | Require live revalidation; continuity never proves current state |
| Agent swarm races or duplicate results | Coordinator lease, generation fencing, stable idempotency, row locks |
| Private raw data becomes the business model | Persist metadata/digests/pointers only; test forbidden sinks |
| Tool surface expands or persists without need | Require live caller, correct owner, isolation, and acceptance; merge/move/delete unsupported tools and modes |
| Graph or LLM output becomes authority | Encode `mayTreatAsPassProof=false`; deterministic acceptance only |
| Extracted project knowledge becomes a stale semantic blob | Store typed evidence-linked records; distinguish fact/inference/unknown; invalidate by source and decision fingerprints |
| Per-project semantics become global keyword sprawl | Keep domain meaning in reviewed project-scoped knowledge and Claude Code discussion; hardcode only universal safety/lifecycle invariants |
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

Release history uses two long-lived branches only: `main` identifies the latest accepted, recoverable checkpoint; `fix/workspace-regressions` carries unfinished flow debt until its next accepted promotion. A checkpoint on `main` records what passed at that boundary—it does not imply every later product horizon or open DoD gate is complete.

## 13. Change log

| Version | Date | Change |
|---|---|---|
| 0.1 | 2026-08-17 | Initial backward-from-end-state product definition: host-agnostic lifecycle control plane, product moat, boundaries, horizons, and measurable outcomes. |
| 0.2 | 2026-08-18 | Added lifecycle-vs-browser task queue distinction; MVP capability status table with Available/Gate-blocked/Post-MVP; Tauri shell ownership clarified. |
| 0.3 | 2026-08-19 | Added the post-MVP evidence-to-knowledge lifecycle, its event/worker/SessionStart boundaries, typed provenance and invalidation model, project-aware semantic fallback, and the two-branch checkpoint/development model. |
| 0.4 | 2026-08-20 | Recorded delivered K0 contracts and atomic verified-source promotion separately from future K1–K4; fixed workers as host-scheduled one-shot CLIs; removed the branded proxy/account runtime from core while retaining neutral configured-provider discovery; kept final UJI corpus controls open. |
| 0.5 | 2026-08-20 | Ratified evidence/knowledge/decision isolation, deterministic context compiler with bounded L1/L2 cache, lazy workspace/runtime ownership, website-first control room, historical-only Omni, and complete provider/model gateway removal while preserving implementation status as pending where unbuilt. |
| 0.6 | 2026-08-21 | Corrected R3: orchestrate/submit seams are implemented, frozen capsule identity/compiler and native-host proof remain pending. Named Graphify implemented/tested code separately from open D8 acceptance without master-plan G2 shorthand. |
| 0.7 | 2026-08-23 | Restated the product boundary as harness-neutral with Claude Code as the first reference adapter: Nous owns canonical identity and continuity, continuation replaces host-specific resume framing, and R12 became the local orchestration workspace with H0 adapter controls pending. |
| 0.8 | 2026-08-25 | Split the R13 knowledge row into truthful per-lane K1/K2/K3/K4 statuses at pushed checkpoint `4260cfd`, recording K3 as gate-blocked only to its committed reviewer-gated ceiling and K4 as unimplemented with nothing default-on; recorded the deleted Omni runtime against retained historical/contract/pointer surfaces; added the knowledge worker lanes; refreshed R12 for the operator workspace frontend chain and R14 for the scheduled evidence publication/recovery lanes; and scoped the R9 minimal-surface rule to the public control plane rather than reviewer-gated internal persistence. |
| 0.9 | 2026-08-25 | Recorded the K4 slices integrated at pushed checkpoint `8117e23` — truth resolution, the bounded overview projection, the monotone mission ratchet, and the accepted SessionStart aggregate projection — while keeping K4 Post-MVP and naming the exact gap: no production overview caller, so production delivers `null`, and no representative-corpus or default-on activation. Settled the Omni documentation cleanup and the product-facing rebrand as done and guarded, distinguishing the retained `hermes` path/slug as live bindings rather than branding. Restated `authorize_action` as advisory with host-owned enforcement and recorded the runtime-immutable mutating-mode policy. Dropped the obsolete `v14` label from R12. |
| 1.0 | 2026-08-25 | Reclassified K4 from Post-MVP to Gate-blocked and recorded its default-off production overview caller at `7b02c81` with injected-client proof and lifecycle-TEXT versus private durable-UUID binding; guarded-PostgreSQL caller proof, representative-corpus measurement, and activation remain open. Added exact-SHA proof carry-forward by demonstrated non-interference and the post-stability local/open-core versus hosted boundary: local authority remains complete without an account; cloud receives only bounded derived pointers/projections by default and never becomes authority, permission enforcement, or a model gateway. |
| 1.1 | 2026-08-26 | Recorded guarded disposable-PostgreSQL K4 overview-caller proof at `e374d36843da05ef68d46e2b9f42d70d03786618`, the orientation-only pure K5 compiler core at `0288fa97325924804aad4be546990b8ca130e716`, and the fail-closed K4→K5 structural seam at `9d953985e472c47b9e5a50eca6122fd81050f852`. The seam refuses all non-empty overviews until source-native normative/descriptive authority exists. Named the approved workspace mockup as the product UI target while keeping current React and D0 acceptance partial, and retained the full pre-Tauri convergence boundary. |
| 1.2 | 2026-08-27 | Recorded the pure frozen `task` compiler and pure capped `expansion` compiler accepted through pushed checkpoint `f2769aa27e0d0764e6251d1f5a87e800bbf6a6d7`, each proven by focused tests, independent review, and a synthetic contract-derived corpus rather than real-project sampling; both remain without a resolver or production caller. Corrected the `origin` Git remote from `github.com/ikhwan-Ap/Nous` to its current `github.com/ikhwan-Ap/Mantha`, stated as a hosting-location change rather than a product rebrand — the product and package name remain Nous. |
| 1.3 | 2026-08-28 | Recorded the bounded single-repository project-derived corpus at `ffe80f9` and exact-key L1/L2 compiled-cache library/migration at `1c7223c`. Preserved their ceilings: mechanical unreviewed corpus roles, lane-declared P0 floor, hard non-activation, and no production context resolver/caller/delivery or cache eviction lifecycle. |
| 1.4 | 2026-08-29 | Recorded default-off K4 exact descriptive knowledge consumption by the mandatory task compiler at `bb575ab4d05ff22bf07f6d178c3ee4a921aa0beb`, preserving the independent P0 floor, dual default-off flags, and open live-host/corpus/measurement/activation/cache-delivery gates. |
| 1.5 | 2026-08-29 | Recorded scoped flags-on K4/K5 PostgreSQL mechanics proof using synthetic semantic fixtures through real production persistence/callers—not learned Hermes semantics—plus the explicit K3 rebuild next action, cache retention planner/executor checkpoints, pure E5 aggregate derivation, and the rule that `[~]` work advances through pilots, implementation, or explicit decisions rather than indefinite deferral. |
| 1.6 | 2026-08-29 | Recorded the accepted exact-HEAD Hermes pointer-metadata pilot at `7a99e0fd05a2ad30243153d2e92ac867cfe86c02`: none of 20 historical eligible runtime pointers overlapped Git HEAD, all 20 degraded honestly, mandatory composition stayed P0=4/P2=0, the K4 resolver projected no overview, and `activationEligible=false`. This is evidence of mechanics and honest absence—not learned semantics—and production remains default-off pending a second reviewed corpus, measured quality/recall/latency/cost thresholds, explicit activation, and live host delivery. |
| 1.7 | 2026-08-29 | Recorded the K3 rebuild-equivalence closure at `1d11c7651e34cc5b1a73fdbbb8b80a55d2184382`: ratified derived-baseline semantics (baseline reconstructed from append-only publications, anchored at the first publication of the current parent version; a rebuild never clears staleness), byte-equal rebuild proof on the guarded cluster, independent-review same-version-republication defect closed RED→GREEN, and a declared wall-clock ordering ceiling pending a separate migration gate. Zero new migrations. |
| 1.8 | 2026-08-30 | Recorded the checkpoint wave through `9823a2f802c74235290b67668289d43fc10faa89` and the move to 43 migrations. E5's resumable-invalidation wedge is closed at `9299bbcfef72b333416621f193063ed8760c48e9`, where a charset-permissive `decision`-kind dependent id refused by the strict `decision_id` CHECK had been rolling the pass back and pinning the cursor with no dead letter and no halt escalation; expansion is now gated at the discovery site while the edge is still marked stale. The Work page's Browser surface consumes the live digest-only read at `a2c881c2d8b966fb59b0b34378afff12fffedcd0` with the screenshot choice disabled and its reason exposed — no browser capability criterion is closed, and the removed endpoints stay `410 FEATURE_REMOVED`. `8f9d5c8bbd524f5a7a6f28a1ad2915154becffed` adds K4 activation-measurement/corpus-qualification and K5 cache-input/candidate-reader libraries, each verified to have zero non-test importers. No parent gate advances. |
| 1.9 | 2026-08-30 | Reconciliation pass against the DoD and live repository: corrected the R13/K4 status-table claim that `knowledge_records` is empty — the guarded acceptance database holds 690 rows, all test fixtures (keys such as `alpha`/`candidate 000` under contexts `ordering-domain`/`billing-domain`), not project knowledge; restated the row to say the table carries no production-authored record rather than no rows. Corrected the header `Version` to match this document's own change log (it had read one behind the last recorded row). No requirement content changed. |
| 2.0 | 2026-08-31 | Froze the producer-raised K2/K3 attention contract at `c2342f6df484e78d97b46543a9f9cd45c17bd1e0`: a bounded semantic proposal may request `discussion_required`, `review_required`, or `approval_requested` with a closed machine-readable reason. The marker remains candidate-only and cannot grant approval, ratify, publish, or create authority. |
