# Eight-gap lane — authorized 2026-08-31

One user message authorized eight gaps at once. That list lived only in
conversation context and did not survive compaction, so this file is the
durable tracker. **Status here is authoritative over recollection.** A gap is
marked closed only with live evidence recorded beside it; a checkpoint commit
and a passing suite are not interchangeable with a live run.

Authorizing message (verbatim, Indonesian):

> ya di buat bro K3 jembatannya, ya di buat bro sampe nomor 2 selesai, ya udah
> bro batas di longgarin kalau emagn harus longgar gak usah di paksain itu
> cuman batas warning, cache mati ya udah di buat janitornya bro hit
> endpointnya, nomor 5 tidak punya sumber hidup ? apa yang lu btuhin bro ? di
> projects/ semua ada disiut md lengkap, cursor graphify yaudah bro di adjust
> biar gak lambat, yaudah bro di kerjakan nomor 7, yaudah bro fix bugsnya bira
> bisa selesai segampang itu ^^

Source findings: `projects/nous/nous-workspace/audit/2026-08-31-five-audit-findings.md`
(gitignored workspace). That audit was produced by reading source, not by
running the product — see “Premise corrections” below.

## Status

| # | Gap | Task | Status |
|---|---|---|---|
| 1 | K3 candidate→publication bridge | #552 | **Closed** |
| 2 | Graphify hints → K5, and create annotations | #553 | **Unblocked and proven** — admission RED/GREEN on live PostgreSQL; a production annotation producer is still absent |
| 3 | Relax capsule hint node-ID grammar | #554 | **Withdrawn — premise false** |
| 4 | Compiled-context cache janitor lane | #555 | **Closed** — production wiring, positive deletion proof, review CLEAN, and all convergence gates green |
| 5 | Live sources for `ratified` / `verified` | #558 | **Both halves closed** — `ratified` via PM producer + CLI, `verified` via the promoter-transaction emit; each with live RED/GREEN acceptance |
| 6 | Graphify cursor settled watermark | #556 | **Closed** |
| 7 | Durable slug → lifecycle-ID mapping | #557 | **Closed** — resolver + drift guard; remaining sites audited, no unmeasured bug |
| 8 | Fix the bugs | — | #556 and #557 were the two real ones; 3 and 4 were not bugs |

## 1 — K3 candidate→publication bridge (closed)

Commit `ebbb366`. `publication-bridge.ts` derives the reviewer from the tier via
`publishAt()`, so clearance and tier can no longer be chosen independently — the
defect that emitted `host@B` and was refused by `evaluateAuthority` as
`insufficient_clearance:B:host`. All eleven prior unit tests passed through that
bug because none called the authority gate; the sweep test now walks the full
kind × class × review-kind space through the real gate.

Evidence: 6/6 live PostgreSQL acceptance over a real chain (project → promoted
artifact → evidence binding → K1 job → lease → K2 capsule → admitted version →
candidate receipt); 13/13 existing publication acceptance; typecheck clean;
`--lane all` shows `knowledge_publication: ok` at position 14 of 15.

Known live consequence: the lane returns `workUnits: 0` on `nous` because the
`nous` chain is dry upstream, not because it is idempotent. That is gap 5 /
#546, not a bridge defect.

## 2 — Graphify hints → K5 (unblocked and proven by execution)

The audit called this two broken layers: `buildGraphifyCapsuleHints` has only
test callers, and nothing creates a first annotation (G3 `reconcileCore` only
copies active rows onto a new digest with `ON CONFLICT DO NOTHING`, or stales
them).

Live inspection found a **third** layer, which is the actual blocker.
`validateAnnotationWrite` admits an annotation only when its `authorityRef`
resolves active, and `createGraphAuthorityResolver` reads exactly three sources.
For `nous` all three are empty:

| Source | `nous` rows |
|---|---|
| `lifecycle_projection_state` → `tasks` | 0 |
| `decision_authority_store` | 0 |
| `orchestration_submissions` | 0 |
| `graph_lifecycle_annotations` | 0 |

The graph itself is healthy: digest `07bf7841f34f…`, 1,574 nodes, published
2026-08-31T15:22. So a correct producer written today would create **zero**
annotations. Writing it now would mean shipping a lane that can only ever be
exercised with empty input.

### Unblocked by gap 5, and proven rather than claimed

Gap 5's ratification producer fills `decision_authority_store`, which is exactly
the table the resolver's `decision` branch reads
(`graph-authority-resolver.ts:73-82`). Reading that and declaring the blocker
gone would have been a claim, so it was executed instead — commit `bc89a67`,
suite `graph-annotation-authority.acceptance.test.ts`, 4/4 on live PostgreSQL:

| Step | Result |
|---|---|
| RED — annotation citing `D-DEC-553` before ratification | refused, `GRA_AUTHORITY_UNRESOLVED`, 0 rows written |
| ratify through the real CLI, drain the invalidation worker | authority row active |
| GREEN — the identical annotation | admitted, `upserted: 1` |
| the admitted annotation read as a capsule hint | one hint with its `graphDigest`/`nodeId`/`path` and a `graphify` fingerprint |
| the same node outside the capsule read scope | withheld — live authority does not widen scope |
| after supersession | the superseded ref stops resolving; no new annotation may cite it |

The RED half is the load-bearing one: without it, a passing GREEN could mean the
validator never gated on authority at all.

**Fixture correction found by this run.** The first draft used a path-shaped
node id and failed. Measured against the real published `nous` graph: node ids
are underscore SYMBOL ids (`cli_audit_event_write`) and the path lives in a
separate `source_file` field. The product was right and the fixture was wrong —
and this independently re-confirms gap 3's withdrawal, since a real corpus id
contains no character `NODE_ID_RE` rejects.

### What remains open in this gap

Admission is proven; **production annotation creation is still absent**. G3
`reconcileCore` only copies or stales existing rows, and the only caller of
`upsertAnnotations` outside tests is now this acceptance suite. A production
producer is a separate piece of work and is not claimed here.

## 3 — Node-ID grammar (withdrawn, premise false)

The audit held that the hint regex `/^[A-Za-z0-9_.:-]{1,240}$/` is strictly
narrower than the publication parser, the `VARCHAR(240)` column,
`validateAnnotationWrite`, and `VIEW_MAX_ID_CHARS`, so a node could be published
and stored and then silently dropped from capsule hints.

Measured against the real published `nous` graph (probe:
`projects/nous/nous-workspace/probes/check-hint-filters.mjs`):

- 1,574 nodes; `NODE_ID_RE` rejects **0**
- `normalizedPath` rejects **1** — the empty string, which must be rejected
- longest node id 118 chars, against a 240 bound

The grammar divergence is real in the abstract and drops nothing on the real
corpus. Loosening it would widen what reaches a capsule for no measured gain,
so it is deliberately **not** implemented. Revisit only if a real corpus
produces a node id this regex rejects.

## 4 — Compiled-context cache janitor (closed)

> Closure (2026-09-09, uncommitted working tree): the wiring described below
> exists and every verification gate has now been run serially against the
> disposable acceptance cluster — guarded PostgreSQL acceptance 221 pass / 0
> fail / 1 skipped, `npm test` 4406 pass / 0 fail, typecheck clean, build
> succeeded, `security:audit` `ok: true` (0 high, 0 medium, 1 pre-existing low),
> and independent review CLEAN. `orchestration-submissions.ts` emits `bindingGeneration`
> from the active submission; `server.ts` builds one
> `createPostgresCompiledContextCache` and passes it into
> `composeMandatoryTaskProjection` (guard amended deliberately); the key moved
> forward-only to `compiled-context-cache-key/v2` (capsuleId, dependencyDigest,
> full candidate classification, duplicates counted) over the new
> `compiled_context_cache_v2_entries` table (migration
> `2026-09-16_compiled_context_cache_v2.sql`); `validateTaskContextOutput`
> gates the L2 serve/write boundary; the `compiled_context_janitor` lane runs
> `runCompiledContextCacheJanitor` under frozen `COMPILED_CONTEXT_JANITOR_POLICY`.
> Guarded PostgreSQL proof: write→L1 hit→L2 hit with compiles:0, authority-outage
> refusal with warm L1, superseded-run row deleted (deleted=1) while two active
> plans retained (retainedEntries=2), idempotent retry deleted=0. The original
> audit text below is retained as history of why this was once blocked.


L1/L2, retention planner, delete executor, and candidate reader all have
test-only importers; no janitor lane is registered; K5 compiles without touching
the cache. `deriveTaskCacheKeyInputs` additionally requires a
`bindingGeneration` the task compiler does not emit — resolve that before
registering the lane, or the lane keys on a value that never arrives.

### Premise: measured, and the gap is upstream of the janitor

| Probe | Result |
|---|---|
| `compiled_context_cache_entries` rows | **0** |
| …per project | none |
| Production callers of `writeCompiledContextCacheEntry` | **0** (tests only) |
| Production callers of `createCompiledContextCache` | **0** (tests only) |
| Production callers of `compiled-context-candidate-reader` | **0** |
| Live producer of `bindingGeneration` anywhere in the tree | **0** — `expansion-context-compiler.ts` declares it, and nothing calls that compiler either |
| Guard on the wiring | `guards/host-control-registration.test.ts` asserts `SERVER` does **not** match `/compiled-context-cache\|createCompiledContextCache/` — *"production cache stays unwired"* |

**A janitor for an empty table with no writer would delete nothing, forever.**
The cache is unwired at BOTH ends by an explicit, tested decision, and the
server today calls `composeMandatoryTaskProjection` directly — no cache in the
path. So "cache mati, buat janitornya" is real, but the janitor is the *last*
step, not the first: a lane that evicts from a table nothing fills is
ceremony, and registering it would report healthy zero-work passes forever —
the same false-idle shape gap 7 just fixed.

Order that actually closes this: (1) emit `bindingGeneration` from the task
compile path, since without it `deriveTaskCacheKeyInputs` cannot key at all;
(2) wire the write path so rows exist — which means amending that guard
deliberately, not silently; (3) then register the janitor, which at that point
has something to collect and can be proven by rows disappearing.

Not started: step 1 is a change to a FROZEN compiler contract
(`TASK_CONTEXT_COMPILER_VERSION`), so it needs an explicit decision about
whether the frozen key schema moves or a new purpose is added beside it. That
is a design question, not a mechanical fix, and it is flagged here rather than
guessed at.

## 5 — Live sources for ratified / verified (closed)

No non-test producer exists for `lifecycle:decision:ratified` or
`lifecycle:evidence:verified`. Consequence: the invalidation lane has no live
source, and two of the milestone lane's four event types are dormant.

The user's correction stands: **the source already exists.** `projects/` holds
1,569 markdown files across sixteen projects, including full plan/decision
structure under `projects/<slug>/nous-workspace/`. Read that corpus before
writing any emitter — do not invent a producer.

### Premise: measured, and the two halves differ

The audit treated the two event types as one gap. They are not:

| Probe | Result |
|---|---|
| `lifecycle:decision:ratified` in ledger | **13 rows** — the type is emitted |
| …by source / project | ALL from `k3b-test`, `k3p-test`, `k3r-test`, `pm-controller`, every one against a **fixture** project (`k3b-e5-…`, `k4ov-authority-…`) |
| …for the real `nous` project | **0** |
| `lifecycle:evidence:verified` anywhere | **0 rows** — never emitted, by anything |
| `decision_authority_store` rows | 17 |
| `lifecycle:` types actually in the ledger | `artifact:promoted` 145, `decision:ratified` 13, `main_resume:published` 2 |

So `ratified` has a WRITE PATH that tests exercise but no production caller,
while `verified` has neither. Those need different work and should not be
planned as one item. `lifecycle:artifact:promoted` (145 rows) is the shape to
copy: `promoteVerifiedArtifact` writes the registry row, run receipt, evidence
binding, and the event in ONE transaction — which is exactly why
`host-event-projector.ts` can list it as worker-owned and merely advance the
cursor past it.

Corpus sizes, for scoping the reader: `my-monorepo` 1,226 md, `hermes` 304,
`isic` 26, `fraud-report-system` 14, `inahrsregistry` 8, `nous` 4, rest ≤3.
The bulk is one project, so a reader must be bounded per project rather than
per corpus.

### The corpus cannot be the source for `ratified` — measured, premise false

The authorizing message answered "nomor 5 tidak punya sumber hidup?" with *"di
projects/ semua ada disiut md lengkap"*. That is the third premise to be checked
against the corpus rather than assumed, and it does not hold for this half:

| Probe | Result |
|---|---|
| corpus `.md` carrying a `X-DEC-000` decision id | **5 files**, all inside `my-monorepo` |
| …with a parseable status/ratification marker (`Status:`, `State:`, `Ratified:`) | **0** |
| shape of the decision text | free-form prose under `## Decision` / `**Authority:** PM decision` |
| production emitter of `lifecycle:decision:ratified` anywhere in the tree | **0** — three consumers, no producer |
| CLI or HTTP surface that ratifies a decision | **0** (`server.ts`, `cli/*` both clean) |

So a corpus reader could only recover ratification by *interpreting* prose — and
`lifecycle/invalidation.ts` states the governing rule in its own header:

> LLM extraction stays candidate-only; only a ratified decision event
> (`lifecycle:decision:ratified`, event_class DECISION_EVENT) activates authority.

An LLM-backed corpus reader is therefore barred by contract from producing this
event, and a deterministic reader has no marker to key on. **The missing piece is
not an emitter — it is the human ratification act itself.** Nous has no surface
through which the PM can ratify a decision, which is why the only 13 rows in the
ledger are `*-test` sources against fixture projects.

That makes the remaining work a design decision, not an implementation: what
surface ratifies (CLI, MCP control, or workspace UI), and what it must capture
(`decisionId`, `rationale`, optional `supersedes`, per the payload
`milestone-worker.ts` and `decision-invalidation-worker.ts` already read).
Flagged rather than guessed at, same as gap 4 step 1.

### `evidence:verified` had no owner either — now it does (closed, `6455ae8`)

The finding as measured: `host-event-projector.ts` listed the type as
worker-owned and attributed it to "the evidence/binding lane", but
`lib/evidence/` contained **no reference to `nous_events` at all** — the lane
emitted nothing. The neighbouring entry for `lifecycle:artifact:promoted` was
accurate (`promoteVerifiedArtifact` writes the registry row, receipt, binding,
and event in one transaction), which is what made the `evidence:verified` line
read as descriptive when it was aspirational.

Unlike the `ratified` half, this one needed no new human act. The verification
already happens: `admitEvidence` grades the inspection receipt, and
`persistEvidenceBindingWithClient` records the admission in
`evidence_binding_events` — that lane's own **private** table, not the
lifecycle ledger. Nothing outside the persistence module could observe it. The
missing piece was the announcement, not the judgement, so
`evidence/evidence-verified-emit.ts` grades nothing itself and passes
`anchorOutcome` back from the same grader the binding was admitted through
rather than re-deriving it (a second derivation is a second implementation, and
the two could disagree with nothing noticing).

Wired at the same seam as the K1 eligible emit: inside the promoter
transaction, after `persistEvidenceBindingWithClient` and before COMMIT, on the
same client. Emitted after commit, a crash between the two would leave verified
evidence no consumer ever hears about; emitted before the write, it could
announce a verification that never landed. An append failure therefore rolls the
promotion back.

One deliberate divergence from the K1 hook, documented inline: a malformed
admission FAILS rather than skipping. There, skipping is right because most
promotions are simply not knowledge sources. Here the caller has already
admitted a binding, so a build failure means the promoter passed something
inconsistent with what it just wrote.

| Evidence | Result |
|---|---|
| `evidence-verified-emit.test.ts` — validated through the real `validateEventEnvelope`, `classifyMilestoneEvent`, and `planMilestone` rather than a restatement of their rules | 14/14 |
| `evidence-verified-event.acceptance.test.ts` on live PostgreSQL | 4/4 |
| …the event lands with its bounded payload, atomic with the admission | case 1 |
| …**the dormant milestone worker actually fires** and writes `Evidence <binding> verified` — not the subject-id fallback | case 1 |
| …a rolled-back promotion leaves neither binding nor announcement | case 2 |
| …an exact retry is inert (one event, one milestone) | case 3 |
| …a correction announces its own distinct verification, and `criterionClosed` stays false on both | case 4 |
| Registered suites | 30/37 → 31/38, guard 55/55 |

Case 4 is the one that pins identity: the claim, criterion, and role are
identical across a correction, so only the binding id distinguishes the two
announcements. Had identity been derived without it, the correction would have
vanished as a duplicate.

Ceiling, stated so no reader infers more: this announces admission, never
acceptance. Only the evaluator closes a criterion, and `criterionClosed: false`
is carried explicitly rather than left to inference.

## 6 — Graphify cursor settled watermark (closed)

G2 (`graphify-schedule-worker.ts`) and G3 (`graphify-publication-worker.ts`)
both select `e.id > cursor` with no watermark, and G3 advances the cursor on
that basis. Every other BIGSERIAL ledger lane carries the settled xid8 barrier
from `2026-08-28_ledger_worker_watermarks.sql`, shared through
`ledger-watermark.ts`.

`nous_events.id` is allocated by `nextval()` during INSERT — before the
transaction has an xid and long before it commits — so allocation order is
independent of commit order. A writer taking id 10 can commit after a writer
taking id 11. G3 sees 11, advances past it, and event 10 lands below the cursor
permanently: no error, no dead letter, no retry. For Graphify that means a file
change silently absent from every future graph.

Fix: reuse `WATERMARK_CURSOR_SELECT_SQL`, `WATERMARK_PROBE_SELECT_SQL`,
`watermarkDrained`, and `planWatermarkConsumption` rather than writing a fourth
definition of “settled”. Forward-only migration adds the column pair to
`graphify_build_state`.

Closed by `6b38918`. G2 is the sole observer; G3 reads the stored bound only.
If both observed they would coalesce different pages, derive different source
fingerprints, and G3 would refuse every receipt as stale — and since G3 cannot
run without a G2 receipt, one observer costs no liveness.

Live evidence on the disposable acceptance cluster
(`graphify-cursor-visibility.acceptance.test.ts`, two cases):

| Check | Result |
|---|---|
| RED, worker change stashed | cursor advanced to **805**, past in-flight **804** |
| GREEN, safety | cursor held below the in-flight id, before and after its commit |
| GREEN, liveness | cursor still reaches a committed settled event — the barrier is not a starved lane |
| graphify fake-DB suites | back to the pre-existing 1-failure baseline (`graphify-capsule-hints` #7, unrelated, confirmed by stash) |
| `tsc --noEmit -p tsconfig.architecture.json` | clean |

The liveness case is load-bearing: a lane that consumed nothing would satisfy
the safety assertion trivially. It takes two passes by construction — observe a
watermark, then consume up to it once settled — which is the same
observe-then-consume shape the other three watermarked lanes have.

Two fixture traps worth remembering, both caught while doing this:
- A `host:file:changed` payload without a valid sha256 digest is *malformed* to
  the coalescer, which routes the page down the **quarantine** branch — and that
  branch advances the cursor by design. The first RED passed for that reason
  rather than the real one. Fixtures now carry a real digest.
- The overflow fixture read the LIMIT as “the last bound parameter”. The barrier
  appends its `consumeTo` bound after it, so that shortcut broke; it now reads
  the `LIMIT $n` placeholder positionally.

## 7 — Durable slug → lifecycle-ID mapping (resolver landed)

`projects.id` is UUID and `projects.slug` is TEXT; `nous_events.project_id` is
nullable TEXT that deliberately carries either form, and `store.ts` explicitly
accepts `project_id = slug OR project_id = projects.id::text`. Mixed identity is
observed, not theoretical.

Two false-idle bugs already came from this and were each repaired locally rather
than structurally: `evidence_publication_reservations.project_id` is UUID and
the CLI passed a slug, with PostgreSQL's failure flattened into `[]` — a clean
zero-work report over a real backlog. `project-identity.ts` still returns the
slug itself for non-startup projects because `projects` has no
`lifecycle_project_id` column. Every new lane crossing into UUID tables can
repeat this until the mapping is durable.

### Premise: measured and CONFIRMED

Unlike gap 3, live measurement supported this one exactly:

| Probe | Result |
|---|---|
| `project_id` column types (public) | **46 tables UUID**, 21 TEXT |
| `projects` columns | `id` uuid, `slug` text — **no `lifecycle_project_id`**, as claimed |
| `nous_events` identity forms in use | **both**: 408 slug-form, 300 UUID-form |
| `nous` registration | slug `nous` → `890050af-f06a-4a5a-8eae-8c5dc5655afd` |
| `nous` ledger events | 392, **all** stamped with the slug form |
| slug against a UUID-keyed table | `22P02 invalid input syntax for type uuid: "nous"` |
| duplicated `SELECT id FROM projects WHERE slug = $1` | **17 call sites**, each with its own failure handling |

The 17 divergent copies are the structural argument: the same false-idle was
diagnosed twice, in two modules, and patched locally both times.

### Landed

`resolveProjectUuid` in `project-identity.ts` (`f929aa3`), with the shared
grammar guard in `a23f7f0`. It is deliberately SEPARATE from
`resolveRegisteredLifecycleProjectId`: one returns the registry UUID a foreign
key points at, the other the lifecycle key an event stream is stamped with.
Merging them would let a caller write rows no reader can find.

Three properties, each load-bearing — exact (`projects.slug` is UNIQUE, no fuzzy
matching), read-only (a publication lane must not create a project as a side
effect of publishing into it), fail-closed (unregistered → `null`; malformed
identity refused *before* any query, so caller text never reaches PostgreSQL).

Evidence: 4/4 new live acceptance — including a case asserting the raw slug
**still** raises `22P02`, so the bug being resolved away stays visible rather
than being hidden by the fix. Regression: publication worker 16/16,
publication 30/30, persistence 4/4, authority 42/42, claim-anchor 76/76,
identity resolver 6/6, grammar guard 3/3. Typecheck clean.

### Remaining — audited call site by call site, no bug left unmeasured

First consumer converged (`evidence/publication-worker.ts` now delegates instead
of keeping its private copy). The other sixteen were then read individually
rather than swept, because a mechanical replace would have been a refactor
claiming to be a fix. Outcome:

| Call site | Verdict |
|---|---|
| `knowledge/{eligible,publication-bridge,reconciliation}-worker.ts`, `knowledge/orientation-overview.ts` | **Correct today.** All four validate through `normalizeProjectSlug` — the registry authority — and check `UUID_RE` on the way out. Converging them is dedup, not a fix. |
| `reporting/alerts.ts:83` | Builds `project_id = (SELECT id FROM projects WHERE slug = …)`. An unregistered slug makes the subselect NULL and `= NULL` is never true, so the filter would silently return nothing. **Measured: `alerts` holds 0 rows**, so the behaviour cannot be demonstrated. NOT claimed as a bug. |
| `conversation/workspace-state.ts:130,207` | On an unregistered slug `projectId` stays null and the INSERT proceeds. **Measured: `workspace_sessions.project_id` IS NULLABLE, table holds 0 rows, 0 orphans.** Writing a NULL is permitted by the schema, so this is not a defect on current evidence. |
| `persistence/artifact-query.ts`, `server.ts:633`, `persistence/{artifact-lifecycle,executor-persistence-internal}.ts`, `browser-tasks/store.ts`, `events/store.ts:309` | Each returns null / handles absence explicitly. No false-idle shape. |

So the structural fix that was owed is the shared resolver plus its grammar
guard, both landed. The remaining sixteen are a dedup with no measured defect
behind it — worth doing, but it is cleanup, and calling it a bug fix would be
the same premise inflation gap 3 was withdrawn for.

## Premise corrections

Two of the eight rested on findings that live measurement contradicted (gap 3
entirely, gap 2 in shape). The audit is a careful reading of source, so its
findings are hypotheses with a file:line attached — not measurements. Before
implementing any remaining gap, run the smallest read-only probe that reproduces
its claim against live data, and record the result here.
