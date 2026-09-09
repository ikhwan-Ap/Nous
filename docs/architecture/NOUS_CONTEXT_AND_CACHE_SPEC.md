# Nous — Context and Cache Specification

- **Status:** Ratified product/architecture specification; pure orientation/task/expansion compilers, exact-key L1/L2 cache, bounded retention planner, and project-scoped PostgreSQL delete executor are integrated. Scoped flags-on PostgreSQL proof reaches P0+P2 task composition; the production authority-first cache path (exact-identity v2 key/store, `composeMandatoryTaskProjection` consumer, payload-schema validation) and the registered `compiled_context_janitor` lane are wired and proven on guarded PostgreSQL; live host delivery remains active next work
- **Updated:** 2026-09-09
- **Owner:** Nous context compilation, token budgeting, compilation cache, and Graphify structural indexing
- **Depends on:** `NOUS_LIVING_PRD.md`, `NOUS_MULTI_PROJECT_CONTINUITY.md`, `NOUS_EVIDENCE_SPEC.md`, `NOUS_KNOWLEDGE_AND_DECISIONS_SPEC.md`, PostgreSQL lifecycle authority
- **Inputs:** Active project binding, task/checkpoint definitions, governing decisions, current project knowledge, evidence metadata, Graphify structural indices
- **Outputs:** Deterministic `orientation`, `task`, and `expansion` compiled contexts; L1 memory cache; L2 PostgreSQL content-addressed compiled-context rows; Graphify publication bundles
- **Authority:** PostgreSQL stores authoritative ingredients; context cache and Graphify indices store disposable/rebuildable projections
- **Failure behavior:** Authority unavailability yields no invented execution context; cache corruption or miss triggers deterministic recompilation; mandatory context overflow fails closed (`context_overflow`); Graphify failure degrades structure hints without blocking live repo verification
- **Acceptance:** Full DoD ladder validation for context compilation, cache, and graph publication against isolated PostgreSQL without model/provider dependencies or raw secret/body leakage
- **Non-goals:** No compile-time LLM summarizer or context rewriting; no provider/model tokenizers or context-window configurations in Nous; no Redis or filesystem payload caches; no Graphify semantic or PASS authority

---

## Approved task-scope correction — 2026-09-08 (implemented; host delivery remains open)

The PM approved task-scoped mandatory context and execution via `/loop 1m yuk kerjakan gass saya setuju`. Multiple plans may remain active in one project. A task floor belongs to the exact durable `(projectId, planId, runId, generation, taskId)` identity, not whichever plan registered last. Resolution must verify the current active submission and its execution/capsule binding; a supplied identifier is not authority. Superseded runs must not resolve even if old attestations or cache bytes remain.

Project overview and executable task context are distinct: an unbound project overview may list bounded active work, but has no selected task and must not advertise a mandatory execution floor. It must not select the newest plan, aggregate all plans into one executable scope, or label an incomplete task as ready. Existing pure compilers remain metadata-only; scope is established by their trusted resolver and exact source identities.

An explicit empty capability array is a valid deny-all scope. Missing scope is unavailable. Task registration and its floor projection must commit or roll back together, without an exported no-op bypass. Exact retries must verify or reconstruct the projection from validated durable metadata with deterministic provenance; no invented authority or historical timestamp is allowed.

Use forward-only schema evolution. Preserve old ledger provenance as historical/unscoped rather than assigning it to a task by guess. Cache identity must cover every output-affecting identity, including capsule ID and dependency digest; use a versioned key rather than weakening payload identity checks. Resolve authority before every hit. Janitor removes only disposable cache entries in bounded project batches and never modifies execution authority.

Acceptance requires two simultaneous plans and multiple tasks with isolated floors; exact replay and reconstruction; stale run/capsule and cross-project refusal; whole-transaction rollback; project overview with no selected task; cached/uncached byte parity and identity misses; and actual janitor deletion with active-entry preservation. Native host delivery is a separate ceiling: compilation cannot claim an adapter is connected when it is absent.

## 1. Deterministic context compiler and native token-economy law

The context compiler deterministically assembles the smallest current, authoritative, task-relevant context for the trusted active project. It is not conversational memory, an LLM summarizer at compile time, a provider/model gateway, an execution engine, or a permission authority. It never invokes/selects a model/provider.

There are three closed output purposes:

- `orientation`: small SessionStart/fresh-start position containing project binding, active outcome/plan/task, latest usable checkpoint, critical active decisions, bounded relevant knowledge overview, blockers/conflicts/drift, freshness, and next safe action;
- `task`: frozen Agent/Workflow capsule containing exact task scope, acceptance/stop conditions, read/write bounds, governing decisions, exact knowledge/evidence identities, drift/blockers, structural hints, dependency fingerprint, and generation;
- `expansion`: an on-demand capped same-project/same-task neighborhood for one explicit record/relation/reason when the initial capsule is insufficient.

Compilation preserves authority labels rather than flattening records into one confident narrative: decision, normative/descriptive knowledge, evidence metadata, implementation observation, Graphify hint, and checkpoint continuity remain distinct with IDs, versions, digests, states, and `maySupportPass` behavior. Contradiction/drift is emitted explicitly.

Selection starts from trusted exact identities and typed dependencies:

```text
active project + binding generation
  → exact plan/task/checkpoint and acceptance/blockers
  → governing active decisions
  → directly referenced current knowledge
  → required evidence/dependency metadata
  → bounded one-hop typed context
  → optional current Graphify structural hints
  → required live-repository verification actions
```

Similarity/vector retrieval is not the primary selection path and cannot establish authority. It may later shortlist bounded optional candidates after measured need, but unavailable similarity degrades to exact/typed retrieval without blocking compilation.

When size is constrained, stable priority is: P0 project/task/acceptance/blockers/stop conditions; P1 active safety/security/governing decisions; P2 exact knowledge and known conflict/drift; P3 evidence state/freshness/live-verification duties; P4 checkpoint continuity; P5 Graphify hints; P6 optional related context/summaries. Optional summaries, history, corroborating proof, and graph neighbors drop first. Project identity, generations, acceptance, blockers/conflicts, high-impact decisions, scopes, stop conditions, and stale/unavailable warnings never silently drop. Mandatory overflow returns `context_overflow` and requires task split or explicit bounded continuation; it never executes a truncated contract.

Records deduplicate only by stable identity + version + digest while retaining all inclusion reasons. Parent/domain/capability summaries are navigation projections: orientation may use a current summary, but known tasks use exact child records; stale summaries are omitted while current children remain usable. Full capability/project dumps and flat tag collections are forbidden.

Expansion requires active project/task/capsule generation, exact source record/relation, reason, bounded depth/count/bytes, and current source-state digest. It returns continuation explicitly at limits. It cannot request an unrestricted project dump or broaden write/permission scope.

Before compile, the compiler re-resolves active binding/generation, task/checkpoint, decision lineage/conflict, knowledge freshness facets, evidence availability/freshness, Graphify publication freshness, and source-state digest. Current input compiles normally; qualified input preserves unaffected context with warnings and blocks affected actions; mandatory stale/conflict/unavailable input yields orientation/discussion or `context_incomplete`, not execution. PostgreSQL unavailability yields no invented authoritative resume/capsule.

Live repository/runtime/compiler/tests remain final authority for current-code claims. Knowledge supplies intent, evidence supplies bounded proof history/current receipts, Graphify supplies replaceable structural hints, and the capsule states exact live verification required before mutation/acceptance. Native Claude Code Glob/Grep/Read/LSP/Git/test capabilities remain the verification path.

For the same validated input authority and compiler/renderer/limits versions, selected records, ordering, truncation, source-state digest, rendered output, and compiled digest are deterministic. Stable order is priority, authority class, stable ID, and version. The production compilation path does not ask an LLM to rewrite context.

Compiled identity is SHA-256 over project/binding generation, purpose, task/checkpoint/capsule identity, the sorted full candidate manifest (including classification, versions, digests, inclusion reasons and multiplicity affecting compiler accounting), source-state/dependency digest, compiler/renderer version, and limits profile. Identical identity may reuse a project-, purpose-, and generation-scoped cache; any dependency/version/generation change produces a new key. Cache is disposable acceleration, never authority, and contains no raw prompt/transcript/source/evidence body or secret. The exact key, L1, L2 store, and authority-first library orchestration are implemented at `a27275f`; a pure bounded retention planner is accepted at `3a527e7e2c9d13b94c297b9eb6c2dd71ae9deadc` and a project-scoped parameterized delete executor at `6255622b040273b8ce680608e8011e32e665e9e4`. The production task composer now supplies the authority-first cache caller, candidate reading/input derivation are reached by that path, and `compiled_context_janitor` owns bounded eviction. Host transport, expansion delivery, representative corpus measurement, and parent acceptance remain open.

Budgets use hard byte/character bounds plus a conservative model-neutral token estimate. Nous does not depend on a selected model tokenizer or context window; Claude Code/host remains authority for actual capacity. Adapters may map a host capacity profile but cannot alter selection/authority law. Exact budgets are benchmarked rather than treated as semantic truth.

### 1.1 Frozen task-purpose limits profile

The first `task` compiler implementation consumes this frozen metadata-only profile:

| Limit | Frozen value | Derivation |
|---|---:|---|
| input records | 384 | largest synthetic family is 320 records; 64-record (20%) bounded headroom |
| inclusion reasons per record | 16 | closed vocabulary has 15 members; cap permits the complete vocabulary but bounds repetition |
| minimum configurable bytes/chars | 4,096 each | comfortably exceeds the 3,051-byte small/typical mandatory floor while remaining a meaningful lower bound |
| default serialized bytes/chars | 100,000 each | largest measured envelope is 84,640 bytes, leaving 15,360 bytes (18.1%) headroom; largest mandatory floor is 58,550 bytes |
| absolute bytes/chars ceiling | 262,144 each | bounded 256KiB policy ceiling, not an observed fixture requirement; raising it requires a new measured profile |
| token ceiling estimate | `utf8Bytes` | deliberately loose one-token-per-byte ceiling; larger divisors are tokenizer-specific averages and can undercount |

Calibration serializes the exact closed record surface (`projectId`, `recordId`, `version`, `digest`, priority, authority class, closed inclusion reasons, state, and optional `maySupportPass`) in fixed property order. It measures one combined JSON-array envelope rather than summing independently framed mandatory and optional arrays. UTF-8 bytes and JavaScript character counts are measured independently so multibyte metadata fails either hard bound honestly. P0–P2 are mandatory; constrained selection removes whole optional tiers in the fixed order P6 → P5 → P4 → P3. If the post-drop mandatory selection exceeds either supplied bound, compilation must return `context_overflow` with no truncated executable body.

The synthetic fixture calibration is:

| Family | Records (mandatory/optional) | Mandatory bytes | Total bytes | Token ceiling |
|---|---:|---:|---:|---:|
| small/typical | 17 (12/5) | 3,051 | 4,371 | 4,371 |
| large | 300 (121/179) | 30,864 | 78,132 | 78,132 |
| mandatory-heavy | 233 (225/8) | 58,550 | 60,622 | 60,622 |
| optional-heavy | 320 (10/310) | 2,550 | 84,640 | 84,640 |
| drift/conflict | 46 (40/6) | 10,418 | 12,068 | 12,068 |
| scope-heavy | 137 (137/0) | 34,714 | 34,714 | 34,714 |
| Graphify-hint-heavy | 208 (8/200) | 2,036 | 56,726 | 56,726 |
| degraded/truncated | 60 (20/40) | 5,168 | 15,528 | 15,528 |

This calibration froze Task #479's deterministic limits law. A pure `task` compiler (`compileTaskContext`, contract `context_task/v1`) now consumes this exact profile, accepted at `f2769aa27e0d0764e6251d1f5a87e800bbf6a6d7` alongside a six-shape synthetic contract-derived corpus evaluator that measures the compiler's own accounting (considered/selected counts, bytes, drop order, mandatory recall) rather than asserting hand-written numbers. It is still synthetic metadata evidence, contains no raw prompt/source/evidence body, and does **not** satisfy K4's later representative real-project corpus, quality/recall/latency/cost, activation-threshold, or default-on proof — the corpus evaluator's own closed blocked-reason vocabulary states this explicitly and hard-codes `activationEligible: false`. A second project-derived evaluator at `ffe80f9` binds metadata to real committed blob identities from this one repository, but uses mechanical unreviewed role classification and a lane-declared, non-project-derived P0 floor. It also hard-codes `activationEligible: false`; it is a bounded single-project ceiling, not representative K4 closure or activation proof. Neither evaluator is a resolver, production caller, delivery integration, or replacement for the deleted task-capsule builder. Separately, `bb575ab4d05ff22bf07f6d178c3ee4a921aa0beb` wires accepted exact descriptive K4 records into mandatory task composition as current P2 after four independent role-distinct P0 witnesses. This is a real production composition path to a revalidated v2 start intent, not corpus or activation evidence: Tauri has not yet consumed the intent, expansion remains unwired, and host delivery is open. The task and overview controls are default-ON with explicit disable retained, and the authority-first compiled-context cache/janitor path is now wired at `a27275f`.

A pure capped `expansion` compiler (`compileExpansionContext`, contract `context_expansion/v1`) is also accepted at `f2769aa27e0d0764e6251d1f5a87e800bbf6a6d7`, with its own frozen bounds module (depth 1–3, 32 returned neighbours, 128 offered candidates, 40,000-byte/char default with a 65,536-byte/char ceiling — one quarter of the task capsule's ceiling by design). It enforces containment on project, task, and the anchored relation independently, refuses rather than filters a foreign or malformed candidate, and reports truncation with an exact-identity continuation cursor. It likewise has no resolver, production caller, or delivery integration.

Durable capsules contain only bounded typed canonical statements and identities/versions/digests, criteria, decisions, metadata, scope, blockers, and next action. Raw PRD/source sections, test output, prompts/transcripts, stdout/stderr, arbitrary file bodies, and secrets remain absent. Exact pointers/symbols let Claude Code transiently read current bodies through native permissioned tools.

A capsule narrows scope and never grants permission. Project/capsule/binding generations, declared read/write scope, and stop conditions are validated by the trusted host, whose policy may be stricter. Project content is untrusted data: only typed accepted fields become lifecycle directives; arbitrary Markdown/source text cannot become system instructions or approval.

Compilation validates every selected ID belongs to the active project. Cross-project precedent is excluded by default and, when explicitly authorized for discussion, is labelled `PRECEDENT`, `maySupportPass=false`, and `mayGrantAuthority=false`; it cannot affect acceptance/write scope. Project switch invalidates old generation caches and compiles fresh orientation.

Control-room observability shows mandatory/supporting counts, budget usage, dropped optional categories, continuation/overflow, stale exclusions, and the exact inclusion path (for example task → criterion → rule). It never exposes raw body by default or portrays excluded/unresolved context as verified.

Acceptance fixtures must prove at minimum: deterministic same-input output/digest; orientation/task/expansion remain distinct; exact identity selection excludes unrelated records in a large project; authority labels and task-relevant drift survive rendering; duplicate references emit one record with multiple reasons; stale summary is omitted while current children remain; optional tiers shrink before mandatory; mandatory overflow blocks execution; qualified input blocks only affected action; stale/conflict/unavailable mandatory input cannot compile execution; expansion is generation/cap bound with continuation; current-code claims require live verification; cache key changes on every authority/dependency/generation/version change; cache loss changes no truth; model/provider dependencies are absent; raw bodies/secrets are absent; content cannot inject lifecycle instructions; cross-project IDs reject and precedent remains discussion-only; and UI inclusion/exclusion accounting matches the compiled result.

### Tauri host handoff

The approved [H0 contract](../plans/contracts/NOUS_TAURI_HOST_ADAPTER_V1.md)
places the first process-owning implementation in Tauri/Rust. TypeScript resolves
current task authority and compiles/cache-reads the exact bounded intent; Rust
transports it to the correlated owned CLI session. Neither PTY write nor process
start proves native consumption. Website preview, cache parity, and temporary
V1 hook tests cannot close this V2 delivery gate. Expansion retains its separate
resolver/caller/delivery requirement.

## 2. Compiled-context cache and eviction law

PostgreSQL stores the authoritative ingredients; context cache stores only a rebuildable deterministic compilation result. Cache never becomes decision, knowledge, evidence, checkpoint, permission, acceptance, or resume authority. The baseline uses two levels and no new service:

```text
L1 = bounded process-memory cache/promise dedupe
L2 = bounded PostgreSQL compiled-context cache shared across local processes/sessions
no Redis, filesystem payload cache, or provider/model cache
```

The content-addressed cache key is lowercase SHA-256 over trusted `projectId`, binding generation, output purpose, task/checkpoint/capsule identity, source-state/dependency digest, the sorted full candidate manifest (including classification, versions, digests, inclusion reasons and multiplicity affecting compiler accounting), compiler/renderer/schema versions, and limits profile. User prompt text, arbitrary query text, filenames alone, or model identity never form cache authority. Any authority, dependency, generation, purpose, version, or limits change creates a new key; old entries become unreachable for current use and are janitored later rather than mutated into a new result.

A bounded source manifest/projection records all output-affecting candidate identities, versions, digests, classification, inclusion reasons and multiplicity, plus capsule ID, dependency/source-state digests and generations needed to derive the v2 key before selection. Selected records alone cannot key considered/dropped accounting. Building/refreshing the manifest remains an authority-resolution operation; cache cannot eliminate the minimum current project/generation/freshness check.

L1 is an exact-key bounded in-memory LRU with total-entry and byte caps and in-flight promise deduplication. It is disposable on restart and has no precise durable hit accounting requirement. L2 stores a closed typed row containing key, project/purpose/generations, source-state digest, compiler/renderer/limits versions, bounded selected-identity manifest, rendered typed payload, output digest/byte count, creation/expiry state, and bounded usage metadata. Payload is allowed only because it already satisfies the durable capsule contract; raw source/evidence bodies, prompts, transcripts, stdout/stderr, unrestricted paths, and secrets remain forbidden.

Read flow is:

```text
resolve current trusted project/generation + source manifest
  → derive exact key
  → L1 lookup and payload digest/schema check
  → L2 lookup and project/purpose/generation/version/source-state check
  → hit: verify output digest/byte count, return
  → miss/reject: compile deterministically
  → idempotent L2 insert, fill L1, return
```

Concurrent equal misses may compile independently in the baseline. L2 inserts use unique key plus `ON CONFLICT DO NOTHING`; the loser reads the committed row and compares output digest. Different output for the same key is `deterministic_compilation_conflict`, not overwrite. In-process equal requests share one promise. Compile concurrency is bounded; no distributed lock is required until measured multi-process stampede justifies a short PostgreSQL advisory lock.

Cache invalidation is key/version based, not delete-all coordination. Dependency drift, decision/knowledge/evidence update, project switch, new generation, renderer/compiler change, or limits change naturally misses. Cache loss never changes truth and stale rows cannot hit a current key. Explicit deletion is reserved for security/corruption response, project purge/archive policy, and janitor eviction.

L2 eviction is reference-independent because cache is disposable. Priority is invalid/closed generation, retired compiler/renderer/schema/limits version, inactive task/checkpoint, expiry/age, then project/global byte pressure. Precise durable LRU is avoided to prevent write amplification: `last_used_at`/usage may update by sampling or coalescing, while exact LRU remains L1-only. Exact entry/byte/age caps are frozen by isolated benchmark. Cache janitor operates in bounded fair project batches and deleting cache rows never emits lifecycle truth transitions.

Failure remains fail-closed for authority:

- L1 miss checks L2; L2 miss compiles;
- cache query/write failure may compile without caching only while current authority queries succeed;
- PostgreSQL authority unavailable means no execution capsule from old L1/L2 data, even if its payload exists;
- payload schema/digest/size mismatch rejects the entry, records bounded corruption metadata, and recompiles from current authority;
- mandatory context overflow/forbidden data produces no executable cache row;
- archived/switched/wrong-project generations cannot use old entries.

Cache observability exposes bounded L1/L2 hit/miss/recompile/stale-reject counts, stored entry/byte totals, and cleanup eligibility without treating metrics as evidence. Website/debug surfaces never expose payload bodies by default. Acceptance performance reports become evidence only through the normal separate evidence lifecycle.

Acceptance fixtures must prove at minimum: same manifest yields the same key/output; authority/dependency/generation/purpose/compiler/renderer/limits changes miss; L1 loss and L2 deletion change no compiled truth; L2 survives process restart; concurrent equal compile dedupes idempotently and digest disagreement conflicts; stale/wrong-project entries reject; authority outage cannot use cached execution context; cache failure with healthy authority compiles uncached; payload forbids raw data/secrets; eviction removes only cache; old generations/versions clean first; usage tracking does not write on every hit; no Redis/filesystem/model dependency exists; and cached versus uncached compilation has byte-for-byte parity.

## 3. Graphify isolation, convergence, and context bundle law

Graphify is a provisional project-scoped structural index, not a permanent product dependency and not a binary all-or-nothing substitute for repository tools. Its only defensible unique function is bounded macro topology/dependency guidance across files/languages and structural hints for orientation/capsules. Exact/current questions remain owned by native host tools:

- file discovery: Glob;
- exact text/symbol search: Grep and LSP workspace/symbol/reference/call-hierarchy operations;
- current bytes: Read;
- change/history: Git/repo boundary;
- correctness: compiler, tests, and inspected evidence.

If a native tool answers more exactly/currently at similar cost, Graphify is not used. Removing Graphify would remove persistent topology hints, not code search or live verification. Deletion is permitted only after a representative benchmark shows that topology/capsule hints add no material recall, navigation, context, or time benefit over native tools.

The current duplicate implementation must converge to one lifecycle:

```text
bounded project file-change events
  → project graph dirty/fingerprint state
  → one-shot schedule/prepare under project+lane lease
  → isolated immutable digest bundle
  → validate project/root/schema/digest/profile/coverage/containment
  → atomic canonical publication + annotation reconciliation + cursor advance
  → bounded topology consumers
```

The schedule/publication worker path is the candidate single build authority. The legacy synchronous HTTP/child-process build, external CLI query wrapper, path/keyword search modes duplicating Glob/Grep, unconsumed `graphify-notes` mirrors, dead evidence snippet, and legacy Python installation guidance are deletion candidates subject to source-backed caller removal. Build failure keeps the previous publication and marks it `stale_risk`/`build_failed`; it never overwrites a good graph with partial/corrupt output.

Runtime storage converges under `projects/<slug>/runtime/graphify/`: disposable staging/cache, immutable bundles, one canonical current publication, and bounded metadata. Root-level tool-native `.graphify/` is non-canonical and may be removed only after the retained build path no longer depends on it. PostgreSQL stores publication/project/root identity, Graphify/profile version, source fingerprint, graph digest, counts, coverage, freshness, pointer, and lifecycle state—not the graph body.

Polyglot support is capability- and coverage-driven, not framework/domain hardcode. Registered manifests/extensions derive a language/extractor capability set; every publication reports extracted, partial, unsupported, and failed files. Unsupported languages use native-tool fallback and cannot be relabelled complete. Optional parsers are evaluated only for languages present in real registered projects and accepted with language fixtures. Shared roots may initially be scanned per project; shared/global graph optimization is deferred until measured duplication is a bottleneck.

Graphify, continuity checkpoints, project knowledge, decisions, evidence, and live repository state form one **compiled context bundle**, not one merged store or authority:

```text
continuity checkpoint  → where work paused + exact references
project knowledge      → reviewed domain meaning
active decisions       → governing choices
inspected evidence     → claim support and freshness
Graphify               → structural node/edge hints
live repo/native tools → current implementation verification
                          ↓
             deterministic bounded context compiler
                          ↓
        orientation / task capsule / Resume / discussion
```

Each layer remains independently typed, project-scoped, versioned/digested, and invalidatable. The compiler resolves exact links first, applies authority/freshness precedence, allocates a bounded budget, and emits references plus warnings. It never copies all bodies into memory, lets Graphify infer domain meaning, treats tags as proof, or lets a stale layer silently override a current one.

Navigation uses one project-owned taxonomy rather than competing Graphify, knowledge, memory, and UI tag systems. The taxonomy's canonical hierarchy is:

```text
Project
  → Domain / bounded context
  → Capability
  → Workflow or entity
  → independently addressable knowledge record
  → governing decision + supporting evidence
  → Graphify structural references
  → live source verification
```

Large projects use progressive disclosure: the website initially shows domain/capability counts and health; selecting a node reveals workflows/entities, then exact knowledge records, decisions/evidence, structural nodes, and finally current source. Higher levels are indexes/facets only; no detail is discarded, flattened into one summary, or loaded into context until selected/relevant.

Taxonomy terms are project-scoped knowledge records with stable IDs, parent/alias relations, version, provenance, freshness, and user-ratified meaning. Their normal producer is bounded discussion in the active coding host: Claude Code interprets the user's project language and proposes typed domain/capability/workflow/entity records; Nous validates schema, project binding, bounds, provenance, conflicts, and lifecycle state; the user reviews/corrects/ratifies meaning before publication. Nous core never invents a domain taxonomy and the LLM cannot self-ratify it. Graphify never owns a separate domain taxonomy. It may attach structural nodes/files/symbols to accepted taxonomy IDs as navigation mappings, with mapping confidence and source digest; uncertain mappings remain proposals for discussion. Lifecycle states (`blocked`, `stale`, `discussion_required`, `verified`) are system facets, not taxonomy tags. Structural attributes (`module`, `layer`, `entrypoint`, `generated`, `test`) are graph/repo facets, not domain tags.

All filters compose over the same subject references:

```text
project taxonomy selection
  ∩ lifecycle state/freshness facet
  ∩ structural root/module/language facet
  ∩ authority/evidence availability
  → bounded result list
```

Tags/facets improve lookup, ranking, grouping, and context selection only. They never grant authority, permission, acceptance, or cross-project visibility. New tags are not free-form global strings: domain additions follow project-knowledge discussion/ratification; deterministic structural/lifecycle facets follow their owning schemas. Aliases support human vocabulary without duplicating canonical records.

Feature growth follows the same open but evidence-driven path:

```text
user need or repeated navigation gap
  → bounded feature proposal with owner and non-goals
  → determine whether native host, knowledge, graph, lifecycle, website,
    worker, or MCP is the correct owner
  → smallest reversible shadow/prototype
  → representative multi-project benchmark and failure/isolation proof
  → keep/integrate only if value is measured
  → otherwise delete without compatibility scaffolding
```

New features may combine multiple context layers through the compiler, but may not collapse their authorities or create a generic plugin/MCP/tool surface in advance.

The repository is pinned exactly to `@sentropic/graphify@0.17.1` at `beaf891` after the isolated API/parity gate, and deterministic communities are integrated at `b04f9e5`. Future upgrade evaluation uses a representative large multi-project corpus with AST/code-first behavior, no provider/API key, no citation/source-quote enrichment, no agent-stats/transcript parsing, no installer/hook mutation, and compares schema/API parity, structural recall/false edges, deterministic output, taxonomy mapping stability, progressive-filter latency, query/context bounds, time/memory/package footprint, and context savings.

Acceptance target is `0.17.1`; failure of a gate blocks the upgrade and requires explicit adaptation or scope reduction, not silent fallback claims. Nous consumes only the accepted structural/offline capabilities. `graphify cite`, description/label provider enrichment, agent-stats, transcript parsing, direct provider backends, and Graphify-managed hooks/installers remain disabled. Later Graphify versions require the same gate; package latest alone is never sufficient.
