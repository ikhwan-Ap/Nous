# Nous — Living Architecture

Status: living reference, matches `NOUS_LIVING_PRD.md` v0.7 and `NOUS_DEFINITION_OF_DONE.md` v0.7. Canonical detail specifications:
- Multi-project continuity, workspace boundaries, outage, and worker scheduling: [`NOUS_MULTI_PROJECT_CONTINUITY.md`](./NOUS_MULTI_PROJECT_CONTINUITY.md)
- Evidence deduplication, claim anchors, authority, confidentiality, invalidation, and supersession: [`NOUS_EVIDENCE_SPEC.md`](./NOUS_EVIDENCE_SPEC.md)
- Multi-project mission interpretation, typed knowledge identity/granularity/freshness, and decision authority: [`NOUS_KNOWLEDGE_AND_DECISIONS_SPEC.md`](./NOUS_KNOWLEDGE_AND_DECISIONS_SPEC.md)
- Deterministic context compiler, L1/L2 compiled-context cache, and Graphify structural integration: [`NOUS_CONTEXT_AND_CACHE_SPEC.md`](./NOUS_CONTEXT_AND_CACHE_SPEC.md)

## Thesis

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
  │     Current lanes (exact `lifecycle-worker` set):
  │     projection    → lifecycle_projection_state (plans, tasks, main-resume)
  │     invalidation  → decision_authority_store (supersedes, never deletes)
  │     workspace_projection → retryable workspace repair (not DB authority)
  │     milestone     → memory_records via transition key
  │     retention     → soft-deletes expired payloads; preserves authority/evidence
  │     payload_janitor → expires disposable artifact payloads
  │     graphify_schedule   → prepared fingerprint/digest receipt
  │     graphify_publication → publish bundle, reconcile annotations, advance cursor
  │     orientation_projection → bounded file projection for adapter startup delivery
  │     main_resume   → current bounded resume slice published to projection
  │     Achievement is not a worker lane: atomic core exists; trusted candidate producer still blocked.
  │
  │     Target lanes pending implementation/acceptance:
  │     evidence publication/recovery → immutable bodies + metadata authority
  │     knowledge reconciliation      → typed project knowledge + drift
  │     context compilation/cache     → orientation/task/expansion capsules
  │
  ├─► Orchestration flow:
  │     plan → orchestration_submissions (active lease, generation fence, row-locked)
  │     [target, pending] task capsules (frozen, scope-bound, dependency-fingerprinted) → host dispatch
  │     submit_result (validates against active plan + generation + lease epoch)
  │
  └─► Agents query current state through 12-contract neutral MCP surface
```

## Ownership

| Layer | Owns | Must not own |
|---|---|---|
| Selected coding harness | Native model/tool loop, credentials, permissions, process behavior, and private runtime state | Nous persistence, orchestration identity, or lifecycle policy |
| Harness adapter/local host | Registered launch semantics, capability translation, bounded event/result transport, native-handle mapping | A second model/tool loop or lifecycle authority |
| Lifecycle core (`lib/lifecycle/`) | Contracts, validation, identity, authority, safety, freshness | Host-specific execution |
| PostgreSQL | Immutable events and authoritative operational projections | Raw prompts, transcripts, stdout/stderr, source bodies, secrets |
| One-shot worker CLI (`cli/lifecycle-worker.ts`, `lib/lifecycle/*-worker.ts`) | Run selected bounded projection, invalidation, workspace_projection, milestone, retention, janitor, Graphify schedule/publication, orientation-projection, main-resume, evidence-publication, and evidence-recovery lanes once; atomic achievement core is not a lane and is not yet fed by a trusted candidate producer | Repetition, scheduling, PM authority, evidence binding admission, supplying source bytes for evidence recovery, full context compilation, or unconstrained autonomous work |
| Evidence layer | Resolvable immutable artifacts under `runtime/evidence/` plus bounded PostgreSQL identity, claim, digest, receipt, lineage, and retention metadata | Lifecycle authority, unrestricted raw output, or self-verification |
| Project knowledge (target; implementation pending) | Typed project-scoped concepts/assertions, provenance, freshness facets, correction/supersession, and reviewed taxonomy | Decisions, implementation truth, conversation memory, or global domain vocabulary |
| Memory (`lib/persistence/memory-hybrid.ts`) | Bounded continuity and provenance-bound checkpoints | Project knowledge or current PASS proof |
| Graphify (`lib/integrations/graphify.ts`) | Replaceable source structure and freshness | Decisions, memory, or acceptance proof |
| Omni (`lib/integrations/omni-*.ts`) | Historical default-off experiment pending safe cleanup | Target token saver, production dependency, or lifecycle authority |
| Browser (`lib/browser/`) | Playwright CDP mechanics, evidence capture | Lifecycle authority or an automatic MCP entitlement |
| Local website | First projected-state orchestration workspace and bounded Continue intent | Direct database mutation, arbitrary process launch, or second authority |
| Tauri shell (later) | Optional packaging of the accepted website experience | First orchestration-workspace dependency or second backend authority |

## PostgreSQL topology

- PostgreSQL is the **only** Nous lifecycle persistence authority. No SQLite, file, or foreign store competes.
- Three deliberately non-interchangeable connection strings in `.env.example`:
  - `NOUS_DATABASE_URL` — developer/server DB (events, projection, memory, artifacts). Shared pool via `pg` (`lib/events/store.ts`, `lib/persistence/executor-persistence-internal.ts`).
  - `NOUS_WORKER_DATABASE_URL` — mandatory explicit for `npm run nous:worker`. Workers **never** fall back to the developer URL. Fail-closed: absent = refused start.
  - `NOUS_HOOK_DATABASE_URL` — activation-gated. Hooks **never** read developer or worker DBs. Absent = hook delivery degrades silently, zero side effect on host.
- The only retained SQLite appearance is non-authoritative: Omni shadow scratch databases are ephemeral/internal; Nous never queries them, and only validated metadata reaches PostgreSQL.

## Current MCP audit baseline

The runtime currently exposes 12 logical contracts from `architecture/src/mcp/facades/catalog.ts`; this is current implementation fact, not a sacred product count. Each tool and mode must survive a live-caller, correct-owner, non-duplication, no-domain-hardcode, project-isolation, and acceptance audit. Unsupported compatibility-only or hypothetical surfaces are removed/merged/moved rather than preserved. Legacy catalogs remain non-selectable.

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

Caller arguments **cannot** select trust, audience, or approval. Trusted startup selects only the neutral audience catalog.

## Orchestrate: validation-only

The `orchestrate` facade (`lib/orchestration/plan-provider.ts`) validates a host-supplied plan against `validateOrchestrationPlan`: task DAG (no cycles, up to 100 tasks, declared capabilities), isolation mode (`none` or `worktree`, host-owned), review policy, stop conditions. It returns the validated, deep-copied plan. The host owns execution; Nous validates structure.

`submit_result` (`lib/orchestration/submit-result.ts`) receives bounded structured results, validates against the active plan plus generation and coordinator lease epoch, rejects stale, duplicate, or unknown-task results, and appends idempotent lifecycle events (`lifecycle:task:updated`). Deterministic capsule identity is not checked here; the deleted task-capsule builder stays absent.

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
| Stale generation or lease | `submit_result` and achievement reject with explicit error codes. Capsule-identity rejection remains pending. |
| Exact retry | Idempotency keys make retries inert (`ON CONFLICT DO NOTHING`). Changed-input retry on same key returns `idempotency_conflict`. |
| MCP tool error | Return tool error; no autonomous fallback execution. |

## Omni: historical experiment, not target architecture

The existing Omni files and metadata-only v0.7.4 corpus are retained only as accepted experiment history pending a safe cleanup audit. No production behavior, token/context saving, hook, MCP function, worker authority, or acceptance depends on Omni. New integration or activation is forbidden. Cleanup may remove obsolete runtime code and current-facing claims without rewriting historical evidence.

## CDP: optional stable-MVP adapter

Playwright-based CDP is confined to `architecture/src/lib/browser/` (`engine.ts`, `store.ts`, `evidence.ts`, `url-policy.ts`) and is never the default runtime. Stable MVP accepts only controlled disposable browser provenance, explicit real target IDs, session/target/origin-bound scoped approval with expiry, per-target mutation locking, cancellation, post-redirect origin validation, and digest-only evidence; it never attaches implicitly to the first or an arbitrary user tab and never persists raw page text, DOM, storage, or screenshots. Browser capabilities remain an optional host-native adapter rather than a second lifecycle authority or an automatically entitled public MCP contract. Stable MVP deliberately supports one server-owned disposable target per session: a temp profile and loopback debug port are created server-side, Playwright's page is matched to the exact CDP target ID, mutations require scoped expiring origin-bound approval, evidence is digest-only, and cancellation closes the owned context and removes the profile. The React direct-control panel remains fail-closed; browser task status is separately visible. Rich multi-target recovery and the Tauri control-room experience remain post-stable.

## Local orchestration workspace first; Tauri later

The existing local React website is the first orchestration-workspace target. The v14 base and adaptive workspace modes are integrated at `381da04` with acceptance still open; they use projected work/evidence/structure data and keep unavailable execution controls closed. Current accepted continuation is the published main-resume summary: a deterministic worker derives and publishes a bounded capsule, projection stores it, and the Claude reference adapter delivers that digest-bound summary through SessionStart. Generic adapter launch, live input, native resume, cancellation, canonical-to-native handle mapping, worker health, and notifications remain H0 work. Hooks never start harnesses.

Fresh start remains available with no usable checkpoint. On Continue, the selected harness revalidates repository, authority, blockers, evidence, and state digest. A live process may continue over its adapter channel; otherwise native resume is optional and Nous may start a new run from bounded continuation state. Tauri later packages the proven website and adapter contract; it is not the first workspace dependency and never becomes a second authority.

## Graphify: code structure only

Graphify (`architecture/src/lib/integrations/graphify.ts`, `@sentropic/graphify@0.15.0` pinned exactly as devDependency) produces replaceable code-structure graphs. Annotation persistence, `graphify_schedule` prepare, `graphify_publication` reconcile, and digest-bound hint reads exist with unit tests; isolated PostgreSQL covers publication/reconciliation. That is implemented/tested code, not a closed release/acceptance gate. Do not use master-plan lane IDs as Graphify slice names. Polyglot-profile acceptance and remaining D8 proof (including capsule consumption of digest-bound hints after the deleted task-capsule builder, plus native/integrated host proof) remain open. Published annotations yield bounded node/path/digest hints only — never the raw graph body — and Nous never builds a task capsule from them. `mayTreatAsPassProof` is always `false`. Missing or stale graphs degrade structure hints without blocking live `repo_*` verification.

## Main resume today; deterministic context compiler target

The current deterministic worker (`architecture/src/lib/lifecycle/main-resume-worker.ts`) derives bounded resume input from projected authority: active plan/task, blockers, active decisions (max 3), latest checkpoint, freshness warnings, and next safe action. The renderer (`architecture/src/lib/context/resume-renderer.ts`) produces a capped capsule (1500 tokens max) with priority-aware shrink, secret redaction before text and digest, and a once-per-digest claim guard (256 digests/scope, bounded scope count). Publication (`architecture/src/lib/lifecycle/main-resume-publication.ts`) binds project, rendered digest, source-state digest, and renderer version (`8`). Delivery is tracked in `main_resume_deliveries` for exactly-once per `(project, session, digest)`.

This is the accepted current slice, not the complete target compiler. The target remains pending implementation and adds three deterministic purposes—small `orientation`, frozen `task`, and capped on-demand `expansion`—selected from exact project/task/checkpoint identities and typed dependencies. It preserves decision, normative/descriptive knowledge, evidence, implementation observation, Graphify hint, and continuity labels rather than flattening them. Mandatory project/task/acceptance/blocker/scope/conflict context never silently truncates; overflow fails closed and requires task split or explicit continuation. Live repository/runtime/compiler/tests remain final for current-code claims.

Compiled results are rebuildable projections. The target cache is L1 bounded in-process LRU/promise deduplication plus L2 bounded PostgreSQL compiled payload keyed by lowercase SHA-256 over project, binding generation, purpose, task/checkpoint/capsule, exact selected identities/versions/digests, source-state digest, compiler/renderer/schema versions, and limits profile. Any dependency/generation/version change misses naturally. Cache is never authority, cannot survive an authority outage as executable context, and has no Redis, filesystem payload cache, provider/model tokenizer, or Omni dependency.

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
- Disposable PG: `scripts/acceptance/local-pg.ts` — loopback port 55433, creates and destroys a temp data directory.
- Suites (18 total, reported with provenance, never flattened): 11 PostgreSQL (artifact-promotion, orchestration-submissions, main-resume-delivery, Graphify publication/reconciliation, browser-task concurrency, orientation-projection, artifact-expiry-scope, artifact-version-lineage, artifact-run-receipt, decision-invalidation-visibility, ledger-worker-visibility) + 7 logic (memory-hybrid, lifecycle-event-persistence, orchestration-submissions, host-event-projector, decision-invalidation-worker, lifecycle-achievement, milestone-worker). PostgreSQL counts never include logic suites.
- Full: canonical `npm test` package script runs the maintained architecture guards/tests (and any frontend suites owned by that package script); the real-PG acceptance harness remains separate. Do not claim frontend discovery before #327 finishes.
- No GitHub Actions or Docker acceptance is required; verification completes locally before push.
