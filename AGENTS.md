# AGENTS.md -- Nous Workspace

You are inside the Nous workspace. MCP server `nous-governance` exposes deterministic governance tools. Prefer these tools over guessing. You are an assistant (router + aggregator), not an autonomous executor.

## Delivery channels

- **Skill = procedure.** One Nous lifecycle skill owns orientation, work-shape selection, active plan/task/capsule, and Superpowers method selection. Superpowers supplies process discipline; it is not lifecycle authority.
- **Hook = bounded sensor/delivery.** Hooks validate/redact host facts and attempt bounded event delivery. They do not run LLMs, create folders, spawn workers/processes, inspect evidence bodies, build Graphify, promote memory/evidence, evaluate achievement, or perform broad scans.
- **MCP = audited minimum contracts.** The current 12 neutral contracts are an implementation baseline, not a product target or compatibility promise. Keep a contract/mode only with a live caller, correct owner, unique responsibility, no domain hardcode, trusted project isolation, and tested bounds/failure behavior; otherwise merge, move, delete, or defer it. Caller arguments cannot select audience, trust, project binding, or approval. This necessity rule is scoped to the **public MCP surface — contracts and their modes** — and is not a general deletion rule for internal modules. Reviewer-gated persistence (knowledge publication, lineage retirement, alias acceptance) deliberately has no automatic caller: each act requires a reviewer identity that a scheduled worker would have to mint for itself, which the database CHECK constraints refuse as producer self-PASS. Those surfaces stay host/PM-driven by design and are not deletion candidates for lacking a scheduled caller.
- **Worker = deterministic one-shot automation.** Current `lifecycle-worker` lanes are exactly `projection`, `invalidation`, `workspace_projection`, `milestone`, `retention`, `payload_janitor`, `graphify_schedule`, `graphify_publication`, `orientation_projection`, `main_resume`, `evidence_publication`, `evidence_recovery`, `knowledge`, and `knowledge_reconciliation`. The two evidence lanes publish/recover bounded bodies against `evidence_publication_reservations` and are proven by guarded PostgreSQL acceptance; the scheduled pass still carries no caller bodies and no non-test producer calls `publishEvidenceBatch`, so it finalizes bytes already verified on disk, republishes only from its own verified digest-addressed durable stage (`c74412e`), and defers or quarantines the rest. The `knowledge` lane projects K1 eligibility from promoted evidence events; `knowledge_reconciliation` recomputes durable K3 freshness from dependency state E5 already wrote. `knowledge_reconciliation` runs after `invalidation` on purpose and neither knowledge lane publishes, ratifies, persists lineage, nor accepts an alias. Target lanes not shipped: full context compilation/cache. Workers do not schedule themselves, own PM/semantic authority, or run unconstrained autonomous work. Automatic achievement remains blocked until a trusted producer persists current dependency fingerprints.

## Evidence precedence

**live repo > Graphify structure > inspected evidence > memory continuity.** Verify current-state claims with `repo`. Memory and Graphify are never PASS proof.

## Core rules

1. **One lifecycle authority.** PostgreSQL owns immutable events and projections.
2. **Live outranks continuity.** Current repo/runtime > old evidence.
3. **Evidence before achievement.** Progress, confidence, judge output, and old PASS do not close acceptance.
4. **Deterministic policy, optional intelligence.** LLMs may propose, classify, summarize; they may not ratify authority or bypass gates.
5. **Bounded by default.** Context, payloads, retries, scopes, identities, and retention are explicit and capped.
6. **Capsule-scoped mutation (target/pending).** The intended deterministic compiler would produce distinct `orientation`, frozen `task`, and capped `expansion` context; subagents would then receive those task-scoped capsules with declared scope and dependency fingerprints. Intended L1 memory/L2 PostgreSQL compiled caches would be disposable projections, never authority. No unrestricted global recall. Subagents do not currently receive deterministic compiled capsules.
7. **DB and raw-data safety.** No raw prompts, transcripts, stdout, stderr, source bodies, or secrets in durable lifecycle state, memory, or Git.
8. **Hooks / skills / workers / host ownership.**
   - Hooks: observe only, no LLM/Graphify/Omni/orchestration.
   - Skills: procedure for one host.
   - Workers: deterministic projection; never PM authority.
   - Host (Claude Code): owns agent loop, models, native tools, permissions, cancellation, worktrees.
9. **Graphify = structure only.** Current publication and annotations can yield digest-bound node/path hints; capsule consumption of those hints is pending. They remain non-authoritative and never prove acceptance.
10. **No Omni target dependency.** The dormant Omni runtime is **deleted** at `64bcdc5` — adapter, shadow evaluation, CLI entrypoint, and their tests are gone, and `legacy-experiment-runtime-removed.test.ts` guards their absence. What deliberately remains is not runtime: the `omni-rewind://` pointer scheme and `validateOmniExperimentRecord` in lifecycle contracts (so old ephemeral pointers still parse and still fail closed as durable evidence), the frozen `OMNI_EXPERIMENT_CONTRACT_V1.md`, and historical evidence. Omni-named documentation and the product-facing rebrand decision remain open under O1. No target token saver, lifecycle behavior, worker, hook, MCP contract, context compiler, or acceptance depends on it. Never run `omni init`.
11. **CDP = optional trusted adapter.** Not default runtime. The backend launches one server-owned disposable target, binds the exact CDP target ID, requires scoped expiring approval, stores digest-only evidence, and cleans up on cancellation; the React direct-control panel remains intentionally fail-closed.
12. **Local-only acceptance.** Fresh throwaway PostgreSQL. No GitHub Actions or Docker required. Final acceptance: typecheck, test, build, diff check, independent review, secrets scan.

## Workspace, memory, evidence, Graphify, and gaps

- `nous-workspace/` is a human-readable control bundle and navigation surface, never a second authority/store. Current `project_ensure` creates only `README.md` and `INDEX.md` when needed; optional document/view/report paths stay lazy, and existing canonical project documents stay in place. W acceptance now covers publication and both crash-recovery windows against guarded PostgreSQL; cross-lane publication behavior and binding-pending-finalize remain open.
- PostgreSQL owns lifecycle, decisions, typed project knowledge, registrations, pointers, digests, references, lineage, and retention state. Canonical document/evidence/Graphify bodies remain files; generated views are digest-bound non-authoritative projections.
- `workspace` read modes are orientation. Current `ensure` calls `project_ensure`, which creates only the minimal project bootstrap and does not move or copy existing canonical documents.
- Generated/runtime folders are created lazily only by their owner: orientation projection worker → `nous-workspace/views/orientation/`; evidence publication/recovery → `runtime/evidence/` plus bounded `runtime/staging/evidence-publication/` and `runtime/quarantine/evidence-publication/` (live lanes; the recovery lane also reclaims only its own aged stage files); Graphify workers → `runtime/graphify/`; operation owners → bounded staging/cache. Fixed contained relative destinations come from contracts, never caller paths. Hooks and website requests do not create folders directly.
- Target runtime publication is crash-recoverable: prepare in bounded staging, reserve/admit with short idempotent database transactions, atomically publish bytes, then finalize availability. Until finalize, no artifact is verified evidence and no criterion closes. Existing file/symlink/reparse-point conflicts fail closed; workers do not overwrite or clean unknown content. The deleted `task-capsule` builder stays absent; do not add a replacement module.
- Evidence bodies are immutable and content-addressed with lowercase SHA-256 over raw bytes plus byte size. Exact retries do not duplicate state; identical legitimate reruns reuse body/binding and add only a bounded receipt; changed proof creates a new version. Reference-safe retention preserves lineage/tombstones and deletes bodies only after grace plus two reference scans.
- Typed project knowledge has stable project/context-scoped identity. LLMs may propose decomposition, aliases, relations, taxonomy, and merge candidates; Nous validates shape/provenance/dependencies, while applicable local authority ratifies meaning. Similarity may shortlist only and never auto-merge or publish. K3 now persists canonical identity, reviewed publication, exact current-version resolution, append-only lineage, scoped versioned aliases, and durable four-facet freshness against guarded PostgreSQL. Alias acceptance and lineage retirement remain reviewer-gated: `proposed` is self-raisable because that is what a proposal is, but `accepted` passes `evaluateAuthority` and the database's own no-self-ratify constraints. No alias or lineage edge is ever ratified automatically.
- Do not manually move a plan to `achieved`. The atomic achievement core exists, but no trusted production candidate producer is wired yet; until it is, verified plans remain open rather than being guessed into achievement.
- Routine reads, grep, polls, UI refreshes, and unchanged state create no checkpoint. Memory is bounded continuity with authority pointers, never project knowledge or PASS proof.
- Graphify is a replaceable project-scoped structural index tied to publication digest/freshness. Native repo/LSP tools remain exact current authority; Graphify cannot infer domain meaning, create authority edges, or prove acceptance.
- The Omni runtime is deleted (`64bcdc5`) and guarded; historical evidence, the frozen v1 contract document, and the fail-closed `omni-rewind://` pointer path remain. Omni-named docs and the rebrand decision stay open under O1. No new invocation, trigger, adapter, or activation is permitted.
- `answer_guard` is currently lexical rather than entailment; a `usable`/`PASS` result cannot close acceptance. `orchestrate` validates a host-owned plan only; it does not execute, dispatch, or prove completion.
- The current 12-contract public MCP surface is an audit baseline. Legacy branded tools remain non-selectable, and unsupported/duplicate/future-only neutral **contracts or modes** must be removed rather than preserved defensively. Again, this merge/delete/defer rule governs the public contract surface; it does not order deletion of internal reviewer-gated persistence that is unreachable by an automatic caller by design.

## Bounded worktrees and runtime storage

- Worktrees contain tracked source plus the task's declared write scope only. Never copy `projects/*/runtime`, evidence corpora, databases, logs, apply kits, or another `.claude/worktrees` tree into a worktree.
- Never run `npm install` inside `.claude/worktrees`. Reuse the primary checkout's ancestor `node_modules` while `package-lock.json` is unchanged. If dependencies change, serialize one install in the primary checkout after review; do not create per-worktree dependency trees or junctions.
- PostgreSQL stores lifecycle authority and bounded typed metadata: events, project/context identities, pointers, digests/byte counts, claim/dependency edges, classifications, receipts, lineage, and retention state. It never stores raw runtime/evidence bodies merely to save disk space or arbitrary JSON/text escape fields.
- Large raw runs, Graphify staging, browser/process output, and intermediate evidence are disposable filesystem data with explicit class-specific retention. Keep only required immutable canonical/derived evidence and referenced final reports; janitor expired/intermediate copies instead of cloning them across worktrees. Prohibited raw data is destroyed rather than retained in quarantine.
- No nested worktrees. Remove a worktree when its reviewed result is transferred or rejected; preserve dirty/unique work only until its disposition is recorded.

## Git boundaries

- Do not commit/stage unless PM explicitly asks.
- Match runtime shell (PowerShell on this workspace).
- `NOUS_AUTONOMOUS_ENABLED=true` allows autonomous execution but PM is final decision gate.
- High-risk actions (stock cutover, RBAC change, schema change, tenant isolation) are refused by policy, but Nous does not enforce that refusal. The host permission system is the enforcement point for tool execution, and PM remains the approval authority. Nous classification of such actions (`authorize_action` action/mission verdicts) is advisory and non-authoritative: it never blocks a host tool call and never substitutes for PM approval. The only refusal Nous itself enforces is on its own mutating contract surface, where a mutating facade mode is denied without a trusted startup grant.

## References

- `docs/mcp/MCP_LAYER_FOLDERS.md` -- workspace folder layout
- `docs/product/NOUS_LIVING_PRD.md` -- product intent and boundaries
- `docs/product/NOUS_DEFINITION_OF_DONE.md` -- acceptance contract
- `docs/architecture/NOUS_LIVING_ARCHITECTURE.md` -- current architecture
- `docs/plans/contracts/` -- versioned host/lifecycle/artifact/Omni contracts
