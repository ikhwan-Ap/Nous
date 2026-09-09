# Nous — Multi-Project Continuity

- **Status:** Ratified product/architecture boundary; implementation and integrated acceptance pending
- **Updated:** 2026-08-20
- **Owner:** Nous lifecycle core and reference-host integration
- **Depends on:** `NOUS_LIVING_PRD.md`, lifecycle contract, registered project roots, PostgreSQL event/projection authority
- **Inputs:** Registered project roots, session folders, transition intents, lifecycle events, project-scoped authority records
- **Outputs:** Trusted session-to-project bindings, project-scoped resume contexts, pause/verified checkpoints, isolation guarantees, notification projections
- **Authority:** PostgreSQL event and projection ledger; CWD/folder is discovery-only
- **Failure behavior:** Ambiguous/conflicting bindings fail closed; uncommitted transitions yield no durable authority; worker/recovery errors isolate to affected projects; outage degrades non-critically without blocking host
- **Acceptance:** Two-project isolated PostgreSQL verification covering auto-discovery, generation-bound sessions, zero leakage, fair one-shot worker scheduling, outage catch-up, and progress distinction
- **Non-goals:** No global/process-wide project switch; no cross-project authority/decision inheritance; no raw conversation retention; no hook-spawned processes; no mandatory daemons or schedulers

---

## 1. Outcome

A person can start fresh or continue from a checkpoint in any registered project without mixing authority, memory, evidence, graph state, jobs, or cached context between projects.

```text
registered folder
  → unambiguous project discovery or explicit selection
  → one session binding generation for one active project
  → fresh orientation OR checkpoint revalidation
  → normal lifecycle
  → project-scoped event/projection/checkpoint/next action
```

Fresh start and Resume are equal entry modes. Missing, stale, blocked, or rejected checkpoints never prevent fresh orientation.

## 2. Identity and discovery

- `projectId` is the stable internal identity for relations and authority-bearing records.
- `projectSlug` is the unique human-readable workspace/path name, stable by default and explicitly renameable.
- `displayName` is a mutable UI label.
- A registered root discovers and contains a project; path/CWD is not project identity or authority.
- One project has one primary root and may have explicit supporting roots with bounded permissions.
- A monorepo may contain multiple projects. The most-specific unambiguous registered root auto-binds; unknown or ambiguous folders require user selection.

## 3. Binding and switching

One host session has one active project binding generation, and one capsule belongs to one project. Caller-supplied project values assert the trusted binding; they cannot switch it.

The trusted binding is `sessionId → projectId + rootId + bindingGeneration + bindingSource + boundAt`. It is lifecycle state, not chat memory. MCP project arguments, where retained, assert equality with the trusted binding; they cannot select another project. Every project-scoped response includes bounded project identity so the host can detect mismatch.

Changing CWD does not silently change authority:

- movement within the primary or permitted supporting roots keeps the active project;
- movement into an unrelated registered project creates a project-switch candidate;
- supporting-root access obeys its declared read/write scope and never imports that root's independent project authority;
- unknown or conflicting paths fail closed and request an explicit choice.

Project switch behavior is fixed:

```text
switch requested
  → validate target registration, active state, and root containment
  → running capsule/subagent exists: reject switch until complete/cancelled
     or continue that work in its original dedicated session
  → open task but no execution running: create bounded pause/checkpoint automatically
  → publish old project's current resume state
  → close old binding generation
  → invalidate all session-local retrieval, Graphify, memory, evidence-selection,
     mission, and bounded compiled caches from the old project
  → create a new target-project binding generation
  → compile a fresh bounded target-project orientation
```

Automatic pause/checkpoint is not achievement, acceptance, or task completion (`maySupportPass: false`). A worker, hook, MCP call, result, or cache carrying the old project or binding generation is rejected after the switch. For MVP, parallel work across projects uses separate host sessions; no single capsule or subagent spans projects.

## 4. Domain growth and cross-project learning

Nous core hardcodes only universal safety and lifecycle laws. Project vocabulary, roles, workflows, architecture, and acceptance meaning must not become global regexes or static semantic profiles.

Unknown domain meaning starts bounded discovery in Claude Code. Typed candidates become current project knowledge only after local user ratification or accepted authoritative evidence.

Knowledge and decisions from another authorized project are discussion suggestions only. They are never inherited facts, defaults, approvals, decisions, or acceptance proof. `reference`, `adopt`, and `adapt` create a new local proposal with source provenance; final authority remains local:

```text
active-project question
  → explicit permitted precedent search
  → bounded candidate from another project with provenance and version
  → compare local outcome, assumptions, constraints, risks, and acceptance
  → discuss with the user
  → reject, defer, reference, adopt, or adapt as a proposal
  → if accepted, create a new active-project knowledge/decision record
     with local wording, local authority, local evidence obligations,
     and provenance to the source project
```

## 5. Project-scoped subsystems

Every plan, task, event, decision, evidence pointer, Graphify publication, knowledge record, memory record, checkpoint, resume, notification, job, lease, cursor, and token/cache identity carries `projectId`.

- **Memory:** contains bounded continuity from meaningful transitions, never raw conversation, project knowledge, or PASS proof.
- **Graphify:** contains replaceable project source structure, never semantic or acceptance authority.
- **Evidence:** must match the project and registered root and be re-inspected for bytes, digest, size, and freshness.
- **Workers:** may process several projects per one-shot invocation, but each lease, batch, transaction, cursor, and failure remains project-scoped.
- **Cross-project learning:** reads published knowledge/ratified decisions through explicit bounded precedent mode; it never reads another project's raw memory.
- **Typed knowledge:** uses project/context-scoped stable identities and closed universal shapes; LLM-assisted taxonomy, aliases, decomposition, and semantic matching remain proposals until applicable local review. Similarity never merges or grants authority.
- **Freshness:** separately tracks source, authority, implementation alignment, and terminology. Current code can expose drift but cannot overwrite normative project intent.
- **Deterministic context compilation:** selects exact same-project dependencies for `orientation`, `task`, or bounded `expansion`. Project switch changes the binding generation, rejects old compiled context/cache entries, and compiles fresh orientation.

## 6. Workspace layout, bootstrap, and storage boundary

`nous-workspace` is a human-readable project control bundle and navigation surface. It is not a second lifecycle database, knowledge store, evidence repository, Graphify store, raw-output archive, or authority override. Existing canonical project documents remain where the project owns them; the workspace points to them instead of copying or moving them.

```text
canonical document bodies      → existing repository paths or approved workspace documents
lifecycle/knowledge authority  → PostgreSQL
immutable evidence bytes       → project runtime/evidence
replaceable graph bodies       → project runtime/graphify
pending/quarantine/staging/cache → project runtime by disposition class
human-readable navigation and bounded generated views → nous-workspace
```

Bootstrap is lazy and minimal. Registration creates only `projects/<projectSlug>/nous-workspace/README.md` and `INDEX.md` when a project-owned control bundle is required. Product, architecture, plan, decision, report, continuity, view, and runtime directories are created only by a current accepted use case; empty scaffolding for future features is forbidden. Existing projects are not reorganized to match a Nous layout.

Document ownership follows one-canonical-body law:

```text
approved canonical document already exists
  → register/inspect its contained relative pointer and show an index link
no canonical body exists and the project chooses the workspace location
  → create it once in the appropriate approved workspace document area
canonical location changes
  → explicit pointer/version transition; never leave two current authorities
```

Generated readable views such as current state, bounded knowledge/evidence indexes, and open questions are replaceable projections. Every generated view declares that it is non-authoritative plus its project identity, source state/projection digest, schema/renderer version, freshness, and generation time. A missing view is rebuildable; a digest mismatch makes it stale; editing a view cannot complete a task, publish knowledge, promote evidence, ratify a decision, create a checkpoint, or establish PASS.

Evidence and runtime material are behaviorally separated under project runtime:

- `runtime/evidence/`: reference-safe immutable canonical/derived bodies
- `runtime/graphify/`: staging/cache plus immutable publications and canonical pointer
- `runtime/pending-registration/`: bounded non-authoritative outage manifests
- `runtime/quarantine/`: bounded disposition; prohibited bodies proceed to destruction
- `runtime/staging/`: operation-scoped short-lived intermediates
- `runtime/cache/`: fully disposable replaceable data

Only canonical final reports that have a real caller/reference remain under a project report surface. Reports point to evidence/criterion identities, digests, states, and freshness instead of embedding raw output. Drafts, probes, prompts, intermediate reports, duplicate copies, and transient outputs remain staged and are deleted after disposition.

## 7. PostgreSQL outage, pending artifacts, and recovery

PostgreSQL is the only lifecycle authority. Hooks degrade without blocking the host. Results and authority transitions remain uncommitted upon DB failure. Bounded artifacts may retain a metadata-only `pending_registration` manifest outside PostgreSQL, but remain non-authoritative.

A one-shot recovery lane processes fair bounded project batches after health returns:

```text
operation reaches PostgreSQL boundary
  → bounded pool acquisition + statement/transaction timeout
  → transient connection/serialization failure: capped retry with jitter
  → overload/pool exhaustion: reject/defer; never open unbounded connections
  → artifact/document registration still unavailable:
       write or retain one bounded project-scoped pending manifest
       keyed by stable operation identity and content digest
  → authority-bearing decision/approval/result unavailable:
       return not_committed; never claim durable acceptance
  → PostgreSQL health restored
  → one-shot recovery lane leases a bounded batch
  → revalidate current project, binding/capsule generation, pointer containment,
     bytes, digest, size, freshness, dependencies, and authority
  → submit in short idempotent transactions
  → success/deduped: mark manifest reconciled and apply retention
  → stale/conflict/permanent validation error: quarantine for explicit review
  → continue later batches; do not create a reconnect thundering herd
```

Start with bounded `pg.Pool`, timeouts, short transactions, and capped jittered retries. Evaluate PgBouncer only after measured connection pressure. Add partitioning/concurrency/distributed workers only after measured bottlenecks.

## 8. MCP and worker scheduling restraint

The current 13 MCP contracts are an audit baseline, not a product target. Keep a function only when it has a live caller/outcome, correct owner, unique responsibility, no domain hardcode, trusted project isolation, and tested bounds/failure semantics. Otherwise merge, move, delete, or defer it. No fixed contract count is sacred.

Worker lanes face the same test. Normal operation is one deterministic one-shot invocation using fair round-robin across active projects:

```text
one-shot worker invocation
  → query bounded eligible project/job identities
  → fair round-robin by project
  → acquire projectId + lane lease
  → revalidate project active state, generation, dependencies, and input identity
  → process a bounded project batch in short transactions
  → advance only that project's cursor/consumption state
  → release lease
  → continue until per-project or total-run cap
  → exit
```

`--project` is diagnostic/acceptance filtering, not required normal operation. Nous owns no persistent daemon or scheduler.

## 9. Continuity checkpoints and knowledge linkage

Nous has no generic AI/conversation memory. Memory is narrowed to project-scoped continuity checkpoints created only at explicit resumable lifecycle boundaries:

- `pause`: explicit pause, controlled host stop, or project switch with open non-running work;
- `verified_milestone`: bookmark created from a current verified milestone transition;
- `achieved`: bookmark created atomically with an achieved transition.

Every class declares `maySupportPass: false`. A checkpoint points to evidence/achievement authority but is never proof by itself.

Checkpoints and project knowledge link via immutable references, not duplicated bodies:

```text
checkpoint
  → projectId
  → plan/task identity + generation
  → knowledgeId + knowledgeVersion/sourceDigest references
  → decision/blocker/evidence references
  → state/authority/evidence/dependency digests
  → next safe action identity
```

On Resume, the compiler resolves knowledge identities against current authority: unchanged references contribute context; superseded/stale/missing references invalidate the affected checkpoint dependency and force orientation/discussion.

Checkpoint retention keeps the latest current pause, referenced verified/achieved checkpoints, and authority/evidence lineage. Unreferenced superseded pauses expire after a bounded retention window and reference scan.

## 10. Progress board, notification projection, and continuation UX

The target control room is Tauri, with a collaborator-owned website preview.
Both display bounded PostgreSQL-backed projections for:

- plan/task progress, pending, running, deferred, blocked, failed, and rejected state;
- stale/conflict/unavailable warnings and discussion-required proposals;
- pause/verified checkpoints and next safe action;
- worker/recovery health and notification inbox.

Progress is descriptive lifecycle state, never proof by percentage. Task completion, verified criteria, plan achievement, and checkpoint class are displayed separately.

Desktop Resume sends bounded canonical identity through window-scoped IPC to the Rust H0 host. The trusted lifecycle service resolves admission and current context; Rust selects the verified installed CLI/root and any previously correlated native-session mapping. The renderer cannot supply arbitrary argv, paths, environment or native handle. Hooks never spawn processes; they deliver prepared context and bounded facts. A missing native session does not prevent an explicitly chosen fresh continuation from current Nous context.

Claude Code revalidates repository, plan/task, decisions, blockers, evidence, and state digest before continuing. A stale checkpoint opens orientation/discussion instead of auto-execution.

PostgreSQL stores events, projection rows, `dueAt`/expiry metadata, leases, cursors, and inbox state, but does not schedule time:

| Runtime condition | How state becomes current |
|---|---|
| Claude Code active after a committed transition | Host may invoke one-shot worker after operation; hook only records bounded observations |
| Website active | Website pulls projections and may invoke an approved one-shot refresh command, then pulls again |
| Host and Website closed, no scheduler | State remains safely durable; background projection and exact-time notifications are unavailable |
| Background/offline freshness required | Explicit OS/host scheduler invokes the same one-shot worker command; Nous contains no daemon |

Notifications are derived UX projections, not lifecycle authority. Tauri/Rust host implementation follows the documentation/contract checkpoint; website UI acceptance proceeds separately and converges with desktop acceptance before release.

## 11. Acceptance

Use at least two isolated registered projects and prove:

1. unambiguous folders auto-bind and ambiguous/unknown folders ask;
2. session/capsule/result generations cannot cross projects;
3. memory, evidence, graph, jobs, checkpoints, notifications, and caches never leak;
4. cross-project precedent is labelled discussion-only and cannot close local authority;
5. open-task switch creates a non-PASS pause checkpoint; running work blocks switching;
6. fresh start works with no checkpoint and with a stale checkpoint present;
7. Resume revalidates current state before compiling a capsule;
8. one-shot multi-project processing is fair and transactionally isolated;
9. outage/recovery catch-up equals uninterrupted projection;
10. website progress distinguishes activity from verification/achievement.

## 12. Non-goals

- No domain vocabulary hardcoded in Nous core.
- No merged global project authority, memory, latest plan, or next action.
- No automatic inheritance of another project's decisions.
- No raw document, prompt, transcript, source, or command output in PostgreSQL projections.
- No hook-spawned worker or Claude Code process.
- No mandatory resident scheduler, PgBouncer, second coding CLI, or distributed queue for the initial lifecycle flow. Tauri is the approved operator host, not a new lifecycle authority or background scheduler.
