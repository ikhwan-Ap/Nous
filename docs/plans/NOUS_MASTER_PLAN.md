# Nous — Active Product Plan

- **Status:** P0/P0.5, G1.5, G2, and bounded F1 are accepted; W/E1 and E5 have reviewed integrated slices with real PostgreSQL proof; orientation delivery and the adaptive D0 website shell are integrated; parent W/E1/E5 and website acceptance remain open at their recorded ceilings
- **Updated:** 2026-08-23
- **Repository:** `D:\App\laragon\www\JS-Project\hermes`
- **Released baseline:** `89dc450` on `main`
- **Current pushed product checkpoint:** `ded2026` on `fix/workspace-regressions`; the compact recovery ledger records the exact full SHA and remaining parent-lane ceilings
- **Development branch:** `fix/workspace-regressions`
- **Achieved history:** [`achieved-2026-08-19-nous-stable-mvp-history.md`](./achieved-2026-08-19-nous-stable-mvp-history.md)
- **Flow audit:** `projects/hermes/runtime/evidence/lifecycle-mvp/flow-audit-2026-08-20/NOUS_END_TO_END_FLOW_AUDIT.md`
- **Canonical architecture specifications:**
  - Multi-project continuity, workspace boundaries, outage, and worker scheduling: [`docs/architecture/NOUS_MULTI_PROJECT_CONTINUITY.md`](D:/App/laragon/www/JS-Project/hermes/docs/architecture/NOUS_MULTI_PROJECT_CONTINUITY.md)
  - Evidence deduplication, claim anchors, authority, confidentiality, invalidation, and supersession: [`docs/architecture/NOUS_EVIDENCE_SPEC.md`](D:/App/laragon/www/JS-Project/hermes/docs/architecture/NOUS_EVIDENCE_SPEC.md)
  - Multi-project mission interpretation, typed knowledge identity/granularity/freshness, and decision authority: [`docs/architecture/NOUS_KNOWLEDGE_AND_DECISIONS_SPEC.md`](D:/App/laragon/www/JS-Project/hermes/docs/architecture/NOUS_KNOWLEDGE_AND_DECISIONS_SPEC.md)
  - Deterministic context compiler, L1/L2 compiled-context cache, and Graphify structural integration: [`docs/architecture/NOUS_CONTEXT_AND_CACHE_SPEC.md`](D:/App/laragon/www/JS-Project/hermes/docs/architecture/NOUS_CONTEXT_AND_CACHE_SPEC.md)

> This tracked file is the single current product/execution plan. Detailed subsystem law lives under `docs/architecture/`; completed Task 0–8 detail remains read-only history. The user authorized continuous local implementation, review, bounded commits, and pushes to `fix/workspace-regressions` for reviewed green slices so parallel work remains durable. This does not authorize merge to `main`, force-push, deploy, persistent services, new settings/hook activation, developer/production databases, or work outside the declared roadmap.

## 1. Product promise

Nous builds an evolving, inspectable understanding of a project from real evidence so future agents do not repeatedly reread the entire project and rediscover the same domain model.

A PRD is a source, not the final model. It may project many small linked records:

- glossary and domain concepts;
- entities and relationships;
- workflows and state transitions;
- capabilities and data ownership;
- constraints and architecture drivers;
- risks and unresolved questions;
- governing decisions;
- acceptance obligations.

Example:

```text
"mobile must work offline"
  → explicit requirement
  → architecture drivers: replay, idempotency, conflict handling
  → unresolved question: conflict owner
  → acceptance obligations: reconnect, duplicate replay, stale-state handling
```

The product succeeds when an agent receives the smallest current context needed for its task and can answer what the project has actually established. Stale, conflicting, unimplemented, unavailable, and unresolved claims remain explicit outcomes rather than being flattened into a confident summary. Nous is not expected to know everything.

## 2. Canonical truth model

Nous does have final truth, but authority depends on the claim being answered.

| Question | Canonical authority |
|---|---|
| What does the business require? | Current accepted requirement/PRD evidence and its published knowledge records |
| What architecture or policy was formally chosen? | Active ratified decision authority |
| What domain concepts, workflows, ownership, and constraints are current? | Current published project-knowledge records |
| What does the implementation actually do now? | Live repository, runtime, and current tests |
| Where is the current source structure? | Live repository, with current Graphify publication as a bounded structural index |
| What work should the next agent resume? | Memory/checkpoint continuity, followed by re-resolution of referenced authority |
| Has an obligation passed? | Current acceptance evidence; never memory, confidence, Graphify, or an old PASS label |

### 2.1 Final-answer rule

A final response is not one unqualified sentence. The resolver returns the relevant dimensions and their provenance:

```text
canonical intent
+ live implementation state when the claim concerns current code
+ active authority and source versions
+ current | stale | superseded | unknown | drift
+ required revalidation or reconciliation
```

Example conflict:

```text
active decision: server-wins
old memory: client-wins was discussed
live code: client-wins

final answer:
  canonical target = server-wins
  live implementation = client-wins
  status = implementation drift
  next action = reconcile implementation against active decision
```

This is not uncertainty without an answer. It is a precise answer that distinguishes intended truth from implementation reality.

### 2.2 Retrieval precedence

Precedence is claim-sensitive, not one global list:

```text
formal choice       → active decision authority
current code claim  → live repo/runtime/test
project meaning     → current published knowledge + governing evidence/decision
source structure    → live repo, then current Graphify index
continuity          → memory/checkpoint, then re-resolve every referenced authority
acceptance          → current acceptance evidence only
```

On contradiction, higher authority does not erase lower-layer evidence; the resolver reports the mismatch.

## 3. Two entry modes, one canonical lifecycle

Nous supports both an existing project and a greenfield project. They do not use the same ingestion path, but both converge on accepted durable evidence and the same knowledge lifecycle.

### 3.1 Existing-project ingestion

```text
PRD / architecture / schema / API / decision / live source structure
                                  │
                                  ▼
              verify and register eligible evidence
          project binding + pointer + digest + class + version
                                  │
                                  ▼
             metadata-only verified-evidence event
                                  │
                                  ▼
          deterministic eligibility + stable job identity
                                  │
                                  ▼
      bounded capsule dispatched through a coding-CLI adapter
        CLI-owned execution context remains outside Nous
                                  │
                                  ▼
                       typed candidates
```

### 3.2 Greenfield discovery

A project with no PRD, architecture, schema, or decision starts through a live discussion in the selected coding CLI host:

```text
user idea / problem statement
              │
              ▼
     guided host discovery
              │
              ▼
     bounded structured checkpoint
  stated | assumed | inferred | unknown | proposed_decision
              │
              ▼
 deterministic validation + optional risk-based judge
              │
              ▼
      user corrects / accepts the delta
              │
              ▼
 accepted discovery checkpoint becomes canonical evidence
              │
              ▼
    accepted records enter the shared knowledge lifecycle
```

Raw conversation is never durable evidence. The checkpoint contains only bounded structured statements, corrections, unknowns, and proposal identities. Because the selected coding CLI host already produced the reviewed structured checkpoint, Nous does not redispatch it through another CLI adapter.

### 3.3 Fresh start and checkpoint resume are equal entry modes

Checkpoint continuation is an optional acceleration path, never a prerequisite or blocker. A user may always choose either entry mode:

```text
START FRESH
registered/selected project
  → current orientation if available
  → bounded discovery and outcome confirmation
  → PRD/plan/acceptance refinement
  → canonical lifecycle

RESUME CHECKPOINT
website or host selects project + checkpoint
  → validate local resume intent
  → launch/bind Claude Code at the registered project root
  → SessionStart delivers the precomputed bounded resume
  → revalidate plan/task, decisions, blockers, evidence, repository, and digest
  → current: continue from next safe action
     stale/conflict/unavailable: orient and discuss instead of auto-running
  → canonical lifecycle
```

Missing, stale, blocked, or rejected checkpoints do not prevent fresh-start orientation. Starting fresh does not erase project history; current authority may still be surfaced as context, while the user may explicitly reformulate the outcome and supersede old plans through normal lifecycle decisions.

The first control-room UX is the existing local website, not Tauri. A Resume action submits only project/checkpoint/state-digest intent to a tightly bounded local launcher. The backend chooses the fixed Claude Code executable and registered root; callers cannot supply arbitrary commands, executables, paths, environment, model/provider configuration, or credentials. Claude Code owns execution. Hooks do not spawn processes: SessionStart binds and delivers resume, while other hooks remain bounded sensors. Tauri is considered only after the website flow and lifecycle are accepted.

### 3.4 Shared candidate-to-knowledge lifecycle

```text
typed candidates from document ingestion or accepted discovery
                                  │
                                  ▼
              deterministic validation/classification
        schema + bounds + redaction + provenance + dependencies
                                  │
                    ┌─────────────┴─────────────┐
                    ▼                           ▼
       mechanically verified fact       semantic/risk review path
                    │                           │
                    │             optional independent judge when warranted
                    │                           │
                    └─────────────┬─────────────┘
                                  ▼
             authority accept / correct / reject / defer
                                  │
                                  ▼
                 canonical published knowledge
          versioned + current + superseded + stale + rejected
                                  │
                  ┌───────────────┼────────────────┐
                  ▼               ▼                ▼
          bounded orientation  task capsule  semantic interpretation
                                  │
                                  ▼
                    dependency invalidation loop
     source/decision/schema/project change → affected records stale
```

Only affected records are redispatched for structured revision through the selected coding-CLI adapter or revised by the user. Nous never rebuilds one opaque project-summary blob after every change. Discovery, requirements, architecture, schema, implementation, and live feedback form an iterative loop rather than a one-pass waterfall.

## 4. Authority boundaries

- **PostgreSQL:** sole lifecycle, decision, and project-knowledge authority.
- **Evidence:** proves source identity, pointer, digest, class, containment, availability, and freshness. Detail: [`NOUS_EVIDENCE_SPEC.md`](D:/App/laragon/www/JS-Project/hermes/docs/architecture/NOUS_EVIDENCE_SPEC.md).
- **Published knowledge:** canonical project meaning for its represented scope while current. Detail: [`NOUS_KNOWLEDGE_AND_DECISIONS_SPEC.md`](D:/App/laragon/www/JS-Project/hermes/docs/architecture/NOUS_KNOWLEDGE_AND_DECISIONS_SPEC.md).
- **Decision authority:** formal choice, ratification, supersession, and invalidation. Knowledge may reference decisions but cannot create or approve them. Detail: [`NOUS_KNOWLEDGE_AND_DECISIONS_SPEC.md`](D:/App/laragon/www/JS-Project/hermes/docs/architecture/NOUS_KNOWLEDGE_AND_DECISIONS_SPEC.md).
- **Live repo/runtime/tests:** final authority for current implementation claims.
- **Graphify:** current source structure only; never business meaning, decisions, or PASS proof. Detail: [`NOUS_CONTEXT_AND_CACHE_SPEC.md`](D:/App/laragon/www/JS-Project/hermes/docs/architecture/NOUS_CONTEXT_AND_CACHE_SPEC.md).
- **Memory:** bounded continuity and authority pointers; never a second knowledge store. Detail: [`NOUS_MULTI_PROJECT_CONTINUITY.md`](D:/App/laragon/www/JS-Project/hermes/docs/architecture/NOUS_MULTI_PROJECT_CONTINUITY.md).
- **Reference-host execution:** Claude Code natively transports frozen capsules through Agent/Workflow and returns bounded structured results through the trusted-host contract. A second coding-CLI adapter is deferred until after lifecycle acceptance, Tauri, and CLI detection.
- **Deterministic validator/store:** owns schema, bounds, redaction, project binding, identity, provenance, dependencies, and allowed publication transitions.
- **Hooks:** bounded sensors and delivery only; no evidence-body read, coding-CLI dispatch, Graphify build, or broad scan.
- **SessionStart:** reads a precomputed orientation; it never analyzes the project.
- **Policy and host permissions:** final enforcement. Knowledge can narrow handling or raise risk, never broaden permission or lower risk.
- **Coding CLI host (Claude Code first):** owns its agent/model runtime, credentials, native tools, permissions, cancellation, worktrees, and adapter invocation.
- **UI/Tauri:** later consumer of the same APIs; never another authority.
- **Omni:** historical default-off experiment only; excluded from the target architecture and native token saver, pending a dedicated safe cleanup decision.

## 5. Ratified overall lifecycle flow

This is the shared top-level journey for both greenfield and existing projects. It is the navigation spine for detail subsystem specifications:

```text
1. User states an idea, problem, change, or desired outcome
   ↓
2. Claude Code identifies the target project and orients from current Nous state
   ↓
3. Existing project? Revalidate PRD, plan, decisions, blockers, evidence, and checkpoint
   Greenfield? Run bounded discovery with the user
   ↓
4. User confirms outcome, constraints, non-goals, and success direction
   ↓
5. PRD, requirements, ownership, acceptance, and delivery order are refined
   ↓
6. User ratifies product direction and authority-bearing decisions
   ↓
7. Claude Code prepares the plan, task DAG, scopes, dependencies, and acceptance
   ↓
8. `orchestrate` validates the host-supplied structure; it does not execute
   ↓
9. A generation- and dependency-bound task capsule is frozen
   ↓
10. Claude Code dispatches Agent/Workflow/subagents and owns execution
   ↓
11. A bounded structured result and evidence pointers return through `submit_result`
   ↓
12. A validated immutable lifecycle event is appended to PostgreSQL
   ↓
13. Deterministic one-shot workers project state, invalidate stale claims,
    inspect/promote evidence, evaluate checkpoints, and compile main-resume
   ↓
14. Acceptance not met? Keep work open/blocked with the next safe action
    Acceptance met? Record the atomic achievement/checkpoint transition
   ↓
15. SessionStart delivers one precomputed bounded resume to the next Claude Code session
   ↓
16. The next session revalidates current state and continues from the active project
```

The same lifecycle serves many projects, but state never leaks between them. Every plan, task, event, decision, evidence pointer, graph publication, memory record, checkpoint, resume, and job is bound to a stable `projectId`; human paths use the registered project slug only where explicitly required. A session may change its active project only through an explicit validated transition. Cross-project reads, merged memory, inferred project identity, and global "latest" state are forbidden.

## 6. Documentation decomposition and canonical index

The active master plan owns program order, dependency edges, ratified cross-cutting laws, and the index below. Detailed contracts are split by concern so changes to hooks, memory, Graphify, token use, MCP, or multi-project isolation do not silently redefine one another.

| Document | Owns | Must not own | Current status |
|---|---|---|---|
| **Product PRD** (`docs/product/NOUS_LIVING_PRD.md`) | User problem, product promise, personas/use cases, capabilities, non-goals, truthful status | Runtime schemas or implementation recipes | Living product compass |
| **Definition of Done** (`docs/product/NOUS_DEFINITION_OF_DONE.md`) | Acceptance criteria, evidence ladder, capability status, global invariants | Runtime code or speculative features | Living acceptance contract |
| **Living Architecture** (`docs/architecture/NOUS_LIVING_ARCHITECTURE.md`) | Current runtime architecture, data flow, component ownership | Historical ledgers or deleted proxy runtimes | Living reference |
| **Multi-Project Continuity** (`docs/architecture/NOUS_MULTI_PROJECT_CONTINUITY.md`) | Project discovery/identity/binding, workspace storage boundary, PostgreSQL outage recovery, worker scheduling, continuity checkpoints, progress board | Cross-project authority inheritance or global state | Ratified specification |
| **Evidence & Acceptance Spec** (`docs/architecture/NOUS_EVIDENCE_SPEC.md`) | Artifact identity/dedup, claim anchors/drift, evidence authority/promotion/revocation, confidentiality classes, dependency graph/blast radius, repeat runs | Raw artifact bodies in PostgreSQL, self-PASS | Ratified specification |
| **Knowledge & Decisions Spec** (`docs/architecture/NOUS_KNOWLEDGE_AND_DECISIONS_SPEC.md`) | Multi-project mission interpretation, typed knowledge identity/dedup/taxonomy, granularity/composition, freshness/drift, decision authority/delegation/conflict | Global domain regexes, vector store authority, LLM self-ratification | Ratified specification |
| **Context & Cache Spec** (`docs/architecture/NOUS_CONTEXT_AND_CACHE_SPEC.md`) | Deterministic context compiler (`orientation`/`task`/`expansion`), L1/L2 context cache, Graphify structural indexing and taxonomy mapping | Compile-time LLM summarizer, model tokenizers, Redis/filesystem payload caches | Ratified specification |
| **MCP Control Plane** (`docs/mcp/MCP_LAYER_FOLDERS.md` & `architecture/src/mcp/facades/catalog.ts`) | Smallest justified query/control surface, audiences, trust, project binding, modes, bounded errors | Compatibility-only aliases, defensive/hypothetical tools, domain hardcode | 12-contract audit baseline |
| **Contracts** (`docs/plans/contracts/*`) | Lifecycle contract (v1), Claude Code host adapter (v1), artifact pointer (v1), Omni experiment (v1) | Future runtime speculations | Frozen v1 specifications |

Document rules:

1. One requirement has one authoritative home; other documents link to it rather than restating a divergent copy.
2. Every document declares `status`, `owner`, `depends on`, `inputs`, `outputs`, `authority`, `failure behavior`, `acceptance`, and explicit `non-goals`.
3. Multi-project identity and isolation are cross-cutting gates for every project-bound subsystem, not a late UI feature.
4. Diagrams are orientation; executable contracts, live code, and fresh acceptance evidence determine implementation truth.
5. A subsystem detail remains `DISCUSSION REQUIRED` until the user ratifies it; absence of a decision must not be filled by implementation guesswork.
6. Accepted discussion updates this master index and exactly one authoritative detail document in the same review wave.

### 6.1 Native token-saver direction; Omni removed from the target architecture

The intended token-saving path is a Nous-owned deterministic subsystem, not Omni. It reduces repeated context through project-scoped retrieval limits, stable digests, unchanged-state deduplication, bounded resume/capsule compilation, and explicit token/byte budgets. It never summarizes away evidence requirements, manufactures semantic truth, mixes projects, or converts stale context into current authority. Detail is specified in [`docs/architecture/NOUS_CONTEXT_AND_CACHE_SPEC.md`](D:/App/laragon/www/JS-Project/hermes/docs/architecture/NOUS_CONTEXT_AND_CACHE_SPEC.md).

Omni is not a dependency, hook, MCP contract, worker authority, or future token-saving implementation. Existing Omni experiments remain historical evidence only until a dedicated cleanup lane decides what code and documentation can be deleted safely. No new work may integrate or activate Omni.

## 7. Current source-of-truth insertion map

The source trace is complete; no R13 production path exists yet.

| Boundary | Current source | R13 change boundary |
|---|---|---|
| Canonical pointer registration | `architecture/src/lib/persistence/artifact-lifecycle.ts:254` `registerArtifactPointer` | Wire one production verified promotion transaction; currently no normal production caller |
| Evidence inspection | `architecture/src/lib/persistence/evidence-inspect.ts:555` `inspectEvidence` | Revalidate binding, containment, bytes, digest, and freshness before eligibility |
| Event append/validation | `architecture/src/lib/events/store.ts:147` `appendNousEvent`; `architecture/src/lib/lifecycle/contracts.ts:304` `validateEventEnvelope` | Emit metadata-only `lifecycle:evidence:verified` atomically with verified promotion |
| Decision authority | `architecture/src/lib/lifecycle/decision-invalidation-worker.ts:173` and `:517` | Reuse authority references/pattern; do not store knowledge in decision tables |
| Dependency traversal | `architecture/src/lib/lifecycle/invalidation.ts:20` and `:106` | Add a separate knowledge dependency graph or validated `knowledge` dependent kind |
| Memory recall | `architecture/src/lib/persistence/memory-recall.ts:67` | Keep continuity-only; resolve knowledge IDs through the new retriever |
| Main resume compiler | `architecture/src/lib/lifecycle/main-resume-worker.ts:37` and `:161` | Add bounded current knowledge to precomputed input and source digest |
| SessionStart delivery | `architecture/src/cli/claude-hook-ingest.ts:203` | Keep delivery-only; no semantic work here |
| Task-context selection | No current production capsule builder; the former orphan was deleted under G1 seam convergence | Introduce a bounded host-verifiable task-context contract only when a real consumer supplies independently verifiable identity; never manufacture a caller |
| Graph hints | `architecture/src/lib/lifecycle/graphify-capsule-hints.ts` `buildGraphifyCapsuleHints` | Keep structure-only and separate from semantic references |
| Mission classifier | `architecture/src/lib/tools/mission-classifier.ts:23` and `:31` | Accept optional validated knowledge input; keep hard safety vocabulary and monotonic verdict |
| Permission-relevant caller | `architecture/src/mcp/facades/authorize-action.ts:26` | Server-side bounded retrieval before classification; caller cannot provide trust/approval |
| Diagnostic caller | `architecture/src/mcp/facades/route-request.ts:30` | Use the same knowledge-aware helper to prevent divergent classification |
| Command safety | `architecture/src/lib/tools/action-gate.ts:3` | Remain untouched by knowledge |
| Dormant ownership projection | `architecture/src/lib/tools/ownership.ts:29` | Do not activate; only `isReadOnlyIntent` currently has a production caller |

Historical copies under `.claude/worktrees/*` are not production source and never enter this map.

## 8. Current program order and implementation DAG

`89dc450` remains the released baseline on `main`; `58b5e3b6bb394bc0a620292a3deb293b41bfe8a7` is the latest pushed product checkpoint before this plan checkpoint on `fix/workspace-regressions`. The recovery ledger records the current branch head and exact fan-out base. Later work cannot rewrite or retroactively downgrade either checkpoint's recorded evidence.

Status vocabulary is evidence-sensitive:

- **`[x] integrated`** — production seam and real dependency proven;
- **`[u] unit-accepted`** — logic proven with fake/mock/fake-host dependency;
- **`[o] operator-gated`** — code is ready but activation requires an explicit human decision;
- **`[ ] open`** — required implementation or evidence is absent.

Current accepted capabilities are D1, D5, D6, D7, K0, and bounded F1. W/E1, orientation delivery, and control-room v1 are integrated sub-slices with explicit remaining ceilings; D2 and D4 remain operator-gated, while D11 and K1–K4 remain open. The Definition of Done owns criterion-level detail.

| Order | Lane | State | Outcome |
|---:|---|---|---|
| 0 | **S0 — Stable baseline** | **ACHIEVED** | Preserve `89dc450` and recorded evidence as immutable history. |
| 1 | **A0 — Flow/source trace** | **ACHIEVED** | Actual reachability, authority defects, R13 insertion points, memory boundary, and classifier callers are mapped. |
| 2 | **L0 — Canonical truth and publication semantics** | **RATIFIED 2026-08-20** | The laws and deferred choices in §9 are the implementation contract. |
| 3 | **P0/P0.5 — Gateway deletion and dead-history cleanup** | **ACCEPTED ON WORKTREE; RELEASE PIN PENDING** | The live gateway and dead test-only compatibility residue are deleted and independently reviewed. This acceptance is not durable release history until curated by reviewed file/hunk. |
| 4 | **G1.5 — Acceptance honesty hardening** | **APPROVED; RELEASE PIN PENDING** | Separate real-PostgreSQL proof from logic/mock suites, verify applied schema, reject migration-order cycles, and fail closed on concurrent/local-cluster cleanup hazards. The harness is independently reviewed; acceptance is not durable release history until curated into a reviewed checkpoint commit. |
| 5 | **F0/K0 — Safety, contracts, trustworthy-source foundation** | **`[x] integrated`** | Frozen v1 contracts, authority prerequisites, and verified project-bound source promotion exist; this is foundation only, not a knowledge store or semantic executor. |
| 6 | **G2 — Live PostgreSQL submission proof** | **APPROVED; RELEASE PIN PENDING** | Real registration/resolve/submit/append, stale-generation rejection, one-winner coordinator lease contention, and schema/migration parity are proven on the isolated cluster and independently reviewed (Task #305). This proves lifecycle persistence only; it does not prove native host execution, and it is not durable release history until curated into a reviewed checkpoint commit. |
| 7 | **F1 — Native Claude Code host proof** | **ACCEPTED WITH BOUNDED CEILING (Task #319)** | One genuine Claude Code host-produced receipt traversed the production dispatch, registration, fenced result, event, and projection path on checkpoint `ead4b22190a20c8a43d10881869480d19d99180d`; independent review returned Spec PASS / Quality APPROVED. `hostAgentId` was validated at the dispatch seam but is not persisted, and registration's `runId` comparison is self-referential. Hook activation remains a separate explicit operator gate. |
| 8 | **W/E1 — Workspace and artifact identity slices** | **REVIEWED INTEGRATED SLICES; PARENT ACCEPTANCE OPEN** | Through `e3fc322`, Nous has minimal lazy bootstrap, raw-byte SHA-256/size identity, canonical-pointer lineage, artifact event integrity, and separate operation/run receipt identity. Guarded PostgreSQL acceptance applied 25 migrations and passed 9/9 suites. Full W crash-recovery/publication behavior and remaining E1 correction/tombstone/retention acceptance stay open. |
| 9 | **O0 — Orientation projection delivery** | **INTEGRATED; END-TO-END PROOF OPEN** | Checkpoint `8c9182c` ships the one-shot projection worker and file-only SessionStart adapter. A single guarded DB-produced projection → genuine host delivery run remains required. |
| 10 | **K1 — Existing-document eligibility and durable jobs** | **BLOCKED BY E1 CLOSURE + F1** | Deterministically decide what may receive bounded host-owned semantic work; ineligible input creates no dispatch. |
| 11 | **K2 — Native semantic capsule and batch review** | **BLOCKED BY K1 + F1** | Use the proven Claude Code host flow for bounded typed candidate work and deterministic validation; no Nous model/provider policy. |
| 12 | **K3 — Canonical lifecycle and invalidation** | **BLOCKED BY K2 + D + E5** | Publish/version/correct/supersede/invalidate independently addressable records. |
| 13 | **K4 — Truth resolution and bounded consumers** | **BLOCKED BY K3** | Serve knowledge to answers/orientation/capsules with deterministic fallback before activation. |
| 14 | **F2 — Curated lifecycle checkpoint** | **BLOCKED BY K4 + F1** | Local tests/build, isolated PostgreSQL, native proof, shadow corpus, review, exact-file curation. |
| 15 | **D0 — Redesigned local control room** | **ADAPTIVE WEBSITE SHELL INTEGRATED; PRODUCT ACCEPTANCE OPEN** | Through `788fb94`, Nous has truthful backend availability, Dashboard/Storage/Artifacts and React-Cytoscape surfaces, a compact workspace/tool tree, contextual header, existing-route adaptive canvas, and a canvas-level read-only inspector. Per-item selection, trusted host dispatch/mini-chat, interactive CDP control, and full website operator-flow acceptance remain open. |
| 16 | **D1 — Tauri operator shell** | **AFTER WEBSITE ACCEPTANCE** | Package the accepted control room and add bounded process health, project registration, trusted environment/CLI detection, and local notifications over the same APIs. |
| 17 | **D2 — CLI detector** | **AFTER TAURI ACCEPTANCE** | Detect coding CLI availability/capability without invoking inference or reading provider, account, credential, or model configuration. |
| 18 | **P1 — Cross-CLI portability** | **AFTER CLI DETECTOR; POST-MVP** | Prove one second coding-host adapter against the accepted Claude Code lifecycle contract while the host retains execution ownership. |
| 19 | **R0 — Release closure** | **BLOCKED BY REQUIRED MVP SURFACES** | Run local-only acceptance, packaging, full static/runtime gates, secrets scan, independent review, and curated current documentation. |
| 20 | **O1 — Omni cleanup / rebrand** | **SEPARATE / LATER** | Audit and safely remove obsolete Omni target-architecture claims/code without rewriting historical evidence; product-facing rename remains an independent decision. |

### 8.1 P0 executable capsule order

P0 is deletion-only and serial because the remaining gateway code shares server, route, type, test, config, and UI surfaces:

1. **P0-A — Audit and RED guards:** trace all remaining provider/model/API-key/discovery/routing/inference callers and add deletion guards. Preserve only lifecycle behavior already exercised by the native Claude Code reference flow.
2. **P0-B — Delete gateway runtime:** remove model discovery, provider/account/API-key/model config and status, aliases/lineups/routing/selection, direct inference callers, obsolete routes, UI, tests, and config. Delete rather than rename.
3. **P0-C — Prove LLM-free Nous boundary:** update current docs/governance, run residue scans, focused/full tests, typecheck, build, diff check, and independent review.
4. **P0-D — Unblock native lifecycle:** begin F1 immediately after P0-C; do not wait for Tauri, a CLI detector, or a second coding CLI.

P0 does not design an adapter framework or retain a replacement gateway. Cross-CLI portability is P1 after lifecycle acceptance, Tauri, and the CLI detector.

### 8.2 Ratified implementation lanes and acceptance DAG

The ratified architecture is delivered in this strict order; later lanes cannot expand P0/F1 or bypass the isolated persistence gate:

```text
G0 P0/P0.5 gateway + dead-history cleanup (accepted worktree checkpoint)
  → G1.5 acceptance honesty hardening
  → G2 live PostgreSQL submission/lease/generation proof
  → G1 native Claude Code host/operator proof
  → post-G2 evidence/decision/knowledge/workspace/continuity lanes
  → deterministic context compiler/cache + Graphify/workers
  → redesigned local control room
  → Tauri operator shell
  → CLI detector
  → optional second host adapter
  → release closure
```

#### G0 — P0 deletion and LLM-free boundary

- **P0-A audit/RED:** trace all provider/model/API-key/discovery/routing/selection/direct-inference/config/UI callers and add absence guards before deleting production paths.
- **P0-B delete:** remove model discovery, external/provider worker paths, provider/account/model configuration/status, aliases/lineups/routing, direct inference, routes, UI, tests, and config. Existing deletions are reviewed semantically; no neutral compatibility gateway replaces them.
- **P0-C prove:** focused/full tests, typecheck, build, residue scan, no provider endpoint fetch/Bearer construction/model env mutation in Nous-owned runtime, and no raw secret exposure.
- **P0-D review:** independent Critical/Important review and exact file/hunk curation. F1 starts only after G0 is green.

#### G1.5 — acceptance honesty hardening

Before any new database proof can certify a capability:

- report real-PostgreSQL suites separately from logic/mock suites;
- fail closed when another harness owns the local acceptance cluster and always stop owned clusters on failure/signals;
- verify a small exact applied-schema manifest after migration execution;
- reject migration-order non-convergence/cycles clearly;
- preserve guard-first ordering, no dotenv, blank developer/worker child database variables, and the exact loopback `55433/nous_acceptance` target;
- keep ordinary `npm test` database-optional.

#### G2 — live PostgreSQL submission and fencing proof

The smallest sufficient real-database proof is:

1. register → resolve → submit → append round trip through production persistence seams;
2. stale-generation submission rejection;
3. concurrent coordinator lease acquisition with exactly one winner;
4. code-owned schema constant and applied migration parity.

The native Claude Code host proof (Task #319, G1/F1) remains required before these isolated PostgreSQL results can promote D3 from unit/fake-host acceptance to integrated native execution. Isolated cluster proof is not native-host proof.

#### G1 — F1 native Claude Code host proof

One real reference-host path must compose the existing validated seams rather than introduce another executor:

```text
host-supplied validated plan
  → [target, pending host-verifiable task context]
  → Claude Code Agent/Workflow execution
  → generation/lease/dependency-fenced submit_result
  → immutable lifecycle event
  → one-shot projection/evidence/checkpoint/resume workers
  → SessionStart delivery and current-state revalidation
```

The host produces the receipt and owns Agent/Workflow execution, models, tools, permissions, cancellation, and worktrees. Nous consumes the existing stdin receipt seam, validates/registers/fences it, accepts bounded results, and projects durable state. No lane may add a Nous-side Agent/Workflow spawner.

The current task-capsule builder and Graphify capsule-hint assembler have no production dispatch caller. Pin that orphan with a guard; do not manufacture a caller. At G1 exit, default to deleting the builders unless the real host proof demonstrates a host-produced capsule identity that Nous can verify. Only then may their digest/scope/dependency checks be folded into result admission. Nous must never invent and self-validate the identity.

Hook mapping/ingest may be tested, but `.claude/settings*.json` activation remains an explicit operator gate. Dormant ownership/executor/legacy memory hooks remain inactive or are removed if caller audit finds no justified role.

G1 acceptance climbs the full DoD ladder: Contract → RED → GREEN → regression/static gates → adversarial review → integrated production seams → fresh isolated persistence → one genuine host-produced receipt → recovery/replay → curated checkpoint. No provider/model selection belongs to Nous.

#### Integrated isolated PostgreSQL barrier

All migrations and integrated behavior run only through the guarded fresh local acceptance cluster and distinct acceptance URL; developer/worker/production databases are never reused. Projection rebuild must equal incremental state; retry, restart, stale generation, rollback, and unavailable dependencies fail closed. No GitHub Actions or Docker acceptance path is introduced. No post-G2 lifecycle/knowledge lane is accepted before G1.5, G2, and the required native-host gate are green.

#### Orphan disposition register

- Former `task-capsule.ts` builder and Graphify assembler: deleted after caller audit found no production admission path. `buildGraphifyCapsuleHints` remains independently live and structure-only. Any future task-context contract requires a real host-produced identity and a new RED-first gate.
- dormant ownership projection: keep inactive pending caller audit.
- generic legacy `tasks` table: audit and delete before control-room redesign.

#### Post-G2 evidence lanes (E1–E5)

1. **E1 — artifact identity, deduplication, repeat runs, supersession, and retention:** reviewed slices through `e3fc322` integrate raw-byte SHA-256 + exact-size identity, project-scoped event integrity, canonical-pointer version lineage, and separate operation/run receipt identity. Guarded PostgreSQL acceptance passed 9/9 suites with 25 migrations. Full E1 remains open for the remaining correction/tombstone/retention acceptance criteria; no partial slice promotes the parent lane. Detail: [`docs/architecture/NOUS_EVIDENCE_SPEC.md`](D:/App/laragon/www/JS-Project/hermes/docs/architecture/NOUS_EVIDENCE_SPEC.md).
2. **E2 — claim anchors and granular drift:** frozen CommonMark/JSON Pointer/JCS-when-valid/native-symbol selectors, context digest, fail-closed ambiguity, parser-version revalidation. Detail: [`docs/architecture/NOUS_EVIDENCE_SPEC.md`](D:/App/laragon/www/JS-Project/hermes/docs/architecture/NOUS_EVIDENCE_SPEC.md).
3. **E3 — evidence authority:** producer/proposer/inspector/reviewer/promoter/evaluator separation and Tier A/B/C admission. Detail: [`docs/architecture/NOUS_EVIDENCE_SPEC.md`](D:/App/laragon/www/JS-Project/hermes/docs/architecture/NOUS_EVIDENCE_SPEC.md).
4. **E4 — confidentiality/disclosure:** four storage classes, metadata-default access, deterministic sanitizer derivation, prohibited-body destruction, digest-only stable-MVP browser evidence. Detail: [`docs/architecture/NOUS_EVIDENCE_SPEC.md`](D:/App/laragon/www/JS-Project/hermes/docs/architecture/NOUS_EVIDENCE_SPEC.md).
5. **E5 — dependency graph/blast radius:** reviewed slices through `ded2026` integrate deterministic bounded traversal, poison-event quarantine, atomic dead-letter/cursor persistence, xid8 settled-watermark protection against out-of-commit-order `BIGSERIAL` visibility, bounded numeric recall, and truthful degraded/halted CLI reporting. Guarded PostgreSQL acceptance passed 10/10 suites with 26 migrations, including 6/6 real concurrency/quarantine assertions. Parent E5 remains open for halt-age escalation, dead-letter retention/keyset continuation, bounded resumable `invalidation_pending`, aggregate digest shortcut, and parser/runner/inspector/sanitizer version invalidation. Detail: [`docs/architecture/NOUS_EVIDENCE_SPEC.md`](D:/App/laragon/www/JS-Project/hermes/docs/architecture/NOUS_EVIDENCE_SPEC.md).

E1 establishes body/identity primitives before E2–E4 promotion. E3 requires E1/E2 inspection contracts. E5 consumes the stable identities from E1–E4 and the decision lane. Independent fixtures may be developed in parallel, but publication/invalidation acceptance follows those dependencies.

#### Post-G2 knowledge and decision lanes (K1–K4 & D)

- **K1 eligibility/jobs:** deterministic accepted-source eligibility, stable project/evidence/digest/class job identity, source recheck, bounded cursor/lease; ineligible input creates no host dispatch.
- **K2 semantic capsule/review:** the proven native Claude Code host receives one bounded frozen candidate capsule; deterministic validation and grouped review return typed proposals only. No Nous inference/provider/model policy.
- **K3 canonical lifecycle/invalidation:** stable scoped identity, exact duplicate/alias/related/conflict/new classification, referentially atomic composition, correction/merge/split/supersession, freshness facets, and E5 dependency propagation. Detail: [`docs/architecture/NOUS_KNOWLEDGE_AND_DECISIONS_SPEC.md`](D:/App/laragon/www/JS-Project/hermes/docs/architecture/NOUS_KNOWLEDGE_AND_DECISIONS_SPEC.md).
- **K4 resolver/consumers:** exact project/task/authority-first resolution, task-relevant drift, deterministic fallback, bounded orientation/task consumption, and no similarity authority.
- **D — decision authority:** append-only Tier A/B/C decision lineage, typed premises, explicit conflict/supersession/revocation, short atomic transaction, and E5 invalidation root. Detail: [`docs/architecture/NOUS_KNOWLEDGE_AND_DECISIONS_SPEC.md`](D:/App/laragon/www/JS-Project/hermes/docs/architecture/NOUS_KNOWLEDGE_AND_DECISIONS_SPEC.md).

K1 → K2 → K3 → K4 is serial at acceptance boundaries. E1–E4 supply trusted source/evidence contracts to K1/K2; D and E5 must be available before K3 current publication; K4 waits for K3.

#### Workspace, compiler, and cache lanes (W, CC, CACHE)

- **W — lazy workspace/runtime:** checkpoint `5633c45` integrates bootstrap that creates only `README.md`/`INDEX.md`, removes eager empty scaffolding, and preserves existing canonical documents. Full W remains open for all lane-owned lazy paths, crash-recoverable prepare/admit/publish/finalize, and two-project isolation. Detail: [`docs/architecture/NOUS_MULTI_PROJECT_CONTINUITY.md`](D:/App/laragon/www/JS-Project/hermes/docs/architecture/NOUS_MULTI_PROJECT_CONTINUITY.md).
- **CC — context compiler:** checkpoint `8c9182c` integrates the bounded `orientation` projection and file-only SessionStart adapter as a partial slice. The full compiler remains open for frozen `task` and capped `expansion`, P0–P6 shrink, mandatory overflow fail-closed, exact authority labels, and live verification duties. Detail: [`docs/architecture/NOUS_CONTEXT_AND_CACHE_SPEC.md`](D:/App/laragon/www/JS-Project/hermes/docs/architecture/NOUS_CONTEXT_AND_CACHE_SPEC.md).
- **CACHE — compiled context:** after CC byte parity, add bounded L1 process LRU/promise dedupe and L2 PostgreSQL content-addressed cache with idempotent insertion, corruption checks, generation/version misses, and janitor eviction. No Redis/filesystem payload/model tokenizer. Detail: [`docs/architecture/NOUS_CONTEXT_AND_CACHE_SPEC.md`](D:/App/laragon/www/JS-Project/hermes/docs/architecture/NOUS_CONTEXT_AND_CACHE_SPEC.md).

W may begin after G2 but must be green before evidence/Graphify publication claims acceptance. CC waits for K3/D/E5 stable authority records; CACHE waits for deterministic CC parity. K4 consumes CC only after its own exact resolver gate passes.

#### Website and explicit deferrals

The website is last: it consumes accepted PostgreSQL projections for progress/proof, review attention, evidence/knowledge/decision state, checkpoint Fresh Start/Resume, worker/recovery health, and cache observability; it never creates a second authority or accepts arbitrary process/path/provider input. Tauri only packages the accepted website later.

Before website work, run an early task-surface authority gate:
- Lifecycle tasks come only from the trusted project-scoped lifecycle projection.
- `browser_tasks` is a separately labelled optional browser-adapter queue only if its live caller survives audit; it never appears eligible as lifecycle work.
- Every task, evidence, and activity read must validate trusted session binding and `project_id`.
- Process-global project switching authority is prohibited and replaced by trusted per-session binding.
- Failed lifecycle state is terminal.
- Stale browser rows require explicit retention/disposition and cannot resurrect after terminal state.
- The generic legacy `tasks` schema/table requires caller audit and deletion.
- Named project/domain data is allowed only in explicitly named fixtures/corpora, never generic UI/runtime defaults.

Deferred until their named predecessor is accepted: Tauri, CLI detector, second coding-CLI adapter, Graphify 0.17.1 isolated parity gate, explicitly selected representative-project semantic corpus, optional judge activation, embeddings/vector store, canonical-JSON whole-artifact deduplication, generic multi-tenant RBAC, distributed cache locking, PgBouncer/partitioning/distributed workers, and Omni historical cleanup. No named project/domain corpus is a generic default. Deferral is not compatibility retention; no dormant surface remains live without a caller.

#### Per-lane acceptance and delivery law

Every lane leaves one runnable focused check plus adjacent regression, typecheck/build where applicable, real-PostgreSQL integration for persistence with logic/mock suites reported separately and never counted as database proof, replay/restart/failure fixtures, no-raw durable scan, independent Critical/Important review, and exact current-document alignment. Performance limits are baselined on representative isolated corpora before ratifying numeric budgets. Stage future commits by reviewed file/hunk only; never `git add -A`. No merge, push, activation, scheduler, or non-isolated database action is implied by this DAG.

## 9. Ratified L0 contract and current sprint

The user remains the product ratifier and explicitly authorized this session to adjudicate the Opus/Sonnet/Haiku panel, update the plan when criticism survives source-backed verification, and execute the resulting sprint autonomously. Under that bounded authorization, the following rules close L0; future changes require an explicit correction to this section rather than an implementation shortcut.

### 9.1 Publication and review law

- A bounded discovery checkpoint becomes accepted evidence only after the host shows its project identity, schema version, digest, counts by delta class, warnings, and exact corrections, and the user explicitly accepts the checkpoint or named safe classes. Silence and model confidence are never acceptance.
- The user may accept a whole class and correct/reject/defer named records in the same action. Item disposition overrides class disposition. The durable receipt records identities and dispositions, not raw chat.
- First release has **no automatic semantic publication**. Coding-CLI output is never treated as authority. Mechanical source metadata (identity, digest, byte count, class, containment and freshness) may be recorded automatically, but project meaning requires the transition rules below.
- Every coding-CLI-produced document candidate initially requires semantic batch review, including `explicit_fact`.
- The user/PM owns acceptance of domain meaning, architecture consequences, data ownership, risk, constraints, and acceptance obligations. The selected coding CLI may organize, explain, detect conflicts, and propose corrections; it cannot accept on the user's behalf. Explicit delegation, if added later, is narrow, expiring, class-scoped, and never covers decision ratification or permission.
- A `decision_required` unknown may be offered by the selected coding CLI as a decision candidate only after user initiation or explicit user response to the named unknown. It never writes `lifecycle:decision:ratified`; unresolved blocking requirements/decisions block only work whose dependency set names them.
- Corrections create a new immutable candidate/record version with predecessor identity and correction reason. Rejected versions remain historical and cannot reappear under the same source/adapter/protocol/schema identity.
- Any independent review is a separate bounded coding-CLI task selected by the host. It measures additional confirmed defects, false positives, latency, and cost; it cannot gate or publish in this sprint.
- Truth resolution returns `answered | qualified | drift | conflict | unknown | unavailable` plus canonical target, live implementation when inspectable, provenance/version, freshness, and next revalidation/reconciliation action. `answer_guard` remains advisory and is not renamed into this resolver.
- Semantic interpretation remains shadow-only until provenance precision, invalidation recall, deterministic fallback, cross-project isolation, permission monotonicity, latency, and cost gates have explicit measured thresholds and pass.

### 9.2 Frozen v1 semantic contract

The semantic field set is frozen before storage design. DDL and physical indexes remain K3 concerns.

- `schemaVersion: 1`;
- separate validated `projectId` and registered `projectSlug`; neither may be coerced into the other;
- stable record/delta identity, assertion class, domain kind, bounded statement, source/evidence identity and digest, dependencies, governing decision references, state, and predecessor/successor identity;
- coding-CLI-produced candidates carry adapter/protocol/capsule/result-contract identities; provider, account, API-key, model, and prompt-routing identities are forbidden Nous fields; confidence is metadata only;
- discovery input classes are `stated | assumed | inferred | unknown | proposed_decision` and deterministically map to `explicit_fact | inference | unknown`; `proposed_decision` maps to `unknown` + `decision_required`, never a ratified decision;
- at most 64 deltas per checkpoint, 1,000 UTF-8 bytes per normalized statement, 32 dependencies per delta, and 64 KiB for the complete validated checkpoint;
- forbidden durable fields/values include raw prompt, transcript, source body/quote, coding-CLI request/raw response, internal model/provider/account/API-key metadata, stdout, stderr, secret, credential, token, broad machine path, or current-PASS claim;
- no knowledge payload is stored in `memory_records`, `lifecycle_projection_state`, or dormant `decision_candidates`; K3 must use a separate bounded projection/history without generic raw `content` columns.

### 9.3 First-release source and inference boundaries

- K1 eligibility, outside this sprint, begins only with current project-bound canonical evidence classes for accepted discovery checkpoints, PRD/requirement, architecture, schema/API contract, and ratified decision records. Live source bodies and Graphify output are not free-form semantic evidence; Graphify remains a digest-bound structural hint. Each class needs an explicit event and source recheck before a coding-CLI capsule may be dispatched.
- K2 first reuses the accepted native Claude Code reference flow: one frozen bounded capsule goes through Agent/Workflow dispatch, and one bounded structured result returns through `submit_result`. Nous defines no inference runner and no provider, account, API-key, model, alias, lineup, routing, refusal, or model-retry policy. Timeout, cancellation, capsule identity, result bounds, and deterministic validation remain host/lifecycle concerns.
- Semantic candidate production is host-owned work; review is rendered through justified authority/evidence boundaries and a lifecycle skill procedure. Publication mutation remains a trusted PM/host lifecycle transition. The current 12-contract MCP catalog is audited under [`NOUS_MULTI_PROJECT_CONTINUITY.md`](D:/App/laragon/www/JS-Project/hermes/docs/architecture/NOUS_MULTI_PROJECT_CONTINUITY.md) §8 and may shrink; no knowledge work may preserve or add a facade without a live caller and acceptance. A second coding-CLI adapter is deferred until after lifecycle acceptance, Tauri, and the CLI detector.
- PostgreSQL owns committed authority; deterministic validation owns admissibility. A rejected transition never reaches PostgreSQL, and a failed transaction exposes no partial authority.

### 9.4 F0 hard gates

K0 source promotion cannot begin until the relevant gate is green:

1. **Evidence truth:** a registry row alone is not existence. Inspection and checkpoint resolution require the registered project, contained canonical pointer, present bytes, recomputed matching digest/byte count, and claim-appropriate freshness; project mismatch fails closed.
2. **Verified producer:** one transaction revalidates the source, registers/deduplicates the metadata-only pointer, and appends metadata-only `lifecycle:evidence:verified`. The existing filesystem `evidence.promote` MCP mode is not this producer.
3. **Identity:** lifecycle `projectId` and registered `projectSlug` remain distinct and explicit in every new contract/job. Worker code must not substitute slug for ID.
4. **Approval containment:** browser-task creation/action, executor-pool, and CDP mutations cannot derive authority from caller JSON, injected page instructions, or serialized worker input (`pmApproved: true` or caller-minted approval identity/scope/expiry). Selection capture may remain evidence-only, but it cannot auto-create a task. Unsupported mutation routes are disabled until they consume a server-owned scoped and expiring approval. Retained reads must remain project-contained and metadata-only; otherwise the unused HTTP surface is removed.
5. **Coding-CLI boundary:** Nous contains no provider/account/API-key/model discovery or routing surface. A coding CLI and its credentials/configuration remain host-owned; Nous exchanges only bounded protocol capsules/results and cannot forward or inspect CLI credentials.

### 9.5 Sprint R13-F0/K0 Definition of Done

**Goal:** establish a truthful, tested foundation for greenfield acceptance and verified existing-source events without adding knowledge storage, document distillation, semantic publication, or activation.

The sprint is done only when all applicable items are true:

- v1 discovery/knowledge contracts validate bounds, mappings, identities, provenance, forbidden sinks, corrections, and dispositions with stable errors;
- no host/MCP mutation is invented: K0 exposes pure validation/receipt construction for a later generated host procedure and proves raw conversation cannot enter its output;
- artifact inspection and checkpoint resolution fail closed for row-only, missing-byte, digest/size mismatch, containment escape, and wrong-project inputs;
- verified source promotion uses an explicit injected PostgreSQL client/pool, one transaction, event-envelope preflight, exact-retry idempotency, and rollback with no partial pointer/event;
- caller-supplied PM approval, caller-minted CDP approval, cross-project/raw-path legacy reads, and stored-key-to-caller-URL paths are disabled or replaced by already-existing server-owned authority; no backend auth is weakened;
- frontend project/session initialization and visible mutation surfaces use real backend contracts, stable bounded errors, and project binding; provider/model/account/gateway UI is deleted, while any retained worker surface describes only coding-CLI adapter capability/status and bounded lifecycle jobs;
- Storage, Artifacts, Graphify, Tasks, and Dashboard labels/data shapes state only what their APIs prove; Graphify remains structure-only, artifact views remain metadata-only, browser tasks are not called lifecycle tasks, and raw evidence links are not offered;
- each capsule records exact changed `file:line`, functions, before/after flow, RED/GREEN focused tests, acceptance evidence, and remaining ceiling;
- independent review leaves no confirmed Critical/Important issue;
- focused frontend and architecture suites, typecheck, build, full architecture tests, and final `git diff --check` pass;
- database acceptance runs only through the fresh throwaway local PostgreSQL harness with explicit `NOUS_ACCEPTANCE_DATABASE_URL`; developer/worker/hook database variables remain blank and are never aliased to it;
- zero new hooks/settings activation, schedulers, persistent services, Omni, semantic routing, merge, force-push, deploy, Docker, or GitHub Actions occurs; reviewed green slices are committed and pushed only to the working integration branch under §10.1.

### 9.6 Capsule dependency graph

```text
A  v1 contract + validator (pure; no DB)
B  evidence inspection truth + checkpoint resolution ───→ E verified promotion transaction
C  disable caller-asserted PM/executor mutation + unsafe executor HTTP reads
D  disable stored-key forwarding
L  disable caller-minted CDP mutation + unapproved browser-task creation

F  frontend identity/auth/error foundation
   ├─→ G truthful Tasks + Dashboard/alerts
   ├─→ H truthful Storage + Artifacts
   └─→ I Graphify structure-only + hide legacy primary surfaces

A + B + E ─→ J greenfield receipt + verified-source focused acceptance
C + D + L + F + G + H + I + J ─→ K integrated local acceptance and user-angle review
```

A–D, F, and L may be implemented in isolated worktrees/capsules; overlapping shared test hunks are merged semantically only after independent review. E waits for B. G–I wait for F. J waits for A/B/E. K is serial in the authoritative checkout. Transfer only reviewed diffs; worktrees, apply kits, raw probes, and intermediate reports never enter Git.

### 9.7 Explicitly deferred or rejected panel proposals

- Absence of K1–K4 code is expected post-MVP state, not a stable-baseline regression.
- K0 does not add knowledge tables, a coding-CLI semantic dispatch, an unjustified public MCP contract, a runtime probe, or SessionStart semantic work.
- Full native host proof remains F1 before activation, not a K0 blocker.
- The initial judge remains shadow-only; lack of current judge metrics does not circularly block L0.
- Existing invalidation should first gain a validated `knowledge` dependent kind in K3; a second dependency graph is added only if measured fan-out/rebuild needs it.
- An explicitly selected representative shadow corpus is used only in isolated fixtures and does not approve project domain meaning or become a runtime default.
- Runtime/service-active claims remain `unavailable` unless an actual bounded probe exists; filesystem/database inspection is not relabeled as runtime proof.

## 10. Non-negotiable safety and delivery constraints

- Do not mutate a developer or production database.
- Run migrations only against a fresh isolated PostgreSQL cluster.
- No raw prompts, transcripts, stdout, stderr, source bodies, secrets, coding-CLI raw output, or coding-CLI internal runtime details in PostgreSQL, lifecycle events, memory, canonical evidence, corpus rows, or Git.
- Coding-CLI output, memory, Graphify, Omni, confidence, and old PASS evidence cannot close acceptance.
- Nous never spawns Agent/Workflow or owns a model loop. The host produces dispatch receipts; Nous validates, registers, fences, ingests, and projects them.
- Project/domain/provider identities never appear as generic runtime or UI defaults. Trusted registration supplies project scope; fixed security invariants remain explicit and tested rather than configurable caller input.
- No GitHub Actions or Docker acceptance path.
- Never run `omni init`.
- `.claude/settings*.json` is user-owned and requires explicit activation instruction.
- Reviewed green slices are committed and pushed promptly to `fix/workspace-regressions`; this standing durability rule excludes local settings, secrets, runtime data, scratch, and unrelated files.
- No merge to `main`, force-push, deploy, persistent service, scheduler activation, or high-risk automation without explicit authorization.
- Never copy or install `node_modules` in isolated worktrees.
- Stage commits by reviewed file/hunk; never `git add -A`.
- Apply kits, worktrees, raw probes, and intermediate reports do not enter Git.

### 10.1 Mandatory checkpoint-wave execution

**Fan-out base rule:** use the full pushed integration SHA recorded in `.superpowers/sdd/progress.md`; never infer it from prose or a dirty working tree. Product source must not remain uncommitted between waves; reviewed green slices are committed and pushed promptly so independent lanes can consume them. Push to the working branch is a durability checkpoint, not merge, release, deployment, or acceptance.

Large roadmap phases execute as reviewed checkpoint waves:

```text
stable checkpoint commit
  → freeze shared contracts
  → fan out disjoint capsule worktrees from one base SHA
  → focused tests + independent review per capsule
  → serial semantic fan-in on the integration branch
  → convergence acceptance
  → next checkpoint commit
  → remove transferred/rejected worktrees
```

- The integration branch is the only program/status authority; worktrees produce bounded transfer commits.
- Every capsule declares `baseSha` (full 40-character SHA), owned write paths, frozen interfaces, `laneId`, `prerequisiteLaneIds`, `laneStatus`, `readOnly`, `claimsAcceptance`, dependencies, forbidden operations, typed outputs, RED/GREEN checks, and unique positive `integrationOrder`.
- Many writers may run in parallel only across disjoint scopes. Schema/migration order, event/state vocabulary, project authority, achievement/invalidation policy, central security, shared MCP/routes/types, package lock, and plan/PRD/DoD status each have one serial owner.
- The serial owner does not block independent lanes while updating plan/status. Frontend contract-first work, read-only audits, independent reviews, and disjoint backend implementations start from the same pushed checkpoint and proceed concurrently.
- Contract gaps return to the integration branch as explicit delta proposals; workers never patch the same shared contract independently.
- Integration is one capsule at a time with boundary tests. Conflict resolution follows authority and proven behavior, never automatic ours/theirs.
- After focused tests, independent review, and boundary checks, each green integration slice is committed and pushed promptly; it does not wait for unrelated capsules or the whole roadmap. The next capsule may use that pushed SHA when its own prerequisites are satisfied.
- A wave is incomplete until every capsule has an explicit integrated, rejected, or blocked disposition and every current-wave worktree has been inspected and removed.
- Capsules declare `laneId`, `prerequisiteLaneIds`, `laneStatus`, `readOnly`, and `claimsAcceptance`. Eligibility is decided from this DAG before any worktree exists: a human copies `knownLaneIds` from this plan into the wave's one JSON object; the validator parses that object, never this plan. An executable capsule's `prerequisiteLaneIds` must appear in `acceptedLanes` (lane ID + accepted status + evidence pointer), and every `acceptedLanes[].laneId` must belong to `knownLaneIds`. A `blocked-preparation` capsule is read-only, owns no paths, and cannot claim acceptance.
- After compaction, read `.superpowers/sdd/progress.md`, Git status/log, this plan, and current evidence before dispatching. The ledger is recovery metadata only, never project authority or PASS proof.

#### Execution control and compact recovery

- Latest explicit user correction/ratification controls direction and authorization. This plan controls lane order, dependencies, frozen contracts, and declared ceilings. Live repository bytes, Git ancestry, current tests, and guarded runtime proof determine implementation truth. The recovery ledger records only the current execution position. Subagent messages, task UI state, memory, Graphify, and scratch cannot promote status.
- Status is one of `open`, `blocked-preparation`, `implemented`, `reviewed`, `integrated`, `accepted`, `operator-gated`, or `released`. Partial work is a named sub-slice; it never promotes its parent lane implicitly.
- Retain only evidence required by this plan or a frozen contract: commit and scope, exact verification summary, independent review verdict and ceiling, guarded PostgreSQL proof for persistence, genuine-host proof for host claims, and required digest/byte-size identity. Review diffs, duplicated reports, raw command output, raw prompts/transcripts, temporary databases, tree dumps, probes, and failed attempts are disposable after their bounded receipt is extracted.
- After compaction, read `.superpowers/sdd/progress.md`, this plan, `git status --short`, `git log -1 --oneline` plus remote divergence, and only the evidence pointers named by the ledger. Before dispatch, downgrade any claim contradicted by Git or current evidence.
- Every active capsule record contains capsule/lane ID, full base SHA, branch/worktree, owned paths, prerequisites, status, transfer commit if any, review verdicts, exact check summary, ceiling, and next action. A report without verifiable commit/test/review data is incomplete.
- Direct user corrections that change direction are folded into this plan before affected work is dispatched, so chat never remains the only durable contract.

#### Two-level checklist and detail location

The master plan carries the cross-wave checklist; the active wave file carries executable detail. Do not duplicate capsule details in chat or product documents.

**Master checklist (this file):**

- [x] P0/P0.5 gateway deletion and dead-history cleanup
- [x] G1.5 acceptance-harness honesty
- [x] G2 live PostgreSQL submission/fencing proof
- [x] F0/K0 trustworthy-source foundation
- [x] F1 native-host proof within its recorded ceiling
- [~] W/E1 reviewed slices through `e3fc322`; parent acceptance open at remaining W recovery and E1 correction/tombstone/retention criteria
- [~] O0 orientation worker + genuine SessionStart consumption (`fec2d06`); full context compiler remains open
- [~] D0 adaptive website shell through `788fb94`; per-item context, trusted host dispatch, CDP interaction, and website acceptance remain open
- [~] E5 traversal/quarantine/watermark slice through `ded2026`; parent acceptance open at the recorded ceilings
- [ ] E1 closure
- [ ] E2 claim anchors
- [ ] E3 evidence authority
- [ ] E4 confidentiality/disclosure
- [ ] D decision authority completion
- [ ] E5 parent closure (integrated traversal/quarantine/watermark slice does not close remaining criteria)
- [ ] K1 eligibility/jobs
- [ ] K2 semantic capsule/review
- [ ] K3 canonical knowledge lifecycle
- [ ] K4 resolver/consumers
- [ ] CC deterministic context compiler
- [ ] CACHE compiled-context cache
- [ ] D8 Graphify acceptance closure
- [ ] D0 website acceptance
- [ ] D1 Tauri shell
- [ ] D2 CLI detector
- [ ] P1 second host
- [ ] R0 release closure

`[x]` means the named lane/ceiling is accepted, `[~]` means an integrated partial slice with explicit remaining work, and `[ ]` means open. The detailed checklist for the currently executing wave lives at `.superpowers/sdd/waves/<full-base-sha>/wave.md`; each capsule entry owns its paths, RED/GREEN/integration checks, review state, commit, evidence pointer, and next action. `.superpowers/sdd/progress.md` is the compact snapshot linking this master checklist to that active detail. The control room may project these statuses but never define them.

Full operating law: `docs/superpowers/specs/2026-08-21-checkpoint-wave-execution-design.md`.

## 11. Reading authority

On conflict:

```text
latest explicit user decision
  > canonical truth model and fixed ownership boundaries in this plan
  > current live code and fresh evidence
  > current lane order
  > achieved-history prose
```

Do not execute old imperative-looking paragraphs from achieved history or historical worktree copies. Surface contradictions against the ratified §9 contract and update this active plan before implementation.
