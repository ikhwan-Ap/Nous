# Nous — Living Definition of Done

**Status:** Living acceptance contract
**Version:** 0.2
**Updated:** 2026-08-18
**Product intent:** [`NOUS_LIVING_PRD.md`](./NOUS_LIVING_PRD.md)
**Implementation authority:** approved Nous stable-MVP master plan (operator-owned, outside Git)

> This document defines what must be proven before Nous may be called done at each product horizon. It is not a progress report and does not authorize execution. An unchecked item is open unless fresh evidence proves otherwise. Live source and runtime verification outrank this document.

## 1. Meaning of done

A Nous capability is done only when:

1. its product outcome is observable through a production path, not only a renderer, test seam, migration file, mock, or document;
2. deterministic acceptance passes against current source and current authority;
3. privacy, idempotency, concurrency, degradation, and recovery behavior are exercised;
4. evidence is reproducible and points to exact versions;
5. no open Critical or Important review finding remains;
6. failure does not silently invent progress, authority, proof, or context;
7. rollback or safe disablement is known;
8. the master plan records the accepted gate.

“Implemented,” “tests pass,” and “an agent said PASS” are inputs to done—not synonyms for done.

## 2. Evidence ladder

Every substantive slice climbs the smallest applicable ladder in order:

1. **Contract:** exact outcome, owner, trust boundary, inputs, outputs, and failure semantics.
2. **RED:** a focused test or runnable probe fails for the missing behavior.
3. **GREEN:** minimum production path makes the focused test pass.
4. **Regression:** adjacent suites prove retained behavior.
5. **Static gates:** typecheck, build where applicable, migration/schema alignment, `git diff --check`.
6. **Adversarial review:** independent reviewer verifies concrete Critical/Important claims against live bytes.
7. **Integration:** real production seams communicate; mock-only proof is insufficient.
8. **Isolated persistence:** migrations and DB behavior run only against a fresh throwaway PostgreSQL cluster.
9. **Native host:** the reference host exercises the actual adapter/CLI/protocol.
10. **Recovery:** retry, dedupe, restart, stale generation, projection rebuild, and degraded dependency behavior are proven.
11. **Curated checkpoint:** exact reviewed files/hunks only; no raw, secret, local, transfer, or test debris.

A lower rung may close a small pure function. Product-level “done” requires the full relevant ladder.

## 3. Status semantics

Each checklist item carries one status. Status is determined by live code and verified test evidence -- never by migration-file presence, task labels, or agent prose.

- `[x]` -- Done: production-path code + focused local test evidence both exist and pass.
- `[~]` -- Implemented, acceptance pending: code and unit/focused tests are green; isolated-PostgreSQL integration or native-host gate not yet closed.
- `[ ]` -- Pending: implementation incomplete, gate not started, or blocked.

The final release decision is a single conjunctive gate: every required item for the target horizon must be `[x]`. No percentage. Items at `[~]` block release.

### 3.1 Capability status at current checkpoint

| Capability | Status | Blocker |
|---|---|---|
| D1 — Contracts and public boundary | `[~]` | Pending isolated-PG contract/audience acceptance |
| D2 — Durable event and projection authority | `[~]` | Dedicated hook DB binding live; hook activation is final operator gate |
| D3 — Plan, execution, result, and race fencing | `[~]` | Fake-host races are green; one native Claude Code run pending |
| D4 — Evidence-backed achievement | `[~]` | Atomic core + workspace repair live; trusted candidate producer remains unwired |
| D5 — Decision authority and invalidation | `[x]` | Supersession/invalidation core + worker lane + authority-aware recall live |
| D6 — Memory, retention, and artifacts | `[x]` | Milestone continuity + reference-safe retention + payload janitor live |
| D7 — Verified resume | `[x]` | Main-resume publish→project→SessionStart production path live; digest+token+dedup verified |
| D8 — Graphify source lifecycle | `[~]` | G0 + G1 accepted; polyglot profile and G2–G4 acceptance gates remain open |
| D9 — Omni shadow evaluation | `[~]` | Rev 10 code accepted; activation disabled pending fresh measured corpus |
| D10 — Runtime and documentation coherence | `[~]` | React retained; CDP adapter present; acceptance pending final docs-debris cleanup |
| D11 — Final local acceptance | `[ ]` | Blocked on D1–D10 gate closure + operator-owned hook activation + UJI EKO |

## 4. Global release invariants

All must remain true at every milestone.

### Authority and execution

- [ ] The person/PM remains final authority for approval, conflict, legal/security review, and high-risk action.
- [ ] Hosts own execution, permissions, cancellation, models, native tools, and isolation.
- [ ] Nous owns durable lifecycle identities, events, projected state, decisions, evidence links, invalidation, and checkpoints.
- [ ] PostgreSQL is the only Nous lifecycle persistence authority.
- [ ] LLM, memory, Graphify, Omni, progress percentage, or old evidence cannot independently close acceptance.

### Privacy and boundedness

- [ ] Raw prompt, transcript, stdout, stderr, source bodies, credentials, and secrets are absent from durable lifecycle state, memory, canonical evidence, corpus rows, PostgreSQL result JSON, and Git.
- [ ] Stored summaries, payloads, identities, retries, scopes, and retention are bounded.
- [ ] Hooks remain fast observers and never run LLM, Graphify, Omni, orchestration, achievement, retention, or broad scans synchronously.
- [ ] Subagents receive task-scoped capsules and cannot perform unrestricted global recall.

### Correctness and recovery

- [ ] Stable idempotency and uniqueness make retries effectively once.
- [ ] Coordinator lease epoch and generation reject duplicate/stale dispatch and results.
- [ ] Projection rebuilt from the same ledger equals incrementally projected state.
- [ ] Corrupt or unavailable authority fails closed or degrades visibly; it never produces optimistic context.
- [ ] Every terminal state includes a bounded reason, evidence pointer where applicable, and next action.

### Surface and portability

- [ ] Default MCP exposure is exactly 12 neutral contracts with fixed audiences.
- [ ] Caller arguments cannot select trust, audience, or approval.
- [ ] Host-specific translation stays in adapters; shared lifecycle policy remains host-neutral.
- [ ] New hosts add capability/protocol implementations, not forks of lifecycle authority.

## 5. Stable reference product — Claude Code

The first complete product horizon is done when D1–D8 and D10–D11 close together. D9 is a measured optional gate: Omni may remain explicitly disabled and non-blocking at the stable MVP checkpoint.

### D1 — Contracts and public boundary

- [ ] Lifecycle, host adapter, artifact pointer, and Omni experiment contracts match executable schemas.
- [ ] Unknown versions, duplicate identities, invalid state transitions, unresolved evidence, and forbidden payloads fail closed.
- [ ] Every historical MCP capability has one disposition and replacement/removal gate.
- [ ] Runtime exposes the 12-contract neutral catalog to the intended audiences; legacy compatibility is explicit and bounded.

**Proof:** schema-derived inventory tests, contract tests, audience tests, exact documentation links.

### D2 — Durable event and projection authority

- [ ] Supported Claude Code host events map to bounded validated envelopes.
- [ ] Dedicated hook DB/project binding has no developer-DB or hardcoded-project fallback.
- [ ] Retry appends one effective event and reports dedupe honestly.
- [ ] Projectors serialize per authority boundary, do not skip ledger rows, and atomically commit state plus cursor.
- [ ] Full rebuild equals incremental projection.
- [ ] DB outage or malformed input leaves the host non-blocking and emits no private input.

**Proof:** focused adapter/projector tests plus direct CLI replay on isolated PostgreSQL.

### D3 — Plan, execution, result, and race fencing

- [ ] One validated active plan contains requirements, tasks, DAG, capabilities, constraints, review policy, stop conditions, and acceptance.
- [ ] One coordinator lease owns `(project, plan, run, generation)`; renewal/takeover is row-locked and monotonic.
- [ ] Each task receives a frozen capsule with declared scope and dependency fingerprints.
- [ ] Claude Code Agent/Workflow owns spawn, model, permissions, cancellation, and worktree.
- [ ] `submit_result` rejects unknown task, wrong capsule, stale generation/epoch, duplicate conflicting result, or invalid evidence pointer.
- [ ] Exact retry is inert; cancellation and partial failure remain distinct terminal outcomes.

**Proof:** fake-host races and one native Claude Code run.

### D4 — Evidence-backed achievement

- [ ] Required acceptance criteria reference current resolvable evidence.
- [ ] Deterministic, PM, security, and legal closure classes enforce their approvals.
- [ ] No blocker or stale dependency survives into `verified` or `achieved`.
- [ ] A trusted production candidate producer recomputes current dependency fingerprints before the achievement transaction atomically creates one event and one new provenance-bound checkpoint.
- [ ] Workspace movement is a retryable projection and cannot change DB authority.
- [ ] A failed transaction leaves no partial checkpoint, event, or achieved state.

**Proof:** injected rollback points, concurrency replay, pointer freshness, and isolated PostgreSQL transaction tests.

### D5 — Decision authority and invalidation

- [ ] A new ratified decision supersedes rather than erases history.
- [ ] Default recall returns only active, non-broken authority.
- [ ] Unknown, cyclic, broken, or superseded chains do not masquerade as active.
- [ ] Changed plan, decision, git/worktree, files, evidence, Graphify, or capsule fingerprint marks dependent state stale.
- [ ] Non-decision continuity may remain available on authority lookup failure but is labeled non-authoritative.

**Proof:** chain/cycle/supersession tests and end-to-end stale-capsule rejection.

### D6 — Memory, retention, and artifacts

- [ ] Routine reads, polls, grep, and unchanged status create no memory.
- [ ] Meaningful transitions create only bounded redacted continuity.
- [ ] Achieved milestones create a new checkpoint; old records are never silently upgraded in place.
- [ ] Checkpoints and evidence pointers remain resolvable and require live revalidation.
- [ ] Referenced evidence, active authority, achieved checkpoints, and decision history are excluded from automatic deletion.
- [ ] Disposable payload deletion is contained, reference-rechecked, terminal/idempotent, and leaves registry/history metadata.
- [ ] Filesystem and PostgreSQL artifact registration share deterministic replay semantics.

**Proof:** retention/janitor containment tests including path escape, replay, reference race, and rollback.

### D7 — Verified resume

- [ ] A production worker derives bounded resume input from current projected authority and checkpoint metadata without reading raw checkpoint content.
- [ ] Publication identity binds project, rendered digest, source-state digest, and renderer/publication version.
- [ ] Projector recomputes the summary digest before accepting state.
- [ ] SessionStart preserves the normal host-session event.
- [ ] Full disclaimer plus summary is exactly counted and never exceeds 1,500 tokens.
- [ ] Final context is rendered before a delivery identity is consumed.
- [ ] Each `(project, session, digest)` emits at most once; dedupe, corruption, or DB failure emits empty stdout.
- [ ] The accepted DB-claim-to-stdout crash window is documented as at-most-once until a host acknowledgment exists.

**Proof:** adversarial ASCII/CJK/token-boundary tests plus production publish → project → direct SessionStart CLI on isolated PostgreSQL.

### D8 — Graphify source lifecycle

- [ ] Graphify prepare is bounded, version-pinned, source-root-contained, and retryable.
- [ ] Prepared fingerprint/digest publication uses the accepted caller-owned transaction and advisory lock.
- [ ] Annotation reconcile verifies the transaction and lock before writes.
- [ ] A validated durable source-path → lifecycle-authority event feeds the annotation worker; capsules consume only bounded current-digest node references, source paths, and freshness.
- [ ] Missing/stale Graphify degrades structure hints and never blocks unrelated live repo verification.
- [ ] No Graphify output becomes memory authority or PASS proof.

**Proof:** prepare/publication/reconcile/capsule tests and isolated PostgreSQL publication.

### D9 — Omni shadow evaluation

- [ ] Omni remains default-off and runs only after a durable eligible completion event.
- [ ] Raw output is ephemeral authority; deterministic scanner remains required-signal authority.
- [ ] Attempt directory and Omni SQLite are isolated and removed after evaluation; failed cleanup is detectable.
- [ ] PostgreSQL stores only bounded identities, versions, digests, byte/token counts, exit/terminal parity, signal counts, latency, fallback, and verdict.
- [ ] Representative corpus includes success, known/unknown failures, warnings, diagnostics, dense output, collisions, and secret-bearing probes.
- [ ] Signal preservation, exit parity, cleanup, and raw-data scans pass.
- [ ] No automatic production promotion occurs from a shadow verdict.

**Proof:** measured corpus report and zero-raw durable-store assertions. Omni may remain disabled at MVP release if this gate is not accepted and its absence is non-blocking.

### D10 — Runtime and documentation coherence

- [ ] React retained for Tauri has no dependency on removed legacy static dashboard paths.
- [ ] Retained JSON APIs match frontend contracts.
- [ ] Optional CDP accepts only controlled provenance and explicit targets; actions are session/target/origin-bound, scoped, expiring, cancellable, and persist digest-only evidence. Thin Telegram transport remains default-off.
- [ ] Provider/account/OpenAI-compatible gateway is marked outside Nous core and gains no new core dependency.
- [ ] Active documentation describes one current architecture; historical records are labeled historical.
- [ ] `AGENTS.md` reflects accepted runtime reality and `CLAUDE.md` remains a compact pointer.
- [ ] No broken inbound references instruct restoration of deleted wrappers/configuration.

**Proof:** route/frontend tests, build, reference scan, and caller-based deletion audit.

### D11 — Final local acceptance

- [ ] Fresh throwaway PostgreSQL cluster created by the guarded acceptance harness only.
- [ ] Every migration applies in dependency order; applied schema—not file existence—is verified.
- [ ] Integrated lifecycle flow passes from plan/capsule through native execution, result, projection, achievement, memory, invalidation, and resume.
- [ ] Focused suites, one full `npm test`, typecheck, build, and diff check pass on final bytes.
- [ ] Independent review leaves no Critical/Important finding.
- [ ] Hooks are activated only at the final explicit user-owned settings gate and remain observer-safe under DB failure.
- [ ] Real UJI EKO runs last on the frozen production path.
- [ ] Secrets/debris scan excludes `.env`, local settings, worktrees, apply kits, DB files, logs, transcripts, raw output, and intermediate evidence.
- [ ] Reviewed files/hunks form a recoverable curated checkpoint; no GitHub Actions or Docker acceptance is required.

## 6. Portable multi-host product

This horizon starts only after the stable reference checkpoint is recoverable.

### D12 — Frozen host protocol

- [ ] Versioned fixtures define hello, capability advertisement, dispatch, acknowledgment, heartbeat, progress, result, cancel, cancelled, and failure.
- [ ] Framing, max bytes, redaction, correlation, lease epoch, generation, and capsule digest are exact.
- [ ] TypeScript and every new implementation match golden bytes and error codes.

### D13 — Second heterogeneous host

- [ ] A second CLI/SDK host advertises real capabilities and executes the same lifecycle plan/result contract.
- [ ] Claude-specific fields are optional or adapter-owned, never required by core.
- [ ] Two hosts cannot own the same active lease/task.
- [ ] Restart, heartbeat expiry, takeover, cancellation, duplicate result, stale generation, and resume pass.
- [ ] Core contract/acceptance tests run unchanged for both hosts.

### D14 — Cross-host continuity

- [ ] Work started in one host can be resumed by another from the same verified authority.
- [ ] Resume explains unavailable host-native capabilities rather than pretending parity.
- [ ] Evidence provenance retains which host/version produced each fact.
- [ ] No host requires importing another host adapter’s source.

## 7. Later product horizons

### Tauri control room is done when

- [ ] React runs as a Tauri shell over the same projected authority.
- [ ] Lifecycle, approvals, tasks, evidence, Graphify, Omni metrics, browser targets, and notifications are inspectable.
- [ ] UI action routes through existing authorization/contracts and cannot mutate DB directly.
- [ ] Restart reconstructs the same state from PostgreSQL.

### Orchestrated CDP is done when

- [ ] Browser sessions and targets are named and bound to a task capsule.
- [ ] Approvals are scoped, expiring, and bound to task/target/action/URL.
- [ ] DOM/text/accessibility/selection is redacted at capture time.
- [ ] Browser actions and evidence enter lifecycle projection without adding a 13th MCP contract.
- [ ] Multi-target restart, cancellation, lock, and stale-result behavior pass.

### Rust cutover is done when

- [ ] A measured bottleneck and target threshold are recorded first.
- [ ] Rust matches frozen fixtures, errors, idempotency, concurrency, and crash recovery.
- [ ] Shadow parity and isolated PostgreSQL acceptance pass.
- [ ] Cutover is one component at a time, reversible, and has no dual-write authority.
- [ ] TypeScript remains where policy or JS integrations change faster unless evidence justifies moving them.

## 8. Explicit rejection conditions

Any one rejects “done” for the affected horizon:

- production path has no caller;
- proof uses only mocks, migration-file presence, old memory, stale report, or generated graph;
- a required current-state claim is not revalidated live;
- forbidden raw/private value reaches a durable sink;
- exact retry changes state twice or a conflicting retry is silently accepted;
- stale generation/lease/capsule result is accepted;
- hook blocks host execution or uses a shared/developer DB fallback;
- LLM/Omni/Graphify/memory closes acceptance;
- a cleanup deletes unresolved evidence, authority, user-owned config, or untracked data;
- tests are green but an open Critical/Important finding remains;
- a release requires undocumented manual repair;
- documentation claims a capability that the current runtime cannot reach.

## 9. Evidence record template

Each closed gate links a compact record:

```markdown
### <Gate ID> — <Outcome>
- Product version / commit:
- Contract version:
- Exact production path:
- RED evidence:
- GREEN + regression commands:
- Isolated DB/host evidence, if required:
- Privacy/concurrency/recovery probes:
- Independent review:
- Open Minor/accepted ceiling:
- Rollback or disable path:
- Verdict: ACCEPTED | REJECTED | BLOCKED
```

Raw command output belongs only in bounded local attempt evidence and follows retention policy; the living document stores the result and resolvable pointers, not the dump.

## 10. Living-document protocol

Update this DoD when product acceptance meaning changes—not whenever a test count changes.

Each update must:

1. change `Version` and `Updated`;
2. add a change-log entry explaining the acceptance change;
3. keep stable gate IDs or publish an explicit mapping;
4. separate **required now**, **optional/deferred**, and **accepted ceiling**;
5. link current evidence rather than copying volatile logs;
6. update the PRD if the user promise or product boundary changed;
7. update the master plan separately for sequencing/progress;
8. never mark a checkbox from memory, old reports, or file existence alone.

## 11. Change log

| Version | Date | Change |
|---|---|---|
| 0.1 | 2026-08-17 | Initial backward-defined acceptance contract for stable Claude Code reference, portable multi-host lifecycle, Tauri/CDP, and measured runtime evolution. |
