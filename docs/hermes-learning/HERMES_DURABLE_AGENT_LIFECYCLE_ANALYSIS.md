# Hermes Durable Agent Lifecycle Analysis

**Date:** 2026-08-13  
**Status:** ANALYSIS + IMPROVEMENT BACKLOG — non-normative; runtime/schema changes require a separate approved design and execution plan  
**Scope:** Hermes framework only; Claude Code is the first reference host; Omni is included in the Hermes MVP as a bounded token/noise-saving adapter  
**Posture:** Host-agnostic parasite/sidecar, not an agent operating system  

---

## 0. Purpose

This document preserves the current architecture discussion as one coherent target before more runtime work is added. It answers:

1. What is the smallest **complete** Hermes MVP rather than a collection of half-connected primitives?
2. Where do Claude Code hooks, native subagents, worktrees, Composer, Nous Workspace, Graphify, durable memory, events, workers, MCP, and Omni belong?
3. How does a ratified plan become tasks, evidence, achieved state, and durable memory **without requiring the PM to promote every memory manually**?
4. Which of the current MCP capabilities remain public, move behind hooks/workers/core, merge, become host-native, or are removed?
5. Where may an LLM help, and where must routing, authority, state, and verification remain deterministic?

This is an analysis and improvement backlog, not permission to activate autonomous execution, migrate stores, install Omni, rewrite Claude Code configuration, restore removed tools, or change PM gates.

---

## 1. Executive Position

Hermes should not duplicate the host that already owns the agent loop. It should attach to capable hosts and provide durable lifecycle services:

```text
Host executes.
Hooks observe.
Omni distills bounded noisy output.
Nous retains work artifacts and evidence.
Graphify maps source structure.
Hermes projects operational state and durable decisions.
Composer plans collaboration and judges results.
Memory preserves continuity and achieved checkpoints.
MCP exposes a thin control/query plane.
Live source verification remains mandatory.
```

The first complete reference integration is **Claude Code** because it already supplies native agents/workflows, model selection, permissions, cancellation, and worktree isolation. Hermes Composer specifies roles, dependency order, review, and synthesis; Claude Code performs execution.

Omni is part of the MVP only as a bounded and measurable **token/noise-saving leaf adapter**. It is not a second host, orchestrator, source graph, or durable memory authority.

---

## 2. Existing Primitives — Reuse Before Building

Hermes already contains much of the required substrate. The primary gap is lifecycle integration, not absence of components.

| Capability | Existing authority | Current useful invariant | Gap to complete lifecycle |
|---|---|---|---|
| Immutable events | `architecture/src/event-types.ts`, `architecture/src/lib/events/store.ts`, `architecture/docs/hermes/03_EVENT_MODEL.md` | Idempotency, causation/correlation, generation guard, append-first model | Host lifecycle coverage and durable worker-driven projections are not unified end-to-end |
| Derived state | `architecture/docs/hermes/04_STATE_MODEL.md`, `canonical_states` | Hot/canonical/analytical separation and degraded mode | Plan/task/acceptance/agent-run projections need one lifecycle contract |
| Nous Workspace | `AGENTS.md` §15, `projects/<slug>/nous-workspace/` and `runtime/evidence/` | Plans before work, achieved directory, local artifacts/evidence, context snapshots | State movement and checkpoint creation are still agent/manual conventions rather than one projector |
| Durable memory | `architecture/src/lib/persistence/memory-hybrid.ts` | Continuity only, evidence-pointer checkpoints, no live PASS claims | Achieved plan/task state should automatically create verified checkpoints; supersession/invalidation is incomplete |
| Context freeze | `architecture/src/lib/context/context-lock.ts` | Intent/pack digest, disk snapshot, no mid-run rebuild, honest degraded flags | Resume verifies snapshot bytes but not current HEAD, file fingerprints, authority version, and evidence dependencies |
| Graphify | `architecture/src/lib/integrations/graphify.ts` | Source structure only, `mayTreatAsPassProof=false`, no auto-memory writes | Decision/task/evidence records need stable references to source nodes without merging the two graphs |
| Artifact lifecycle | `architecture/src/lib/persistence/artifact-lifecycle.ts` and registry | Generated/promoted/released/archived/expired lifecycle | Nous artifacts and achieved checkpoints need one explicit pointer/provenance contract |
| Composer/executor | `architecture/src/lib/composer/`, persistence dispatch and worker contracts | Multi-role analysis, judge/consolidation, async jobs | Composer currently overlaps host execution concepts; reference flow should prefer native Claude Code agents/worktrees |
| MCP adapters | `architecture/src/mcp/`, `mcp-server.ts` | Existing query/action access to core | Public surface is still much larger than the intended target and includes soft-deprecated control layers |
| Hooks | `architecture/src/lib/commands/hooks.ts`, `hook-builtins.ts` | Pre/post/session and memory/event hooks | Hooks must become fast sensors with durable delivery, not places for graph or LLM-heavy work |

### 2.1 Verified current MCP inventory

At this analysis point, `architecture/src/mcp/tool-schemas.ts` statically registers **74** tools. The soft-deprecated set contains **23**, leaving **51** registered non-soft-deprecated tools. Therefore, “22 tools” is a target surface, not the verified current runtime state.

No tool may be declared removed merely because it is hidden from a happy path. Every historical capability needs an explicit disposition and replacement path.

---

## 3. Hermes MVP — Closed Definition of Done

Hermes MVP is not achieved until every required capability below works together end-to-end. Deferred capabilities are explicitly outside the milestone rather than hidden gaps.

### 3.1 Required end-to-end capabilities

1. **Claude Code reference adapter**
   - captures supported lifecycle events without taking over native permissions;
   - uses Claude Code native Agent/Workflow and worktree ownership;
   - can pause/resume without losing task identity.
2. **Hooks → durable event ledger**
   - host events append idempotently and quickly;
   - heavy processing never blocks the hook path;
   - secrets and disallowed raw content are rejected/redacted before durable storage.
3. **Plan/task/acceptance projection**
   - a ratified plan creates versioned requirements, tasks, dependencies, constraints, and acceptance criteria;
   - event projection computes active, blocked, verified, achieved, stale, and superseded state.
4. **Nous Workspace lifecycle**
   - every task owns a workspace and evidence pointers;
   - intermediate outputs are retained/expired by policy;
   - final reports and official evidence remain resolvable.
5. **Graphify source linking**
   - tasks/evidence may reference source nodes and edges;
   - Graphify remains a structure hint, never a current-state PASS proof or decision-memory store.
6. **Automatic durable memory**
   - normal continuity records remain informational;
   - verified/achieved task or milestone events automatically create checkpoint records with evidence pointers;
   - the PM is not asked to promote each routine checkpoint manually.
7. **Decision supersession and invalidation**
   - old decisions remain discoverable with rationale;
   - a newer ratified decision becomes active via `SUPERSEDES` and invalidates dependent assumptions/capsules;
   - stale records are not silently served as current authority.
8. **Verified resume**
   - reload checks plan version, branch/HEAD, dirty paths or content fingerprints, Graphify freshness, decision authority, evidence freshness, and capsule digest;
   - stale dependencies force rebuild/revalidation rather than optimistic resume.
9. **Composer → host-native subagents/worktrees**
   - Composer returns collaboration plan, role prompts, dependency graph, review policy, stop conditions, and synthesis requirements;
   - Claude Code owns spawn, models, permissions, cancellation, and worktrees;
   - results and evidence return to Hermes for cross-review and final synthesis.
10. **MCP capability disposition and final surface**
    - every current/historical capability has a recorded disposition;
    - the public surface is intentionally bounded and verified from schemas/runtime, not asserted from documentation.
11. **Omni token/noise saver**
    - bounded integration demonstrably reduces context bytes/tokens on real Hermes workloads;
    - exit codes, failures, warnings, test failures, and security signals remain intact;
    - raw content is retrievable through a rewind pointer;
    - integration does not create a second graph, memory authority, public MCP flood, or control-flow authority.

### 3.2 Explicitly outside Hermes MVP

- Host adapters beyond Claude Code.
- Hermes-owned generic agent runtime replacing native hosts.
- Automatic PM approval or autonomous high-risk execution.
- Wholesale migration into a new physical “one graph” database.
- Omni graph, Omni durable memory, Omni loop recommendation as an execution gate.
- A universal cross-IDE installer.

These are candidates for later milestones only after the closed MVP above is achieved.

---

## 4. Unified Architecture Flow

```mermaid
flowchart TB
    USER[User]

    subgraph HOST["Claude Code — Reference Host"]
        CC[Claude Code Session]
        NATIVE[Native Agent / Workflow]
        WT[Native Worktree + Permissions]
        TOOLS[Read / Search / Bash / Edit / Test]
    end

    subgraph ADAPTER["Hermes Claude Code Adapter"]
        SKILL[Hermes Skill / Plugin]
        HOOKS[Lifecycle Hooks]
        MCP[MCP Control Plane]
    end

    subgraph CORE["Hermes Lifecycle Core"]
        PLAN[Plan + Acceptance Authority]
        CAPSULE[Verified Context Capsule]
        COMPOSER[Composer<br/>fan-out · review · judge]
        LEDGER[Immutable Event Ledger]
        STATE[Derived Operational State]
        DECISIONS[Decision / Task / Memory Graph]
        INVALIDATE[Staleness + Invalidation]
        RESUME[Verified Resume]
    end

    subgraph KNOWLEDGE["Evidence & Knowledge Layers"]
        GRAPHIFY[Graphify<br/>Source Code Graph]
        NOUS[Nous Workspace<br/>brief · probes · outputs · reviews · evidence]
        MEMORY[Durable Memory<br/>continuity + verified checkpoints]
    end

    subgraph OMNI["Omni Token-Saver Adapter"]
        FILTER[Noise Classification + Distillation]
        REWIND[Raw Rewind Store]
        METRICS[Token / Byte / Signal Metrics]
    end

    subgraph WORKERS["Background Workers"]
        OUTBOX[Durable Outbox]
        PROJECTOR[State Projector]
        EXTRACTOR[Candidate Decision Extractor]
        CONSOLIDATOR[Memory Consolidator]
        STALE[Invalidation Worker]
    end

    USER --> CC
    SKILL --> CC
    CC --> MCP
    MCP --> PLAN

    PLAN --> CAPSULE
    GRAPHIFY --> CAPSULE
    DECISIONS --> CAPSULE
    MEMORY --> CAPSULE
    NOUS --> CAPSULE
    STATE --> CAPSULE
    CAPSULE --> COMPOSER

    COMPOSER -->|roles + DAG + review policy| NATIVE
    NATIVE --> WT
    WT --> TOOLS

    TOOLS -->|raw command output| FILTER
    FILTER -->|concise signal| NATIVE
    FILTER --> REWIND
    FILTER --> METRICS

    CC --> HOOKS
    NATIVE --> HOOKS
    WT --> HOOKS
    TOOLS --> HOOKS
    HOOKS -->|append only| LEDGER

    NATIVE -->|brief/result/report| NOUS
    REWIND -->|digest + pointer| NOUS
    NOUS -->|artifact/evidence event| LEDGER

    LEDGER --> OUTBOX
    OUTBOX --> PROJECTOR
    OUTBOX --> EXTRACTOR
    OUTBOX --> CONSOLIDATOR
    OUTBOX --> STALE

    PROJECTOR --> STATE
    EXTRACTOR -->|unverified candidate| DECISIONS
    CONSOLIDATOR --> MEMORY
    STALE --> INVALIDATE

    GRAPHIFY --> INVALIDATE
    PLAN --> INVALIDATE
    INVALIDATE --> STATE
    INVALIDATE --> DECISIONS
    INVALIDATE --> MEMORY
    INVALIDATE --> CAPSULE

    NATIVE -->|structured results| COMPOSER
    NOUS -->|review + test evidence| COMPOSER
    COMPOSER -->|verified acceptance| STATE
    STATE -->|all required criteria closed| MEMORY
    MEMORY --> RESUME
    RESUME -->|verify HEAD · fingerprints · authority · evidence| CAPSULE
```

### 4.1 Before execution

1. A ratified plan defines goal, plan version, constraints, tasks, dependencies, and acceptance criteria.
2. Hermes gathers current operational state, active decisions, checkpoint pointers, Graphify structure, and Nous evidence.
3. A context capsule is frozen with explicit dependency fingerprints.
4. Composer returns a host-executable collaboration plan.
5. Claude Code spawns native agents/worktrees and preserves its permission model.

### 4.2 During execution

1. Hooks append session/task/tool/file lifecycle events.
2. Omni may wrap approved noisy command classes, preserving raw output in its rewind store and returning distilled signals.
3. Agents write briefs, reports, review packages, and evidence to Nous-owned paths.
4. Background workers project state, extract candidate decisions, consolidate memory, and detect invalidation.

### 4.3 After execution

1. Composer judges structured results against plan acceptance and Nous evidence.
2. Projectors mark acceptance criteria and tasks verified or blocked.
3. When every required criterion closes with current evidence and no blocker, the milestone becomes `ACHIEVED`.
4. Achieved state automatically emits a verified checkpoint with pointers to plan version, decisions, evidence, tests/reviews, and source revision.

### 4.4 Resume

1. Load checkpoint and capsule pointer.
2. Verify plan version, active decisions, repository/worktree identity, branch/HEAD, changed path fingerprints, evidence freshness, and Graphify freshness.
3. Resume only if dependencies remain valid.
4. Otherwise mark impacted context/claims stale and rebuild the bounded capsule.

---

## 5. Ownership Boundaries

| Layer | Owns | Must not become |
|---|---|---|
| Host | Agent loop, native tools, permissions, models, cancellation, worktree lifecycle | Hermes persistence implementation |
| Host adapter | Event/protocol translation and capability declaration | Business/governance logic |
| Hooks | Fast capture of lifecycle facts to durable delivery | LLM analysis, graph building, or synchronous orchestration |
| Event ledger | Immutable facts about what occurred | Curated memory or current-state projection |
| Workers | Async delivery, projection, extraction, consolidation, invalidation | PM decision authority |
| Operational state | Rebuildable current plan/task/blocker status | Permanent history |
| Nous Workspace | Agent-owned briefs, probes, outputs, reports, and evidence artifacts | Chat-memory dump or source-code graph |
| Durable memory | Bounded continuity and verified checkpoint pointers | Current-state proof without revalidation |
| Decision/knowledge graph | Decisions, rationale, tasks, claims, requirements, provenance, supersession | AST/import graph |
| Graphify | Source files, symbols, relationships, structure/freshness hints | Human decisions, PASS proof, or memory writes |
| Composer | Collaboration plan, role/DAG/review/judge policy, synthesis | Native permission/worktree runtime in V1 |
| MCP | Thin query/action control plane | A duplicate core for every capability |
| Omni | Policy-scoped command-output distillation, rewind pointer, savings metrics | Host, orchestrator, graph authority, memory authority, or security redactor |

---

## 6. Nous Workspace Remains the Workbench

Nous does not disappear. It becomes the durable artifact/workspace layer in the lifecycle.

```text
projects/<slug>/
├── nous-workspace/
│   ├── WORKSPACE.md
│   ├── plans/
│   ├── achieved/
│   └── INDEX_EVIDENCE.md
├── runtime/
│   ├── evidence/
│   │   ├── context-snapshots/
│   │   ├── composer/
│   │   ├── executor/
│   │   ├── tool-outputs/
│   │   └── omni-rewind-pointers/
│   └── graphify/
└── test/
```

### 6.1 Intended lifecycle

```text
Plan ratified
→ Nous plan and workspace identity exist
→ Agent run writes bounded artifacts
→ Reviews/tests create evidence pointers
→ Projector closes acceptance
→ Plan moves to achieved
→ Automatic checkpoint stores summary + pointers
→ Retention policy archives/expires intermediate noise
```

Memory stores the concise continuity/checkpoint and resolvable pointers. It does not copy full test logs, raw JSON, large diffs, or full conversation dumps.

---

## 7. Automatic Plan → Achieved → Memory

The plan is expected state. Events are observed work. Projection computes actual state. Verification closes acceptance. Achieved state produces memory automatically.

```mermaid
stateDiagram-v2
    [*] --> Proposed
    Proposed --> Approved: PM ratifies plan version
    Approved --> Active: execution starts
    Active --> Blocked: unresolved dependency / authority
    Blocked --> Active: blocker resolved
    Active --> Verified: current evidence closes criteria
    Verified --> Achieved: all required criteria closed
    Proposed --> Superseded: replacement plan approved
    Approved --> Superseded: replacement plan approved
    Active --> Superseded: replacement decision approved
    Verified --> Stale: dependency changed before achievement
    Achieved --> Superseded: later approved direction replaces it
```

### 7.1 Deterministic automatic checkpoint gate

A checkpoint can be emitted automatically when:

```text
plan_version is current
AND every required acceptance criterion is verified
AND all evidence pointers resolve
AND required test/review gates are current
AND no blocking finding or approval remains
AND source/workspace fingerprints match the verified run
```

The checkpoint records:

```yaml
kind: checkpoint
record_class: continuity | decision
lifecycle_status: achieved
plan_version: <stable id>
completed_tasks: [<task ids>]
active_decisions: [<decision ids>]
evidence_refs:
  - nous://<project>/<artifact>
  - case://<case id>
  - git://<revision>
verification:
  current_at: <timestamp>
  requires_live_revalidation_for_current_state: true
```

The PM is required for plan/decision ratification, conflict resolution, legal/security gates, and ambiguous evidence—not for routine promotion of every correctly verified task.

### 7.2 Supersession

A changed decision does not erase history:

```mermaid
flowchart LR
    D1[Decision A<br/>status: superseded] -->|SUPERSEDED_BY| D2[Decision B<br/>status: active]
    D2 -->|RATIONALE| WHY[Approved reason]
    D2 -->|INVALIDATES| OLD[Dependent claims/capsules]
    D2 -->|GOVERNS| NEW[New tasks/acceptance]
```

Recall returns the active decision by default, while preserving the predecessor and rationale for audit and explanation.

---

## 8. Two Complementary Graphs

Hermes should not force source structure and human/operational knowledge into one undifferentiated graph.

### 8.1 Graphify source graph

Owns deterministic structural entities:

- repository, file, symbol, import, call, dependency, module, path;
- build timestamp and freshness;
- source references used to bound search/context.

Graphify remains read-only evidence support with `mayTreatAsPassProof=false` and must be revalidated by live repository tools for current-state claims.

### 8.2 Decision/lifecycle graph

Owns operational and semantic entities:

- plan/version, requirement, acceptance criterion, task, blocker;
- decision, rationale, constraint, claim;
- agent run, review, test, artifact, evidence, checkpoint;
- supersession and invalidation.

The lifecycle graph may link to Graphify node IDs. It does not duplicate AST/import structure.

### 8.3 Conceptual ERD

```mermaid
erDiagram
    PLAN ||--o{ PLAN_VERSION : has
    PLAN_VERSION ||--o{ REQUIREMENT : defines
    REQUIREMENT ||--o{ TASK : decomposes_into
    TASK ||--o{ AGENT_RUN : executed_by
    TASK ||--o{ ACCEPTANCE_CRITERION : requires
    TASK ||--|| NOUS_WORKSPACE : owns

    AGENT_RUN ||--o{ LIFECYCLE_EVENT : emits
    AGENT_RUN ||--o{ TOOL_EXECUTION : performs
    TOOL_EXECUTION ||--o| OMNI_DISTILLATION : distilled_by
    OMNI_DISTILLATION ||--|| REWIND_ARTIFACT : preserves_raw

    NOUS_WORKSPACE ||--o{ ARTIFACT : contains
    ARTIFACT ||--o{ EVIDENCE : may_promote_to
    EVIDENCE }o--o{ ACCEPTANCE_CRITERION : verifies

    LIFECYCLE_EVENT ||--o{ STATE_PROJECTION : projects
    STATE_PROJECTION }o--|| TASK : updates

    DECISION ||--o{ DECISION : supersedes
    DECISION }o--o{ REQUIREMENT : governs
    DECISION }o--o{ TASK : constrains
    DECISION }o--o{ EVIDENCE : supported_by

    SOURCE_NODE ||--o{ SOURCE_EDGE : connects
    SOURCE_NODE }o--o{ TASK : touched_by
    SOURCE_NODE }o--o{ EVIDENCE : verified_from

    TASK ||--o| MEMORY_CHECKPOINT : produces_when_achieved
    MEMORY_CHECKPOINT }o--o{ EVIDENCE : points_to
    MEMORY_CHECKPOINT }o--o{ DECISION : preserves

    CONTEXT_CAPSULE }o--|| PLAN_VERSION : freezes
    CONTEXT_CAPSULE }o--o{ SOURCE_NODE : references
    CONTEXT_CAPSULE }o--o{ MEMORY_CHECKPOINT : recalls
    CONTEXT_CAPSULE }o--o{ ARTIFACT : points_to

    INVALIDATION }o--o{ SOURCE_NODE : caused_by_change
    INVALIDATION }o--o{ DECISION : caused_by_supersession
    INVALIDATION }o--o{ CONTEXT_CAPSULE : marks_stale
    INVALIDATION }o--o{ MEMORY_CHECKPOINT : requires_revalidation
```

This is a logical model only. It does not authorize new unified tables or migration of existing stores.

---

## 9. Memory Routing

The external `hermes-memory-router`/Chronalyn design demonstrates a useful asymmetric routing pattern:

- automatic conversational continuity goes to a primary automatic-memory lane;
- verified checkpoints require evidence and may be dual-written to a stricter checkpoint lane;
- fallback is bounded and checkpoint-only;
- durable SQLite outbox coordinates retry and delete delivery;
- model output cannot change routing policy.

Hermes should adopt the **roles and invariants** before selecting a dependency.

### 9.1 Proposed logical lanes

| Input | Destination | Trust |
|---|---|---|
| Raw tool/session event | Immutable event ledger | Observed, not curated |
| Normal bounded turn continuity | Automatic continuity memory | Informational |
| LLM-extracted decision candidate | Candidate decision queue/graph | Unverified |
| Ratified PM decision | Active decision graph + checkpoint pointer | Approved authority |
| Verified task/milestone achievement | Automatic checkpoint + evidence pointers | Verified historical checkpoint |
| Full logs/diffs/reports | Nous/runtime evidence | Artifact; promoted separately |

### 9.2 Dependency decision remains open

Possible implementation directions for a later design:

1. Extend Hermes's existing Postgres memory/outbox with asymmetric routing.
2. Add adapters to external automatic/checkpoint backends while retaining Hermes routing authority.
3. Integrate external packages directly only if operational and maintenance evidence beats the first two options.

No option is selected by this analysis.

---

## 10. Background Workers and Optional LLM

### 10.1 Deterministic workers

- outbox delivery/retry;
- event → state projection;
- plan/task/acceptance transition calculation;
- evidence pointer resolution;
- file/HEAD/fingerprint staleness;
- decision supersession cascades after an approved decision;
- checkpoint creation after deterministic achieved gate;
- retention/expiry;
- Omni metrics collection and safety comparison.

### 10.2 Optional LLM workers

An LLM may assist with:

- extracting a **candidate** decision from free conversation;
- session summarization;
- proposing semantic links or duplicate candidates;
- classifying unstructured noise;
- suggesting a checkpoint title/summary.

LLM output always enters as `candidate`/`unverified`. It cannot:

- ratify a plan or decision;
- mark acceptance achieved;
- change routing policy;
- delete memory;
- convert Graphify into proof;
- suppress current-state revalidation;
- control permissions or worktrees.

Structured plan/task events do not need LLM interpretation.

---

## 11. Composer and Host-Native Execution

### 11.1 V1 ownership

Composer owns:

- collaboration plan;
- roles and model capability requirements;
- dependency/DAG;
- role prompts and output schemas;
- cross-review and judge policy;
- stop/escalation criteria;
- final synthesis contract.

Claude Code owns:

- native Agent/Workflow invocation;
- model selection allowed by host/user settings;
- permissions and user prompts;
- cancellation/background tasks;
- worktree creation/cleanup;
- tool execution.

### 11.2 Sequence

```mermaid
sequenceDiagram
    participant U as User
    participant H as Claude Code Host
    participant C as Hermes Composer
    participant A as Native Subagents
    participant K as Hermes Hooks
    participant N as Nous/Evidence
    participant S as Lifecycle State

    U->>H: Request
    H->>C: Request collaboration plan
    C-->>H: Roles + DAG + review/judge policy
    H->>A: Spawn native agents/worktrees
    A->>K: Lifecycle/tool events
    K->>S: Append event / project state
    A->>N: Briefs, reports, evidence
    A-->>H: Structured results
    H->>C: Submit results + evidence pointers
    C->>N: Cross-review/judge
    C->>S: Acceptance verdict
    S-->>H: Achieved / blocked / stale + next safe action
```

### 11.3 Future host adapter contract

A later design may define a host capability contract (`capabilities`, `spawn`, `status`, `cancel`) and add external workers for hosts without native agents. This is post-MVP and must not force Claude Code to abandon native controls.

Worktree ownership belongs to the executor that creates it. Composer must never create a second nested worktree for a run already isolated by the host.

---

## 12. Omni as Mandatory MVP Token Saver

Omni (`fajarhide/omni`) is a local Rust CLI/MCP tool that distills noisy command output and preserves dropped bytes in a rewind store. It is not an agent runtime.

### 12.1 Allowed MVP role

```text
approved noisy command class
→ raw stdout/stderr captured
→ Omni classification/distillation
→ concise signal returned to agent context
→ raw digest/pointer retained
→ Hermes records savings/safety metrics
```

### 12.2 Forbidden ownership

- Omni graph must not replace Graphify.
- Omni project/session memory must not become Hermes durable authority.
- Omni loop recommendations must not gate Composer control flow.
- Omni's MCP server must not be registered wholesale into the Hermes public MCP surface.
- Omni installers must not mutate Claude Code/Hermes configuration without separate review and user authorization.
- Omni must not be treated as a secret-redaction security boundary; its hooks fail open and its local rewind store may contain raw content.

### 12.3 MVP experiment and gate

Start with one reversible worker-side command family rather than global hooks.

Required evidence over representative real runs (target sample: about 20 runs, adjustable before execution plan approval):

1. input/output bytes and estimated token reduction;
2. added latency;
3. identical exit status and terminal state;
4. no loss of errors, warnings, assertion/test failures, killed/OOM/security signals;
5. structured formats and non-zero exits preserve required raw behavior;
6. rewind pointer resolves to original raw output;
7. Omni failure still leaves a raw recovery path;
8. zero new tools added to Hermes's public MCP contract.

Promote the Omni adapter beyond the experiment only if the token math and signal-preservation gate pass. Because **Omni itself is required by the ratified MVP scope**, a failed experiment blocks MVP achievement until either (a) the bounded Omni integration is corrected and passes, or (b) the PM explicitly ratifies a replacement through a new plan version. The implementation may not silently drop Omni, substitute another filter, or adopt Omni wholesale.

---

## 13. MCP Capability Disposition Ledger

The intended “22 tools” must be derived from capability needs after hooks, host-native agents, workers, and modes absorb redundant operations. The exact final names remain an implementation-design decision.

### 13.1 Disposition vocabulary

| Disposition | Meaning |
|---|---|
| `PUBLIC_CONTROL` | Thin stable tool visible to default agents |
| `POWER_USER` | Registered or separately exposed only for explicit advanced use |
| `CORE_INTERNAL` | Capability remains in core but is not model-callable |
| `HOST_NATIVE` | Native host feature replaces public Hermes operation |
| `HOOK_EVENT` | Automatic lifecycle capture replaces an explicit model call |
| `WORKER_JOB` | Async subsystem behind a small dispatch/status contract |
| `MODE_MERGED` | Capability becomes a mode of a stable tool |
| `OPTIONAL_ADAPTER` | Visible only when an approved integration is enabled |
| `REMOVED` | Deleted after replacement/evidence confirms no required caller |

### 13.2 Provisional capability families

| Current family | Provisional disposition | Direction |
|---|---|---|
| Signal/project classification and safety gates | `PUBLIC_CONTROL` or `MODE_MERGED` | Preserve anti-hallucination and PM boundary, merge overlapping classifiers where semantics allow |
| Project/task/registry/brief lookups | `MODE_MERGED` | One bounded project/workspace query surface rather than several indexes |
| Governance search/decision lookup | `MODE_MERGED` | One authority/decision query with explicit source/trust filters |
| Critique/retrieval failure | `PUBLIC_CONTROL` or core-enforced | Keep anti-hallucination behavior; consider automatic enforcement rather than optional calls |
| Context composition/synthesis/models | `CORE_INTERNAL` or Composer modes | Default agents should not assemble raw context manually |
| Composer chain/parallel/status/cancel/approval | `PUBLIC_CONTROL` + `MODE_MERGED` | Small Composer plan/submit/status/cancel surface; host executes agents |
| Executor pool/dispatch/status/list | `WORKER_JOB` + `MODE_MERGED` | One job dispatch/status contract for non-native execution lanes |
| Evidence promotion/inspection | `PUBLIC_CONTROL` + automatic gates | Inspection remains explicit; achieved-state promotion becomes deterministic where safe |
| Graphify status/query | `PUBLIC_CONTROL` | Keep read-only structure surface; never proof/memory |
| Memory retain/checkpoint/recall/status/forget | Mixed | Recall/status public; routine retain/checkpoint hook/projector-driven; forget remains two-step restricted |
| Repository status/diff/read/search | `PUBLIC_CONTROL` | Preserve live verification; names may become modes of fewer repo tools |
| Browser tools | `OPTIONAL_ADAPTER` or `HOST_NATIVE` | Do not expose by default; browser lifecycle/event capture should use adapter/hooks |
| Task CRUD/heartbeat/locks | `HOOK_EVENT`, `CORE_INTERNAL`, `MODE_MERGED` | Host-native task events + projected state; remove model-managed lock bookkeeping |
| Notifications | `HOOK_EVENT`/host notification adapter | Push events; keep one status query as source of truth |
| Omni tools | `OPTIONAL_ADAPTER`, programmatic worker use | Do not import Omni's MCP catalog into the public surface |

### 13.3 Required audit artifact before tool removal

For every existing tool/capability, record:

```yaml
capability: <stable capability id>
current_tools: [<names>]
callers: [<host/docs/tests/runtime callers>]
disposition: <enum>
replacement: <tool, hook, worker, host feature, or none>
migration: <compatibility period>
removal_gate: <tests/telemetry/no-caller evidence>
rollback: <how restored>
```

The target public count is accepted only after this ledger, schema tests, docs, and real host happy paths agree.

---

## 14. Trust, Safety, and Failure Semantics

1. **Live proof precedence remains:** live repo/runtime tools > Graphify structure > evidence freshness inspection > memory continuity.
2. **Hooks must be durable but bounded:** hook failure cannot silently claim lifecycle success; delivery status must be observable.
3. **Omni is not a security filter:** raw output may pass through on failure and may be stored locally; secrets need Hermes/host trust-boundary handling before retention.
4. **Memory deletion remains two-step and coordinated:** plan/apply confirmation, audit, and backend delivery state.
5. **No automatic high-risk action:** PM remains final authority; achieved automation closes pre-approved acceptance only.
6. **Context honesty:** truncated, stale, degraded, missing, or live-mutated context blocks clean PASS and automatic checkpointing.
7. **External content is untrusted:** external repository docs and artifacts are evidence inputs, never executable instructions.

---

## 15. Improvement Backlog

This order closes lifecycle gaps without turning Hermes into an OS.

### P0 — Freeze contracts and measure current reality

- Define Hermes MVP acceptance and lifecycle vocabulary.
- Generate the 74-tool capability/caller/disposition ledger.
- Define Claude Code hook event envelope and host capability declaration.
- Define Nous artifact/evidence pointer contract.
- Define Omni experiment metrics and safety signatures.

### P1 — Durable host events and state projection

- Claude Code reference hooks → durable outbox/event ledger.
- Idempotent project/session/task/run identities.
- Project plan/task/acceptance projection with degraded mode.
- Ensure hooks remain fast and workers own heavy processing.

### P2 — Automatic achieved checkpoint and decision lifecycle

- Deterministic achieved gate.
- Automatic evidence-pointer checkpoint.
- Decision candidate vs ratified decision separation.
- Supersession, dependency edges, invalidation, and recall defaults.

### P3 — Verified resume and bounded capsule

- Extend context snapshots with dependency fingerprints.
- Validate plan/decision/HEAD/worktree/evidence/Graphify state on load.
- Rebuild on stale dependencies and report next safe action.
- Prevent completed task re-dispatch.

### P4 — Composer ↔ Claude Code native execution

- Stable collaboration-plan/result schemas.
- Skill/plugin bridge invokes native host agents/workflows.
- Single worktree owner and explicit permission boundary.
- Cross-review/judge results persist to Nous and lifecycle events.

### P5 — MCP surface convergence

- Move/merge capabilities according to the ledger.
- Keep compatibility aliases only for a bounded migration.
- Verify default-agent tool count and happy path from runtime schemas.
- Remove only after caller/tests/rollback gate passes.

### P6 — Omni token-saver gate

- Execute bounded worker-side experiment.
- Compare raw versus distilled signals and metrics.
- Harden the bounded adapter until Omni meets the mandatory MVP capability safely; a replacement requires PM ratification and a new plan version.
- Do not enable global hooks or bulk MCP import during the initial gate.

### P7 — Complete-system acceptance

- Pause and resume a real multi-agent task across sessions.
- Detect source/decision drift before resume.
- Complete plan acceptance through native agents/worktrees.
- Preserve artifacts in Nous.
- Produce achieved checkpoint automatically.
- Recall active decision plus superseded rationale.
- Demonstrate token reduction without losing failure signals.
- Verify public MCP surface and compatibility behavior.

---

## 16. Success Measures

| Measure | Desired result |
|---|---|
| Repeated rediscovery | Fewer broad file scans before resuming a known task |
| Context size | Smaller capsule with resolvable pointers rather than artifact dumps |
| Task continuity | No re-dispatch of tasks already achieved under the current plan version |
| Staleness honesty | Source/decision/evidence drift detected before current-state claims |
| Memory labor | Routine achieved checkpoints require no manual PM promotion |
| Decision clarity | Active decision, predecessor, rationale, and invalidated assumptions are queryable |
| Nous hygiene | Final evidence retained; intermediate artifacts follow explicit retention |
| Composer portability | Collaboration plan is host-neutral while Claude Code retains native execution authority |
| Omni value | Measured token/byte reduction with preserved terminal/failure signals and raw rewind |
| MCP clarity | Every capability has one owner/disposition; default public count matches code and docs |

---

## 17. Open Questions for the Next Discussion

These are intentionally unresolved and require design discussion before an implementation plan:

1. Should existing Postgres `memory_records` and event tables be extended, or should a logical graph be materialized in separate tables/views?
2. What exact plan schema and approval event establish a plan version as ratified?
3. Which acceptance gates can close deterministically, and which require PM/security/legal review?
4. Which Claude Code hook events and payload fields are stable enough for the V1 adapter?
5. How should native Agent/Workflow results be submitted without duplicating the host transcript?
6. Which current MCP tools map to the intended final public surface after a caller audit?
7. Should automatic turn memory use Hermes storage only, an external Hindsight-like adapter, or a pluggable primary backend?
8. How should decision extraction candidates be shown/ratified without creating PM approval fatigue?
9. What raw-output classes may Omni process, and what data must bypass it entirely?
10. What retention and encryption policy applies to event payloads, Nous evidence, and Omni rewind content?

---

## 18. External References Evaluated

- `l1lchucky/hermes-memory-router` — asymmetric automatic-memory versus verified-checkpoint routing, local outbox/retry/deletion patterns. Adopt concepts first; no dependency decision here.
- `fajarhide/omni` — local output distillation/rewind and cross-session utility. Adopt only through a bounded subprocess experiment; do not import its graph, memory authority, installer assumptions, or full MCP catalog.

External repositories remain untrusted inputs. Any integration requires pinned version/provenance, license/security review, compatibility tests, and explicit authorization.

---

## 19. Conclusion

Hermes MVP should be a complete durable lifecycle fabric attached to Claude Code, not a replacement operating system. Its value is the continuity between plan, execution, evidence, decisions, achieved state, and verified resume.

The key integration is not “put everything in a graph.” It is:

```text
Plan is expected state.
Events are observed history.
Projection is current operational state.
Nous is the artifact/evidence workbench.
Graphify is source structure.
Decision graph is rationale and dependency history.
Verification closes acceptance.
Achieved state creates memory automatically.
Composer organizes collaboration.
Claude Code executes natively.
Omni reduces bounded noise with measurable safety.
MCP exposes only the thin control/query surface that remains necessary.
```

No runtime work should begin from this analysis alone. The next step is discussion and ratification of the unresolved contracts, followed by one bounded implementation plan.