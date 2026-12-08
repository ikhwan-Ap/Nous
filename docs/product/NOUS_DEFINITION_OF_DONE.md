# Nous — Living Definition of Done

**Status:** Living acceptance contract
**Version:** 2.3
**Updated:** 2026-12-07
**Product intent:** [`NOUS_LIVING_PRD.md`](./NOUS_LIVING_PRD.md)
**Implementation authority:** tracked [`../plans/NOUS_MASTER_PLAN.md`](../plans/NOUS_MASTER_PLAN.md), which is the only plan file in the tree — no operator-path mirror remains
**Canonical architecture specifications:**
- Multi-project continuity: [`../architecture/NOUS_MULTI_PROJECT_CONTINUITY.md`](../architecture/NOUS_MULTI_PROJECT_CONTINUITY.md)
- Evidence and acceptance: [`../architecture/NOUS_EVIDENCE_SPEC.md`](../architecture/NOUS_EVIDENCE_SPEC.md)
- Knowledge and decisions: [`../architecture/NOUS_KNOWLEDGE_AND_DECISIONS_SPEC.md`](../architecture/NOUS_KNOWLEDGE_AND_DECISIONS_SPEC.md)
- Context and cache: [`../architecture/NOUS_CONTEXT_AND_CACHE_SPEC.md`](../architecture/NOUS_CONTEXT_AND_CACHE_SPEC.md)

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

`npm run doctor` is a setup preflight only. Its success means no required local
setup check failed; it does not replace any rung below. In particular, TCP
reachability and executable discovery do not prove PostgreSQL identity,
migrations, native host integration, or acceptance. See the
[diagnostic scope](../../scripts/acceptance/README.md#local-setup-diagnostics).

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

An accepted rung is reusable at its exact immutable 40-character checkpoint SHA when a later delta demonstrably does not intersect that proof's bounded coverage. Carry-forward is a proof of non-interference, not an assumption: each accepted slice records changed paths, `coverageClosure`, and `invalidatedBy`; an unknown or unbounded impact fails closed to the broader applicable rung. Shared contracts/routes/types require transitive consumers plus typecheck/build; schema and PostgreSQL-client changes require the guarded disposable cluster; authority/security/durable-sink changes require the security audit and adversarial review; toolchain, lockfile, test-harness, or compiler-config changes invalidate carry-forward. Parallel slices run focused boundary checks, then one convergence pass closes the wave.

## 3. Status semantics

Each checklist item carries one status. Status is determined by live code and verified test evidence -- never by migration-file presence, task labels, or agent prose.

- `[x]` -- Done: production-path code + focused local test evidence both exist and pass.
- `[~]` -- Implemented, acceptance pending: code and unit/focused tests are green; isolated-PostgreSQL integration or native-host gate not yet closed.
- `[ ]` -- Pending: implementation incomplete, gate not started, or blocked.

The current-status table below is a capability-level acceptance summary subordinate to the tracked master plan. Detailed lists in later sections are reusable acceptance criteria; their checkbox marks are templates for the next gate record and do not independently promote status. A release decision remains conjunctive: every required capability row for the target horizon must be `[x]`. No percentage; any required `[~]` or `[ ]` blocks release.

### 3.1 Capability status at current checkpoint

Desktop checkpoints `d1b4c12` (output/reap and existing-UI bridge) and `49ef2d0`
(startup timeout) close bounded implementation slices only. Their exact heads,
checks and review ceilings are in the master plan. The real-WebView assertion
covers IPC reachability even when workspace bootstrap is unavailable; it does
not prove a usable Work session. Native `cmd.exe` exit proof does not establish
Claude startup, context consumption, descendants/crash cleanup or recovery.
H0/D1 and K4/K5 parent status remain open.

| Capability | Status | Blocker |
|---|---|---|
| D1 — Contracts and public boundary | `[x]` | Released baseline `89dc450` accepted the then-current neutral audience surface; current catalog remains subject to caller-backed keep/merge/move/delete audit with no required count |
| D2 — Durable event and projection authority | `[~]` | Dedicated hook DB binding live; hook activation is final operator gate |
| D3 — Plan, execution, result, and race fencing | `[~]` | One genuine Claude Code receipt traversed dispatch→registration→result→event→projection at checkpoint `ead4b221`. Scoped dispatch/result v2 persists host-supplied capsule/dependency identity and exact-equality fences it through result admission and atomic append; lease takeover uses the current server-resolved epoch without changing logical work identity. The deterministic task compiler and default-ON P0+P2 composer now exist, but the dependency digest remains an opaque host attestation rather than an independently recomputed fingerprint, no live outbound host adapter consumes the compiled intent, and hook activation remains separate |
| D4 — Evidence-backed achievement | `[~]` | Atomic core + workspace repair live; trusted candidate producer remains unwired |
| D5 — Decision authority and invalidation | `[x]` | Supersession/invalidation core + worker lane + authority-aware recall live |
| D6 — Memory, retention, and artifacts | `[x]` | Milestone continuity + reference-safe retention + payload janitor live |
| D7 — Verified resume | `[x]` | Main-resume publish→project→SessionStart production path live; digest+token+dedup verified |
| D8 — Graphify source lifecycle | `[~]` | Prepare/publication/reconcile/hint code + unit/PG tests exist; polyglot-profile acceptance and remaining D8 proof (capsule hint consumption, native/integrated gate) remain open |
| D9 — Historical experiment disposition | `[x]` | The runtime and dedicated executable contract are deleted and guarded; metadata-only experiment evidence remains untracked history, while deprecated inbound `omni-rewind://` is retained only to parse old ephemeral pointers and fail closed. `legacy-experiment-evidence-and-reactivation.test.ts` scans the whole tracked tree, pins historical labelling, rejects settings/hooks/config/package/routes/migrations/build reactivation, and permits pointer construction only in negative fixtures. Product, package name, and active project slug are `nous`; the Git remote is `github.com/ikhwan-Ap/Nous`. The local checkout directory retains the historical `hermes` basename, which is not project identity. Machine-global and untracked local settings remain outside repository authority |
| D10 — Runtime and documentation coherence | `[~]` | [`docs/design/mockups/nous-product-workspace.html`](../design/mockups/nous-product-workspace.html) is the approved product UI target. A structural enumeration of mockup against React source measured these as matching: the icon rail carries the same six destinations with identical labels (Work, Evidence, Structure, Health, Alerts, Checks — `src/lib/shell-design.ts` `RAIL_SECTIONS`); the three view switchers carry identical tab labels (Evidence `Ledger`/`Map`/`Checklist` in `src/pages/artifacts/evidence-model.ts`, Attention `Queue`/`Map` in `src/pages/alerts/attention-model.ts`, Acceptance `Checklist`/`Map` in `src/pages/smoke/smoke-gates.ts`); and the Browser capture pair is present with the same ordering and titles (Pen `Capture text` first, Lightning `Flash screenshot` second and disabled — `src/lib/browser-capture.ts`). Two differences are recorded rather than closed. The Details and Focus controls exist on both sides but React renders state-dependent labels (`Expand details`/`Collapse details`, `Focus the canvas`/`Exit focus`) where the mockup renders a static `Open Details` and a `Focus canvas`/`Exit focus` pair — a wording delta, not a missing control, and `src/lib/shell-panels.test.ts` pins the React strings. The mockup's bottom-panel project switcher has no React counterpart by decision: `src/components/layout/Sidebar.tsx` records that the window is the project, so no project switcher exists. Rendered-parity acceptance (Playwright across the viewport and theme matrix), current MCP necessity adjudication, and broader website/release acceptance remain open. The provider/key boundary was re-scoped at 2.3 (`Decision A`): direct inference is allowed only through the B1 binding and guarded by the confinement tests (`provider-egress-confined`, `credential-confinement`, `model-selection-confined`); until full runtime proof closes, `k2-jev-adapter.ts` is unguarded/env-only runtime rather than accepted B1 scope |
| D11 — Final local acceptance | `[ ]` | UJI EKO production seams and exact recall pass, and `docs/plans/NOUS_MASTER_PLAN.md` is tracked as the single plan file; current-plan continuity, a genuine superseded control, the full context compiler (no task-capsule builder exists), and the remaining release gates are still open. No release gate has closed |
| K0 — Knowledge foundation | `[x]` | Frozen v1 contracts, truthful evidence inspection, bounded receipt, atomic project-bound pointer+event promotion, exact replay/conflict rollback, zero-raw durable scan, and guarded isolated PostgreSQL proof passed; later artifact-identity and orientation-receipt migrations are integrated sub-slices, not K1–K4 acceptance |
| K1 — Typed candidate and eligibility contract | `[~]` | Deterministic eligibility, durable job/lease/cursor identity, evidence recheck, and settled quarantine are integrated with guarded PostgreSQL proof, and the `knowledge` lane is live in `lifecycle-worker`. The eligible-event seam sits inside `promoteVerifiedArtifact`, called by `accepted-checkpoint-producer.ts`; a runtime entrypoint for that producer has not been established by the current source audit. Upstream reachability and parent acceptance remain open |
| K2 — Bounded asynchronous distillation | `[~]` | The project-local `knowledge_dispatch` production facade now claims one server-scoped K1 lease, durably hands off its bounded K2 capsule, restores only the exact persisted capsule/fence, and accepts a bounded result under one transaction. Guarded PostgreSQL fresh-applied all 44 migrations and passed the focused claim/submit and stale/cross-project suite 2/2 with zero skips. Exact startup grants are configured; current-session restart/discovery and one genuine host-owned source-read/Agent/submit receipt remain open, so the parent gate stays `[~]` |
| K3 — Review, projection, supersession, and invalidation | `[~]` | Canonical identity, reviewed publication, exact current-version resolution, immutable lineage, scoped aliases, and durable four-facet freshness are accepted at `4260cfd`; rebuild equivalence is proven at `1d11c7651e34cc5b1a73fdbbb8b80a55d2184382`. The dispatch submit transaction now admits unpublished immutable candidates and persists bounded classification plus `discussion_required`/`review_required`/`approval_requested` attention with database-enforced `authority_granted=false`; it never publishes or ratifies, and guarded PostgreSQL proves that boundary. Genuine live-host production, E5 aggregate wiring, version invalidation, and the wall-clock ordering ceiling remain open |
| K4 — Bounded consumption and project-aware interpretation | `[~]` | Default-ON consumers and exact descriptive P2 composition are shipped at `c067f8ba50edc93090526339c70602083d870e7b`. A scoped flags-on disposable-PostgreSQL pilot used synthetic semantic fixtures through real production persistence/callers, applied all 42 migrations, and passed 6/6 overview plus 13/13 mandatory-authority assertions with zero skips. The exact-HEAD Hermes pointer-metadata pilot at `7a99e0fd05a2ad30243153d2e92ac867cfe86c02` found 0/20 overlap and 20 degraded runtime/untracked pointers; real composition produced P0=4 and P2=0, invoked K4 without projecting an overview, and kept `activationEligible=false`. It proved enabled mechanics and honest absence—not learned Hermes semantics. The controls default ON in code under PM direction for the live trial; that code default is not parent activation acceptance, which stays open. The historical 42-migration receipt and `activationEligible=false` evaluator result remain historical only. The current tree carries 49 migrations. Remaining: measure the authorized read-only `my-monorepo`, `routersmartpos`, and `fraud-report-system` corpus, fix observed defects, and complete genuine host delivery |
| K5 — Deterministic context compiler and cache economy | `[~]` | Pure orientation/task/expansion compilers and default-ON P0+P2 composition are integrated. Exact-key L1/L2 cache is accepted at `1c7223ce6323a0b4f677a5ea75f3f90675c65323`; bounded retention planning at `3a527e7e2c9d13b94c297b9eb6c2dd71ae9deadc` and project-scoped PostgreSQL execution at `6255622b040273b8ce680608e8011e32e665e9e4` are shipped. The task-scoped authority-first v2 cache caller, candidate reader/input derivation, policy owner and registered janitor are integrated at `a27275f`. Remaining: expansion resolver/caller/delivery, native Tauri host consumption and representative parent acceptance |
| B1 — Operator-supplied inference credentials (BYOK) | `[ ]` | Re-scoped 2.3 (`Decisions A, C, 1–4, 8, 10`): Nous is caller of record for its Jev lane; Rust (Tauri host) owns OS keychain custody (applying strictly to Tauri-spawned K2 runs via `k2-dispatch-once.ts`; standalone `architecture/src/mcp-server.ts` stays `process.env`-only); non-empty env wins over keychain; headless Linux = env-only with zero file fallback; visible/toggleable/recorded fallback bounds (`OQ-1` final: ACP desk `autoFallbackEnabled` default `true`, visible/toggleable/recorded; K2 fallback still needs a passing calibration receipt); confinement guards land at `WP-02`. Native OS credential-store round trips stay explicitly **`UNPROVEN`** across Linux Secret Service (requires self-provisioned `dbus-run-session -- gnome-keyring-daemon --unlock` cross-process proof), Windows Credential Manager, and macOS Keychain |
| H0-ACP — ACP desk (`grok-build`, `cursor-agent`, `agy`) | `[~]` | Rust ACP client drives `grok-build`, `cursor-agent`, and `agy` (`src-tauri/src/acp/`); workspace containment, non-blocking `session/request_permission` (`Decisions B, 5`), removal of Grok `--always-approve` (`Decision 6`), operator-window IPC switches (`permission_policy_changed`), and live `cursor-agent` real-turn proof remain open across `WP-04`..`WP-18`. **`grok-build` is labeled `mock-proven only` (live approval parity `UNPROVEN`; `OQ-7` final: `WP-05` acceptance held until a live `grok` smoke passes or Adit waives it; `grok` 1.0.104 is installed but not signed in and Grok is deferred by owner on 2026-12-07)** Update 2026-12-08: OQ-7 waived by Adit (mock-only proof accepted; live grok smoke deferred), see [`docs/carbon-plan/inputs/adit-oq7-waiver.md`](../carbon-plan/inputs/adit-oq7-waiver.md). |

### Desktop shell proof ceiling — 2026-09-09 (historical; the ACP desk is tracked under H0-ACP)

The existing React build mounts in the real Tauri WebView. A bounded native smoke
checks local epoch/control IPC, refusal of an unadmitted start and rejection of
external navigation, then cleans only its owned test process/profile. This closes
none of the parent H0/K5 or release rows. The later `6db95bd` checkpoint binds
V1 admission through a rotating user-directory endpoint; its cross-language
fixture uses a stub resolver. V2 context and resume remain refused. The pane now
binds the execution the server admits: recent-work carries the canonical
execution from the event's own subject, and the pane — never the lifecycle
canvas — asks `GET /api/host-control/admission-status` for that one id. The
controls send through a gate that re-checks the same availability they render,
and an accepted response advances the session while a refusal moves nothing.
That path is proven by tests and by a packaged build that correctly refuses;
with no lifecycle service reachable the desktop stops at its service-unavailable
screen rather than offering controls. An accepted control against a live
admitted execution, bounded output/reap, normal-exit/crash recovery and exact
compiled-context consumption still need current integration proof.

Later on `main` (through `1e5e610`): a `schemaVersion` `2` start is admitted on
`/api/host-control/admission/start` when the active project root is resolved, the
CLI's `SessionStart` hook collects the task context from
`GET /api/host-control/start-context`, and the Rust host polls start readiness and
promotes the launch with `startup_ready`. Still open: PTY resume
(`/admission/resume` returns `resume_unavailable`), live Claude CLI PTY acceptance
and consumed-byte proof, process-tree crash-recovery proof, and expansion
delivery.

See [reproduction procedure](../plans/contracts/NOUS_TAURI_HOST_ADAPTER_V1.md#7a-local-desktop-development-and-shell-proof).

## 4. Global release invariants

All must remain true at every milestone.

### Authority and execution

- [ ] The person/PM remains final authority for approval, conflict, legal/security review, and high-risk action.
- [ ] Hosts own execution, cancellation, native tools, and isolation. A coding harness owns its own model/tool loop; Nous never runs one for it.
- [ ] Permission decisions belong to the host side: the Tauri/Rust ACP client (or the harness's native prompt on PTY) decides, never Nous core, the MCP surface, or TypeScript lifecycle services. Agent harnesses, untrusted repo content, and the website preview cannot change, widen, or bypass permission policy; only authenticated Tauri operator-window IPC may update operator-visible switches (`Decision 10`), emitting `permission_policy_changed`. Nous may record bounded facts about a decision (see `H0-ACP`) and nothing else.
- [ ] For lanes Nous itself calls (K2/K3 Jev lane paired with deterministic prefilter and calibration set, `B1`), Nous is the caller of record: it may choose the model through one confined module and receives host-injected credentials from the Rust OS credential store when spawned by Tauri (non-empty env overrides keychain), under `B1`'s bounds. No other lane gains a model call.
- [ ] Nous owns durable lifecycle identities, events, projected state, decisions, evidence links, invalidation, and checkpoints.
- [ ] PostgreSQL is the only Nous lifecycle persistence authority.
- [ ] LLM, memory, Graphify, progress percentage, or old evidence cannot independently close acceptance.

### Privacy and boundedness

- [ ] Raw prompt, transcript, stdout, stderr, source bodies, credentials, and secrets are absent from durable lifecycle state, memory, canonical evidence, corpus rows, PostgreSQL result JSON, and Git, and do not cross a network boundary by default. The one sanctioned exception is a provider key read from the Rust-owned OS credential store (or its named non-empty environment override) and sent only as the authorization header to its own declared B1 endpoint; it is never written to a plaintext file, row, log, evidence, projection, error message, or API response. Raw permission requests (paths, commands, tool titles, `rawInput`, `optionId`s) are likewise absent from `nous_events`.
- [ ] Evidence storage enforces closed `metadata_only`, `durable_bounded`, `ephemeral_input`, and `prohibited` behavior; prohibited bodies are destroyed rather than retained in quarantine, and metadata is the default disclosure surface.
- [ ] Stored summaries, payloads, identities, retries, scopes, and retention are bounded.
- [ ] Hooks remain fast observers and never run LLM, Graphify, orchestration, achievement, retention, or broad scans synchronously.
- [ ] Subagents receive task-scoped capsules and cannot perform unrestricted global recall.

### Correctness and recovery

- [ ] Stable idempotency and uniqueness make retries effectively once.
- [ ] Coordinator lease epoch and generation reject duplicate/stale dispatch and results.
- [ ] Projection rebuilt from the same ledger equals incrementally projected state.
- [ ] Corrupt or unavailable authority fails closed or degrades visibly; it never produces optimistic context.
- [ ] Every terminal state includes a bounded reason, evidence pointer where applicable, and next action.

### Surface and portability

- [ ] The MCP surface is the smallest justified set: every **public tool/mode** has a live caller, correct owner, unique responsibility, project isolation, and acceptance; compatibility-only, duplicate, hardcoded-domain, and future-only surfaces are removed or deferred. This test governs the public control plane; internal reviewer-gated persistence whose authority model forbids an automatic caller is not judged by it.
- [ ] Caller arguments cannot select project binding, trust, audience, or approval.
- [ ] Host-specific translation stays in adapters; shared lifecycle policy remains host-neutral.
- [ ] New hosts add capability/protocol implementations, not forks of lifecycle authority.

## 5. Stable product — harness-neutral lifecycle with Claude Code reference proof

The first complete product horizon is done when D1–D8 and D10–D11 close together. D9 records historical experiment disposition only: the retired runtime is deleted, is not a target dependency, and its remaining historical evidence is never rewritten.

### D1 — Contracts and public boundary

- [ ] Lifecycle, host adapter, and artifact pointer contracts match executable schemas. The retired experiment has no current executable contract or validator.
- [ ] Unknown versions, duplicate identities, invalid state transitions, unresolved evidence, and forbidden payloads fail closed.
- [ ] Runtime exposes only the tools/modes that survive the source-backed MCP necessity audit; removed branded, legacy, duplicate, compatibility-only, and no-caller surfaces cannot re-enter through arguments or startup configuration.
- [ ] Contract, catalog, policy, handler, documentation, and runtime counts stay derived from one current surface rather than a retained historical capability ledger; no particular count is required.

**Proof:** contract/catalog drift tests, audience-policy tests, removed-surface regression tests, and exact documentation links.

### D2 — Durable event and projection authority

- [ ] Each supported adapter maps its declared host events to bounded validated envelopes; the completed Claude Code mapping is the first reference proof, not a core requirement for every harness.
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
- [ ] For harness-driven tasks the selected harness owns its native model/tool loop, process cancellation semantics, and isolation, and the host adapter owns permission decisions (native prompt on PTY; Tauri ACP client under `H0-ACP`); Nous owns canonical orchestration identity and lifecycle. Nous-called semantic lanes are governed by `K2` and `B1`, not by this row.
- [~] `submit_result` rejects unknown task, wrong host-attested capsule/dependency identity, stale immutable generation, duplicate conflicting result, or invalid evidence pointer; the transactional appender fences the current server-resolved lease epoch. The dependency token is not yet independently recomputed from a Nous-compiled task capsule.
- [ ] Exact retry is inert; cancellation and partial failure remain distinct terminal outcomes.

**Proof:** fake-adapter races plus the completed Claude Code reference run; release requires one accepted adapter path, while portability later requires a second heterogeneous adapter.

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

### D7 — Fresh start and verified resume

- [ ] A registered project can enter the canonical lifecycle through fresh orientation/discovery without a checkpoint; a missing, stale, blocked, or rejected checkpoint never blocks this path.
- [ ] A local website can display project-scoped progress, pending/running/blocked/failed/discussion-required state, checkpoint class, worker health, notifications, and next safe action from bounded PostgreSQL projections; progress is visibly distinct from verification and achievement.
- [ ] Desktop Continue submits bounded identity through window-scoped Tauri IPC; the TypeScript bridge resolves current admission/context and Rust controls only its owned CLI. Callers cannot supply arbitrary command, executable, root, environment, model/provider setting, credential, or native handle. Operator-declared B1 bindings and provider switches are set only through the dedicated operator-window settings IPC surface (`Decision 10`) and never ride a Continue/start request. The website previews this request contract. Existing `/api/host-control` resolution/start-intent seams remain fail-closed without a bound adapter; the new Rust bridge and native consumption must be proven, not inferred from the temporary V1 hook fixture.
- [ ] Lifecycle task progress comes only from the trusted project-scoped lifecycle projection. Any retained browser-adapter queue is separately labelled, cannot appear eligible as lifecycle work, and applies explicit stale-row retention/disposition.
- [ ] Task, evidence, and activity reads validate trusted project/binding plus `projectId`; no process-global project switch or task-ID-only lookup can cross projects, and terminal `failed` work is not counted open or resurrected.
- [ ] Nous supplies bounded current work state; the selected harness revalidates repository, plan/task, decisions, blockers, evidence, and state digest before continuing. Native session resume is optional, and stale state opens orientation/discussion rather than auto-execution.
- [ ] Hooks never start harnesses or workers; adapter-specific startup delivery only binds/delivers precomputed continuation, and the local host or explicit OS scheduler may invoke one-shot workers.
- [ ] An open non-running task creates a project-scoped `pause` checkpoint with `maySupportPass: false` before switch; running cross-project work requires a separate session.
- [ ] A production worker derives bounded resume input from current projected authority and checkpoint metadata without reading raw checkpoint content.
- [ ] Publication identity binds project, rendered digest, source-state digest, and renderer/publication version.
- [ ] Projector recomputes the summary digest before accepting state.
- [ ] Adapter startup delivery (Claude Code: `SessionStart`) preserves the normal host-session event.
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

### D9 — Historical experiment disposition

- [x] The experiment runtime is deleted at `64bcdc5` and excluded from target workers, hooks, MCP, context compilation/cache, token economy, acceptance, and production dependencies; `legacy-experiment-runtime-removed.test.ts` guards the banned identifiers and deleted paths.
- [x] Safe cleanup removed obsolete **documentation and executable-contract** claims without running `omni init`, restoring triggers, or retaining raw attempt/SQLite data. The dead record validator, its tests, and the obsolete frozen contract document are deleted; `legacy-branding-docs-removed.test.ts` holds current docs to the bounded negative/history allowlist. The deprecated inbound `omni-rewind://` token remains only as a fail-closed compatibility parser and is not a production target.
- [x] Accepted metadata-only experiment evidence remains labelled historical and is not rewritten or presented as current product capability. `legacy-experiment-evidence-and-reactivation.test.ts` proves the corpus stays untracked runtime history and every tracked mention remains historical/negative/compatibility-only.
- [x] No inbound reference, settings path, hook/config wrapper, package script, route, migration, or compatibility wrapper can reactivate the retired experiment runtime or treat its verdict as authority/PASS. The same whole-tracked-tree guard pins `omni-rewind://` as inbound-only and permits construction only in negative fixtures.

**Accepted ceiling:** tracked repository surfaces are closed. The whole-tree guard scans tracked source, documentation, settings, hooks/config, package scripts, routes, migrations, build config, and compatibility emitters; focused lifecycle regression confirms the retained inbound parser still fails closed. Machine-global configuration and untracked local settings remain outside repository authority and are never claimed by this gate. Historical evidence bytes remain untracked and are not rewritten. The product and package name read Nous; the Git remote reads `github.com/ikhwan-Ap/Nous`; the deprecated inbound `omni-rewind://` token remains compatibility-only and the local `hermes` checkout basename is not project identity; the dead experiment contract remains deleted.

**Proof:** caller/reference/settings scan, removal regression, historical-evidence link check, and zero-raw durable-store assertions.

### D10 — Runtime and documentation coherence

- [ ] React reaches the approved target in [`docs/design/mockups/nous-product-workspace.html`](../design/mockups/nous-product-workspace.html) without removed dashboard paths; the website preview and Tauri desktop consume the same lifecycle and harness-adapter semantics without creating another state model. Current React is partial and does not yet satisfy this criterion.
- [ ] Retained JSON APIs match frontend contracts.
- [ ] Optional CDP accepts only controlled provenance and explicit targets; actions are session/target/origin-bound, scoped, expiring, cancellable, and persist digest-only evidence. Thin Telegram transport remains default-off.
- [ ] **Superseded 2.3 (2026-12-07):** the 2.2 wording ("direct inference, provider URLs/API keys … absent") is replaced by the three criteria below and by `B1`. Historical text is in the 2.2 change-log row.
- [ ] Live provider/account/model discovery, model ranking or price/latency routing, aliases/lineups, branded or OpenAI-compatible gateways *served by Nous*, and neutral compatibility wrappers remain absent from Nous-owned runtime, UI, contracts, and configuration. Nous is not a gateway for anyone else.
- [ ] Direct inference exists only for the declared K2/Jev lane (`B1`): exactly one outbound HTTP client module under `architecture/src/lib/knowledge/`; provider URLs come only from operator-declared binding configuration, never source constants; provider keys live only in the Rust-owned OS credential store (or the non-empty named env override) behind one credential boundary, never in a plaintext file, database row, log, evidence, projection, error message, or API response (UI/API return only a `configured` boolean + `activeSource`). Keychain custody applies strictly to Tauri-spawned K2 runs; standalone `architecture/src/mcp-server.ts` remains `process.env`-only.
- [ ] Model selection is confined to one module and chooses only among model ids the operator declared or a checked-in static list; it performs no network discovery. Nous is the caller of record for that lane, and every call writes a payload-free receipt (`B1`).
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
- [ ] The accepted checkpoint is recoverable from `main`; unfinished flow debt continues on one named development branch rather than accumulating competing long-lived branches.

## 6. Post-stable evidence-to-knowledge product

This horizon starts only after the stable checkpoint is recoverable. It is not required for the stable reference release and cannot retroactively change its evidence.

Checkbox marks in K1–K3 below record accepted criteria at pushed checkpoint `4260cfd` and remain subordinate to the §3.1 capability rows. A checked criterion never promotes its parent lane, and no K4 criterion may be marked from K3 evidence.

### K1 — Typed candidate and eligibility contract

- [ ] Eligible durable events name an inspected evidence pointer, source digest, project identity, source class, and bounded distillation reason; hooks never read source bodies or invoke a model.
- [ ] Artifact identity uses streamed lowercase raw-byte SHA-256 plus byte size; exact retry, legitimate same-result rerun, separate claim binding, and successor proof have distinct deterministic identities.
- [ ] Markdown, JSON/OpenAPI, source, and test-report claim anchors use frozen standards-first selectors and context digests; duplicate, missing, incompatible, or ambiguous anchors fail closed without fuzzy matching.
- [x] Candidate admission distinguishes `exact_duplicate`, `alias_candidate`, `related_distinct`, `conflict_or_ambiguous`, and `new_concept`; semantic similarity may shortlist only. Integrated at `93157bf`.
- [ ] Candidate schema uses closed universal kinds for glossary term, entity, relation, workflow, workflow rule, capability, constraint, requirement, acceptance obligation, architecture driver, risk, open question, and assumption; concepts and assertions remain separate.
- [ ] Every candidate carries project identity, source references/digests, governing authority references where applicable, dependency identities, schema/adapter/protocol/capsule/result-contract versions, confidence metadata, and bounded validation state; raw prompts remain absent.
- [ ] Deterministic validation rejects unknown versions/kinds, missing provenance, oversized/deep values, forbidden raw-content keys, bare secrets, invalid project bindings, and candidates that claim approval or current PASS.
- [x] Ineligible, duplicate, stale, unavailable, or unsupported sources produce a stable noop/degraded/rejected outcome without model execution or durable raw leakage; poison events settle into a bounded idempotent `knowledge_eligible_quarantine` marker that copies no payload.

**Proof:** contract/validator tests, eligibility replay tests, forbidden-sink tests, and exact event-to-job identity fixtures. Accepted evidence through `bd224a0`: `knowledge-job-persistence.acceptance.test.ts` and `knowledge-eligible-event.acceptance.test.ts` on the guarded cluster. Parent K1 additionally requires a non-test caller of `promoteVerifiedArtifact`, which does not exist — the §9 rejection condition "proof uses only mocks" does not apply to these guarded-cluster suites, but "a production path has no caller" is not yet cleared upstream of the emission seam.

### K2 — Bounded asynchronous distillation

- [ ] A separate asynchronous semantic worker claims one eligible job with stable idempotency, lease/attempt identity, bounded source bytes, timeout, candidate count, and retry ceiling; it does not turn the deterministic lifecycle worker into an LLM pipeline.
- [ ] Source bytes and model request/response exist only in contained ephemeral attempt storage or memory and are removed after deterministic validation; PostgreSQL stores typed candidates or rejection metadata only.
- [x] Structured model output cannot select trust, audience, approval, lifecycle status, evidence freshness, or publication state. At `c2342f6df484e78d97b46543a9f9cd45c17bd1e0`, the frozen v2 validator returns `candidate` proposals only, and the transport cannot promote, publish, or accept any of them. A producer may raise one bounded `discussion_required`, `review_required`, or `approval_requested` marker with a closed reason; K3 preserves it as pending attention even when identity classification is deterministic, while `authorityGranted` remains false.
- [ ] Model failure, malformed output, timeout, cancellation, and cleanup failure are observable and cannot publish partial project knowledge. Logic is proven against an injected adapter; with no adapter bound the transport is `unavailable` and fails closed, so live-host behavior is unproven.
- [~] Exact replay is inert; conflicting source/model/schema identities create a new versioned attempt rather than overwriting prior history. Durable capsule identity is proven at `2d6e40e`; the project-local PostgreSQL/MCP caller now restores and validates the exact capsule/fence transactionally. Genuine Claude-owned semantic execution and receipt remain open.

- [ ] The Jev/System One lane is an LLM in the K2/K3 slot behind the existing `K2SemanticAdapter` seam, called by a Nous worker (Nous is caller of record, `B1`). It proposes candidates only; all K2 bounds above apply unchanged (`authorityGranted=false`, no trust/audience/approval/publication selection).
- [ ] A deterministic prefilter runs before any model call and settles ineligible or low-value jobs with a stable noop reason and no model execution; only jobs that pass it reach the model.
- [ ] A versioned labeled calibration set (metadata-only, no raw source bodies in Git) measures the lane against the prefilter alone: recording sample count `n`, enforcing `n >= n_min` (`100`, `>= 10` samples per ECE bin) plus 95% Wilson/bootstrap CIs and keeping live auto-triage default-off until calibrated. Below `n_min`, or with no set present, auto-triage stays disabled (`insufficient_sample`, `requiresReview = true`). Calibration outputs record digest-bound receipts, never acceptance by themselves.

**Proof:** injected-runner tests, malformed/adversarial structured-output corpus, cleanup containment, retry/concurrency tests, zero-raw durable-store scans, and guarded PostgreSQL `knowledge-dispatch-runtime.acceptance.test.ts` over all 44 migrations. The real project-local claim/submit caller now exists; parent K2 still requires one genuine Claude-owned source-read/Agent/submit receipt after MCP reload.

### K3 — Review, projection, supersession, and invalidation

Marks below record the accepted state at pushed checkpoints `4260cfd` and, for rebuild equivalence, `1d11c7651e34cc5b1a73fdbbb8b80a55d2184382`. The parent gate stays `[~]` on the two remaining `[~]` dependency criteria (E5 aggregate wiring and version invalidation), not on rebuild equivalence, which is now proven, and not on resumable invalidation, which is persisted and proven bounded at `9299bbc`.

- [x] Validated candidates remain non-authoritative until deterministic publication rules or explicit lifecycle review/ratification accept the applicable record class; Tier A mechanical, Tier B project-semantic, and Tier C explicit high-impact authority remain distinct.
- [x] Producer, proposer, inspector, reviewer, promotion transaction, and acceptance evaluator cannot collapse into producer self-PASS. `evaluateAuthority` refuses an automatic actor at an explicit-approval tier, refuses an LLM-backed actor outright, and refuses a reviewer who is also the proposer; `knowledge_publications`, `knowledge_lineage_edges`, and `knowledge_aliases` each carry their own no-self-ratify CHECK.
- [x] Published records are small, independently addressable, versioned, project-bound, provenance-linked, dependency-aware, and never one opaque project-summary blob.
- [x] Ratified decisions remain in the decision authority; project knowledge references them and cannot create, approve, or supersede them.
- [~] Typed project-scoped dependency edges are acyclic and knowledge participates in E5's existing graph. The pure bounded aggregate derivation is accepted at `f129da9f63d1f43e1c128b3dc347e64252de9689`; it remains unwired — no non-test module imports it. Resumable `invalidation_pending` is now persisted and its bounded continuation is proven against real PostgreSQL: a chain deeper than one pass budget converges instead of pinning the cursor, a single wide node never exceeds its declared budget, and an over-budget radius converges over the permissive dependent ids ingest actually admits (`9299bbc`). Aggregate-comparison wiring is the one remaining step before this criterion can close.
- [~] Changed source digest, governing decision/premise, schema/parser/runner/inspector/sanitizer version, or project binding marks only reachable dependent records and compiled capsules non-current before retrieval. Source and governing-decision paths are proven, including reconciliation consuming the state E5's existing invalidation worker wrote; parser/runner/inspector/sanitizer version invalidation remains open under E5, and there are no compiled capsules yet.
- [x] Knowledge freshness exposes source, authority, implementation-alignment, and terminology facets; conflicting live implementation creates `implementation_drift` without rewriting normative intent.
- [x] Supersession/correction/revocation preserves predecessor and rationale; rejected/stale history stays auditable while affected criteria reopen and historical achievement remains distinct from current assurance. Lineage is immutable — UPDATE and DELETE are refused by the database — and a record an earlier committed plan made historical cannot be revived by a later plan.
- [x] Graphify contributes digest-bound source structure only, and memory records continuity only; neither becomes project-knowledge publication authority.
- [x] Full-matrix guarded PostgreSQL rerun and projection rebuild equivalence for the knowledge tables against the current migration set. Ratified derived-baseline semantics at `9fb9153f8aa37351328813eaaffdb8e125a60f05`: the composition baseline is reconstructed from append-only `knowledge_publications`/`knowledge_record_versions` (never trusted from the disposable projection), so deleting `knowledge_freshness_state` and reconciling reproduces the incremental rows byte-for-byte — proven by `deepEqual` over all 13 projected columns on the guarded cluster, with a rebuild never clearing a stale parent. Independent review then confirmed same-version parent republication could still move the baseline; closed at `1d11c7651e34cc5b1a73fdbbb8b80a55d2184382` by anchoring at the FIRST publication of the current version (RED observed: republished parent flipped stale→current; GREEN: 16/16 acceptance including rebuild equivalence after republication). Full matrix rerun after both changes: `acceptance_pass`, 42 migrations, 26/26 postgres + 7/7 logic, zero skips, `honest: true`. Declared ceiling: baseline ordering anchors on wall-clock `published_at` (`clock_timestamp()`, non-monotonic); a backwards clock step can hide a changed child; closure requires a monotonic ordering column behind a separate migration gate.

**Proof:** review-state tests, transaction/idempotency tests, dependency traversal and cycle tests, source/decision invalidation, and isolated PostgreSQL rebuild equivalence. Accepted evidence at `4260cfd`: `architecture/src/lib/knowledge/__tests__/knowledge-parent-lifecycle.acceptance.test.ts` on the guarded cluster, plus the alias, lineage, freshness-reconciliation, publication, resolution, and reconciliation-worker suites, with migration `2026-09-07_knowledge_lineage_alias_freshness.sql` verified through the applied-schema manifest.

### K4 — Bounded consumption and project-aware interpretation

The historical checkpoints through `8f0aafa`, `e374d36843da05ef68d46e2b9f42d70d03786618`, and `bb575ab4d05ff22bf07f6d178c3ee4a921aa0beb` were accepted while the consumers were default-off. Checkpoint `c067f8ba50edc93090526339c70602083d870e7b` makes overview, mission advisory, mandatory task, and mandatory orientation default-ON for the active live trial, with explicit disable retained. The parent gate stays `[~]`: genuine live-host consumption, authorized multi-project corpus proof, and measured quality/provenance/recall/capsule-size/fallback/latency/cost thresholds remain open.

- [~] Adapter startup delivery (Claude Code: `SessionStart`) injects only a precomputed bounded orientation projection; it performs no evidence scan, Graphify build, distillation, or model call. Guarded disposable-PostgreSQL proof at `e374d36843da05ef68d46e2b9f42d70d03786618` covers the caller's default-off zero-SQL path, project isolation, 64-plus-sentinel ceiling, no 65th resolution, and deterministic read-only behavior. This remains `[~]` because genuine default-ON live-host consumption remains open.
- [~] A pure frozen `task` compiler (`compileTaskContext`) and bounded mandatory-witness projection composer (`composeMandatoryTaskProjection`, flagged `NOUS_MANDATORY_CONTEXT_TASK_ENABLED`, default-ON with explicit disable) enforce item/byte/char caps, mandatory P0–P2 retention, and whole-tier optional drop in fixed order. At `bb575ab4d05ff22bf07f6d178c3ee4a921aa0beb`, a narrow task-record adapter consumes the accepted K4 mapper so exact descriptive knowledge enters as current P2 after four role-distinct P0 witnesses; durable knowledge UUID never becomes lifecycle/task identity. The task and overview controls remain independently flag-gated and are both enabled in this checkout's trial; guarded PostgreSQL proves production overview resolution into P0+P2 and retains the explicit-disable P0-only/zero-knowledge-SQL fallback. Canonical host resolution preserves validated task identity; server-owned composition runs only after project/session/admission validation, refuses malformed/cross-project resolved bodies, and reaches a revalidated metadata-only v2 start intent while disabled behavior retains v1. **Open:** web/dev binds no outbound host adapter, so no live host consumes the intent; authorized multi-project corpus measurement, expansion delivery, cache wiring, and parent closure remain open. The deleted legacy builder stays deleted.
- [~] Mission interpretation may consume current validated project knowledge, but deterministic universal safety rules, facade policy, lifecycle authority, and host permissions remain final. The ratchet is built and total at `c1838fb`: the advisory vocabulary is closed, admits only `elevated` / `unspecified` risk with deliberately no value meaning "safer", rejects extra fields so a caller cannot smuggle a verdict or activation flag, and treats an unranked verdict as maximally restrictive so an unmapped value can never loosen the gate. Through historical checkpoint `8f0aafa`, both live mission classifiers shared one default-off, fail-soft production caller that reads only the validated published orientation manifest; it can only raise the restriction floor and never enforces a host permission. Checkpoint `c067f8ba50edc93090526339c70602083d870e7b` makes the caller default-ON with explicit disable retained. This remains `[~]` because authorized multi-project corpus behavior and measured thresholds are unproven; the advisory never becomes permission or authority.
- [~] Missing, stale, malformed, low-confidence, or unavailable project knowledge falls back to deterministic behavior and cannot broaden permission or downgrade risk. The live consumer path now proves disabled, missing, stale, corrupt, foreign, and thrown-read fallback to the pre-existing deterministic classifier; authorized multi-project corpus and genuine default-ON production-consumption evidence remain open.
- [ ] The authorized read-only `my-monorepo`, `routersmartpos`, and `fraud-report-system` corpus with bounded product/architecture evidence produces reviewed domain/workflow/data-authority/architecture-driver/risk/acceptance records, invalidates them after source change, and resumes with zero forbidden raw durable values; these projects are acceptance corpus, not a generic runtime default. The `ffe80f9` evaluator is a bounded single-repository ceiling with mechanical unreviewed roles and a lane-declared P0 floor; it cannot satisfy this criterion and hard-codes `activationEligible: false`.
- [ ] Exact output quality, provenance precision, invalidation recall, capsule size, fallback behavior, latency, and cost are measured before parent K4 acceptance. PM direction moved the code default ON first so the live trial produces these measurements; the measurements still gate acceptance, and no threshold has been ratified. One scoped enabled-path pilot used synthetic semantic fixtures through real production persistence/callers and passed on disposable PostgreSQL, proving mechanics rather than learned Hermes semantics. The exact-HEAD Hermes pointer-metadata pilot at `7a99e0fd05a2ad30243153d2e92ac867cfe86c02` then recorded 0/20 overlap, 20 degraded runtime/untracked pointers, P0=4, P2=0, a 1,060-byte/character/token ceiling, and `activationEligible=false`; cost remained unmeasured and no semantic knowledge was learned. The criterion remains open because no quality/provenance/recall/capsule-size/fallback/latency/cost thresholds over the authorized corpus have been measured; `activationEligible=false` remains historical evaluator output only.

**Proof:** Accepted evidence includes projection/SessionStart shape at `8117e23`, the default-off orientation caller at `7b02c81`, mission consumers at `8f0aafa`, guarded disposable-PostgreSQL overview-caller proof at `e374d36843da05ef68d46e2b9f42d70d03786618`, the default-off P0 task-context seam, and K4 exact descriptive P2 consumption at `bb575ab4d05ff22bf07f6d178c3ee4a921aa0beb`. The final task-consumption checkpoint passed focused mapping/composition/guard tests, real PostgreSQL P0+P2 resolution across the current 42 migrations with zero skips, full maintained tests, typecheck/build/security gates, and independent Opus review. Parent K4 still requires genuine default-ON live-host consumption, authorized multi-project corpus proof, and measured quality/provenance/recall/capsule-size/fallback/latency/cost thresholds.

### K5 — Deterministic context compiler and cache economy

- [~] The orientation-only pure compiler core at `0288fa97325924804aad4be546990b8ca130e716` deterministically validates, sorts, deduplicates, budgets, and digest-covers metadata-only P0–P6 records without compile-time LLM/provider/model calls. The pure mapper accepted at `9de8a10ce05f338a1ca5ac31f04f108cbce35d40` carries exact `knowledge_overview/v2` identity/version/digest into P2 only for ungoverned `explicit_fact` / `descriptive_knowledge`; governed normative remains degraded/anonymous, and mapped P2 alone cannot satisfy mandatory P0. A pure frozen `task` compiler and pure capped `expansion` compiler are accepted at `f2769aa27e0d0764e6251d1f5a87e800bbf6a6d7`. Mandatory P0 provisioning plus accepted exact descriptive P2, through a default-ON task resolver/caller with explicit disable retained, now reach a revalidated metadata-only start intent; live host delivery, expansion integration, authorized multi-project corpus proof, and parent closure remain open.
- [~] The orientation core removes optional tiers P6→P3 first and refuses mandatory overflow as `context_overflow`; task-purpose execution fencing remains open.
- [~] The orientation core preserves authority labels and typed inclusion reasons; source resolution and native live verification duties remain open.
- [~] L1 bounded in-memory and L2 bounded PostgreSQL compiled caches use SHA-256 keys over project, generation, purpose, selected identities/digests, source state, compiler/renderer/schema, and limits. Library/migration proof exists at `1c7223ce6323a0b4f677a5ea75f3f90675c65323`; pure retention planning is accepted at `3a527e7e2c9d13b94c297b9eb6c2dd71ae9deadc` and project-scoped PostgreSQL execution at `6255622b040273b8ce680608e8011e32e665e9e4`. The task-scoped production resolver, candidate reading, exact-identity v2 cache, policy owner and janitor are wired at `a27275f`; native consumption remains open.
- [~] Dependency/generation/version changes miss naturally; cache loss changes no truth, and authority outage cannot serve cached execution context. The authority-first production cache caller and bounded janitor are wired at `a27275f`; native host delivery, expansion, representative measurement, and parent acceptance remain open.
- [~] Cached and uncached compilation are byte-for-byte identical and contain no forbidden raw body/secret. Proven by focused logic and guarded PostgreSQL acceptance, not yet through a delivered production context.

**Proof:** The bounded compiler/cache receipts plus the historical P0+P2 composition checkpoint and current default-ON control change are accepted, not the parent K5 gate. `ffe80f9` adds 35 focused project-corpus tests while preserving the single-repository/non-activation ceiling. `1c7223ce6323a0b4f677a5ea75f3f90675c65323` adds 67 focused cache logic tests covering byte parity, natural invalidation, corruption recompile, conflict refusal, and authority-first failure, plus 12 guarded PostgreSQL assertions covering semantic migration reapply, TOAST-safe bounds, server-enforced payload attestation, and idempotent insertion. Pure deterministic retention planning is accepted at `3a527e7e2c9d13b94c297b9eb6c2dd71ae9deadc`; bounded project-scoped PostgreSQL deletion is accepted at `6255622b040273b8ce680608e8011e32e665e9e4`. `8f9d5c8bbd524f5a7a6f28a1ad2915154becffed` added cache-input derivation and a bounded candidate reader as libraries; both now have production callers at `a27275f`. The production cache caller, frozen policy owner, and registered `compiled_context_janitor` lane are wired and proven on guarded PostgreSQL (superseded-run deletion with active-plan retention and idempotent retry). At `0288fa97325924804aad4be546990b8ca130e716`, focused orientation-compiler tests passed 84/84, the context suite passed 185/185, guards passed 152/152, typecheck passed, and final independent Opus review returned ACCEPT. At `9d953985e472c47b9e5a50eca6122fd81050f852`, focused structural-seam tests passed 25/25, the context suite passed 210/210, guards passed 152/152, root and architecture typechecks passed, and independent Opus review returned ACCEPT after authority-laundering, fabricated-shape, and truncation findings were closed. At `9de8a10ce05f338a1ca5ac31f04f108cbce35d40`, the descriptive P2 mapper and guarded PostgreSQL boundary passed 5/5 assertions across the then-current 38 migrations; Task #455 later raised the tree to 39 migrations without changing that historical receipt. At `f2769aa27e0d0764e6251d1f5a87e800bbf6a6d7`, the frozen `task` compiler, its six-shape synthetic corpus evaluator, and the capped `expansion` compiler passed their own focused suites (18/18 corpus-evaluation tests, 29/29 task-compiler/limits tests, and 47/47 expansion tests — 94/94 combined) plus independent review; the corpus evaluator hard-codes `activationEligible: false` against a closed blocked-reason vocabulary and is explicitly not real-project sampling. These receipts prove pure compilation/mapping logic and the bounded mapping boundary only. Parent K5 still requires native Tauri host delivery, expansion integration, representative/default-on measurement, and integrated parent acceptance. The authority-first production cache path, candidate reader and bounded janitor are no longer missing implementation.

### W1 — Lazy workspace and runtime storage boundary

- [ ] Bootstrap creates only `projects/<slug>/nous-workspace/README.md` and `INDEX.md` when needed; existing canonical documents remain in place and are linked, not copied/moved.
- [ ] Generated views declare source digest/freshness and cannot mutate PostgreSQL authority; typed knowledge does not become one file per record.
- [ ] Evidence, Graphify, pending-registration, quarantine, staging, and cache runtime paths are lazy, fixed, contained, ignored from Git, and never copied into worktrees.
- [ ] Only the owning one-shot lane creates a runtime/view path; hooks and website intents do not create folders directly or supply arbitrary destinations.
- [ ] Prepare/admit/atomic-publish/finalize recovery cannot expose partial bytes as verified evidence.
- [ ] Two registered projects and monorepo supporting roots cannot cross-read workspace/runtime authority.

**Proof:** bootstrap/idempotency/conflict tests, symlink/reparse containment, crash-point recovery, view rebuild parity, worktree scan, and two-project isolated PostgreSQL acceptance.

### B1 — Operator-supplied inference credentials (BYOK)

Checkpoint two, per PRD §6.2. The caller-of-record decision named in PRD R15 was ratified on 2026-12-07 (`Decisions A, C, 1–4, 8, 10`): **Nous is the caller of record** for its own K2/Jev lane (a Nous worker makes the outbound call; Rust owns OS keychain custody and injects the Jev credential strictly into the spawned one-shot child `Command` env for Tauri-spawned K2 runs, leaving standalone `architecture/src/mcp-server.ts` `process.env`-only). Criteria below bind that worker and credential seam. Every criterion is still unstarted (`B1` remains `[ ]`); this section is scope, not progress, and none may be marked from the existing `k2-jev-adapter.ts` alone.

- [ ] The binding contract is frozen before any outbound code: one endpoint, one declared model identifier per call, and one credential *reference* in the OS credential store (plus optional harness keys `XAI_API_KEY`, `CURSOR_API_KEY`, `GEMINI_API_KEY` while native CLI logins keep working per `Decision 8`). Model choice is made by one confined module (`k2-model-selection.ts`) from operator-declared or checked-in ids; there is no network discovery, ranking, price/latency routing, alias, or lineup. A caller supplies no endpoint, model, credential, or header. **Superseded 2.3:** "exactly one model identifier" and "Nous never chooses".
- [ ] **No silent failover.** A call is made against one binding. Retrying the same binding is bounded (ceiling in the contract). Moving to a different endpoint, credential, or model is allowed under `Decision 1` ONLY when **visible, toggleable (`Decision 10`), bounded (`1` hop, 5-min cooldown, no ping-pong, K2 passing-calibration-target gate), and recorded** as a `provider_fallback` event / receipt. ACP desk `autoFallbackEnabled` defaults **`true`** (`OQ-1` final), and every cross-harness desk replay of prompt + context requires a fresh per-replay confirmation (`fallback_replay_pending` → `acp_respond_fallback_replay`; deny or `60s` timeout = no replay; `OQ-4` final — no per-project standing consent); K2 fallback fails closed (`fallback_target_uncalibrated`) without a passing calibration receipt for the fallback target.
- [ ] The secret value never reaches PostgreSQL, Git, memory, logs, evidence, projections, error messages, any API response, or any plaintext file (`providers.secrets.json` and file fallbacks strictly forbidden). Rust (Tauri host) owns the OS credential store — Windows Credential Manager, macOS Keychain, or Linux Secret Service — and **non-empty trimmed process env wins over the OS keychain (`Decision 2`; empty/whitespace env never shadows)**. On **headless Linux without an unlocked Secret Service, the lane uses non-empty process env only (`Decision 3`) and fails closed (`keyring_unavailable`) with zero file fallback**. Visible `useOsKeychain` and `authMode` switches keep their recommended defaults `true` / `cli_login` (`OQ-5`: `default, owner skipped`) with env acting solely as a badged override. Keychain secrets apply strictly to Tauri-spawned K2 runs (`k2-dispatch-once.ts` / Tauri-spawned MCP child); standalone `architecture/src/mcp-server.ts` reads `process.env` only. Read paths and the UI return only `{ kind, configured }` plus a closed `activeSource` enum (`env` | `keychain` | `cli_login` | `none`), never a value, prefix, length, or hash. A dedicated forbidden-sink scan covers the secret the way existing scans cover prompts and transcripts.
- [ ] With no binding declared, every dependent lane fails closed with a stable reason, no lifecycle state becomes unreachable, and the full local product still passes its existing acceptance — proven by running the suite with BYOK absent, not by inspection.
- [ ] A declared-but-invalid binding (revoked key, unreachable endpoint, refused model) degrades to the same closed failure as absence. It never *silently* substitutes another target, credential, or model; any permitted substitution is governed strictly by the visible/recorded fallback rules above (`Decision 1`).
- [ ] What crosses the network is exactly the frozen K2 capsule plus the chosen model identity (body) and the authorization header — no raw prompts, transcripts, source bodies, command output, or other secrets. Proven by asserting the serialized outbound body and header set against the frozen contract, not by reviewing the call site.
- [ ] Per-call receipts persist binding identity, capsule digest, chosen model identifier, `choiceReasonCode`, `activeSource`, provider-reported usage counts where the provider returns them, and outcome. Receipts carry no payload and no credential material. Usage the provider does not report is recorded as absent, never estimated.
- [ ] Cross-project isolation holds: one project's binding cannot be read, spent, or attributed by another.
- [ ] Native credential-store round-trip verification (`set` -> cross-process `get` -> `configured` boolean -> `delete`; plus absent-store fail-closed test): Linux Secret Service MUST self-provision an isolated session daemon (`dbus-run-session -- gnome-keyring-daemon --unlock`) or explicitly report **`UNPROVEN`** (never claim `PASS` via skipped test); Windows Credential Manager and macOS Keychain remain explicitly **`UNPROVEN`** until executed on native Windows/macOS hardware.
- [ ] The Jev lane runs only after its deterministic prefilter and passes its calibration threshold (`K2`); a lane below `n_min` or without a passing calibration set keeps auto-triage disabled (`insufficient_sample`), never degrading to an uncalibrated model.
- [ ] A guarded disposable-PostgreSQL acceptance run proves one real bounded K2 distillation end to end through the declared binding, producing a validated typed candidate under the existing K2 result contract — the first candidate this product has produced through a live model.

**Proof:** frozen contract tests, absent/invalid/refused-path tests, an outbound-body and header assertion against the frozen capsule shape, a secret-specific forbidden-sink scan across PostgreSQL/logs/evidence/responses and every file the product writes, source-confinement guards (one outbound module, one credential boundary, one model-selection module), cross-project isolation tests, self-provisioned Secret Service round-trip test (or explicit **`UNPROVEN`** status), calibration/prefilter tests, and one guarded-cluster live-binding acceptance. Until the last of these exists, R15 stays Post-MVP and no paid claim may be made.

## 7. Portable multi-host product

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

## 8. Later product horizons

### Documentation-to-desktop implementation gate

The PM's 2026-09-09 decision supersedes the website-host-first dependency.
This is permission to build the desktop, not acceptance of the desktop.

- [ ] README, governance, PRD, DoD, architecture and master plan agree: website is a UI preview; Tauri/Rust is the first process-owning host. Publish this documentation checkpoint before runtime implementation.
- [ ] [H0 local-host contract](../plans/contracts/NOUS_TAURI_HOST_ADAPTER_V1.md) defines operation/identity bounds, IPC authorization, transient transport versus durable metadata, interruption versus termination, recovery and K5 handoff.
- [ ] Existing TypeScript services and PostgreSQL remain the authority implementation; no Node PTY prerequisite or Rust lifecycle-policy rewrite.

### H0 / D1 Tauri host is done when (PTY / Claude Code path)

- [ ] Rust owns only explicitly admitted CLI processes/PTYS; untrusted UI fields cannot choose executable, argv, cwd, environment or native handle.
- [ ] Window-scoped IPC, input/output bounds and ordering, backpressure, dedupe and stale-host refusal pass shared contract and Rust tests.
- [ ] Real Windows CLI proof distinguishes input written from consumed, interruption requested from confirmed, and interrupt from process termination. On the PTY path preserve native permission prompts; Escape/Ctrl-C/signals are not assumed equivalent. (The ACP desk's permission policy is governed by `H0-ACP`.)
- [ ] Resume resolves a trusted native-session mapping under new/current canonical admission; no arbitrary-session attachment or terminal-task revival.
- [ ] K5 exact validated V2 context is consumed by the intended owned session; the existing V1 temporary-hook test is not sufficient.
- [ ] Crash, renderer disconnect, authority outage, process exit and application restart have bounded recovery/cleanup with no collateral sessions affected. Local interrupt/close remain possible during DB outage.
- [ ] Raw input/output stays transient; only admitted lifecycle metadata enters PostgreSQL. No private transcript duplication or unrestricted shell API.
- [ ] Rust tests/fmt/clippy, TypeScript checks/build, applicable guarded PostgreSQL, security/diff checks and independent review pass on the exact candidate.

### H0-ACP — ACP desk is done when

Scope: the Rust ACP client (`src-tauri/src/acp/`) driving `grok-build`, `cursor-agent`, and `agy`; `claude-code` is refused by this desk. Models come strictly from harness-advertised `session/new` / `session/load` `configOptions` / `availableModels` with zero live network discovery (`Decision 7`; `OQ-2` final: `agy` `claude-*` models are shown, badged `"third-party via agy"`, never default and never a fallback target, explicit operator pick allowed; `hideThirdPartyAgyModels` defaults `false`). Native CLI logins remain functional while optional harness keys may live in the OS keychain (`Decision 8`; child spawn args never contain `"login"` or `"--login"`). Currently **`grok-build` is `mock-proven only`** (live approval parity **`UNPROVEN`**; `OQ-7` final: acceptance held until a live `grok` smoke passes or Adit waives it — `grok` 1.0.104 installed but not signed in, deferred by owner). Update 2026-12-08: OQ-7 waived by Adit (mock-only proof accepted; live grok smoke deferred), see [`docs/carbon-plan/inputs/adit-oq7-waiver.md`](../carbon-plan/inputs/adit-oq7-waiver.md).

- [ ] The Rust host is the ACP client and the only place that answers `session/request_permission`; the policy lives in one module (`src-tauri/src/acp/permissions.rs`; transitional `protocol.rs` until `WP-04`). Nous core, the MCP surface, and TypeScript services contain no permission-answering logic.
- [ ] Policy (`Decisions B, 5` + `OQ-3` + `US-05p` `SEC-07`): a non-sensitive request whose canonicalized target (workspace & ancestors; failing closed to `None` when `canonicalize` fails on an existing path) resolves inside the project workspace root is auto-allowed when `workspaceAutoAllow` is enabled; any target outside the root (including outside-workspace sensitive files) is unconditionally `Denied`. `..` traversal, symlink/junction escape, UNC/other-drive paths, and Windows short-name aliases are resolved before the decision. In-workspace sensitive files (`.env*`, `*.pem`, `*.key`, `*secret*`, `*credentials*`, `.git/hooks/*`, `.git/config`, `.npmrc`, `.pypirc`, `.netrc`, `id_rsa*`, `id_ed25519*`, `id_ecdsa*`, `*.p12`, `*.pfx`, `*.jks`, `*.keystore`) are never auto-allowed (`OQ-3` final: in-workspace sensitive files use interactive `AskUser` with `60s` timeout → `cancelled`; outside-workspace sensitive files stay `Denied`). Pathless/opaque requests (such as `cat .env` without a resolved path) ask the user via non-blocking interactive `permission_pending` (`Decision 5`; `60s` timeout → `cancelled`).
- [ ] `--always-approve` is removed from `GrokDriver` and `k2-grok-stand-in.ts` so `grok-build` obeys the exact workspace permission policy (`Decision 6`). `grok` 1.0.104 is installed but not signed in and its acceptance was held until Adit's 2026-12-08 waiver (`OQ-7`; `docs/carbon-plan/inputs/adit-grok-deferral.md` was a deferral and NOT a close-out waiver); until the `WP-05` §5.4 live smoke passes or Adit issues an explicit written waiver, `grok-build` stays **`mock-proven only`** (live approval parity `UNPROVEN`) and enforces a bounded tool-turn permission-silence watchdog (`20s` → `"grok_not_honoring_permissions"`) rather than hanging silently. US-09's scripted PG 17 mock-ACP Golden-Path proof (`scripts/acceptance/golden-path-usability-smoke.ts` + `src-tauri/tests/desktop_acp_e2e.rs`) intentionally stops short of the `OQ-7` PASS gate without marking `WP-05` or `H0-ACP` accepted. Update 2026-12-08: OQ-7 waived by Adit (mock-only proof accepted; live grok smoke deferred), see [`docs/carbon-plan/inputs/adit-oq7-waiver.md`](../carbon-plan/inputs/adit-oq7-waiver.md).
- [ ] Policy authority: agent harnesses, untrusted repository content, and the web preview cannot change, widen, or bypass permission policy; only authenticated Tauri operator-window IPC (`operator_window(&window)`) may update operator-visible switches (`Decision 10`), and every switch change emits a bounded `permission_policy_changed` fact to `nous_events`.
- [ ] Visible/bounded ACP desk fallback (`Decision 1` + `OQ-1`, `OQ-4`): `autoFallbackEnabled` defaults `true` (`OQ-1` final), enforces max `1` hop / 5-min cooldown / no ping-pong, never targets `agy` `claude-*` models (`OQ-2`), and blocks cross-harness prompt/K5 context replay unless that specific replay is confirmed (`fallback_replay_pending` → `acp_respond_fallback_replay`, deny or `60s` timeout = no replay; `OQ-4` final — per-replay confirmation replaces the former per-project consent toggle).
- [ ] `nous_events` receives only bounded facts via `acp_activity/v1`: harness, closed `toolKind`, `decision` (`allowed`|`denied`), closed `reasonCode` (`inside_workspace`|`outside_workspace`|`path_escape`|`unresolved_target`|`sensitive_file`|`thread_allow_granted`/`used`/`expired`|`permission_timeout`|`workspace_auto_allow_changed`), optional `activeSource` kind enum on session/fallback facts, and `observationId`. No path, command, tool title, `rawInput`, `optionId`, or message text reaches PostgreSQL; unknown keys are refused fail-closed.
- [ ] Real-CLI proof per installed/enabled harness (`cursor-agent` live turn; `grok-build` **`mock-proven only`** / live `UNPROVEN` — `grok` 1.0.104 installed but not signed in, acceptance held per `OQ-7` until the `WP-05` §5.4 live smoke passes or Adit waives it [Update 2026-12-08: OQ-7 waived by Adit (mock-only proof accepted; live grok smoke deferred), see [`docs/carbon-plan/inputs/adit-oq7-waiver.md`](../carbon-plan/inputs/adit-oq7-waiver.md)]; `agy` mock-only in automated CI and manual post-FIFO live check on owner go): allowed in-workspace action, denied outside-workspace action, denied symlink/`..` escape, and bounded pathless confirmation leaving only bounded facts.
- [ ] Rust tests/fmt/clippy, TypeScript checks/build, security/confinement guards, and independent review pass on the exact candidate.

### Integrated desktop release is done when

- [ ] H0/D1 real host behavior and collaborator-owned D0 UI acceptance converge in the desktop. Browser preview alone is not product acceptance.
- [ ] Lifecycle, approvals, tasks, evidence, Graphify health and notifications reflect existing authoritative projections; preview fixtures never masquerade as live state.
- [ ] K4 representative semantic/invalidation measurement, K5 expansion and task delivery, and every remaining required authority/workspace criterion close with their own evidence.
- [ ] One exact-SHA integrated candidate passes local convergence and restart acceptance. No release gate is waived by starting Tauri earlier.

### Orchestrated CDP is done when

- [ ] Browser sessions and targets are named and bound to a task capsule.
- [ ] Approvals are scoped, expiring, and bound to task/target/action/URL.
- [ ] DOM/text/accessibility/selection is redacted at capture time.
- [ ] Browser actions and evidence enter lifecycle projection without creating a second authority or an unjustified public contract.
- [ ] Multi-target restart, cancellation, lock, and stale-result behavior pass.

### Further Rust lifecycle-service cutover is done when

This is separate from H0's approved Rust process/PTY implementation. Existing
TypeScript lifecycle services are retained; moving them is not a prerequisite.

- [ ] A measured bottleneck and target threshold are recorded first.
- [ ] Rust matches frozen fixtures, errors, idempotency, concurrency, and crash recovery.
- [ ] Shadow parity and isolated PostgreSQL acceptance pass.
- [ ] Cutover is one component at a time, reversible, and has no dual-write authority.
- [ ] TypeScript remains where policy or JS integrations change faster unless evidence justifies moving them.

## 9. Explicit rejection conditions

Any one rejects “done” for the affected horizon:

- a public production path has no caller (an internal reviewer-gated transition that no automatic actor may lawfully invoke is not this condition);
- proof uses only mocks, migration-file presence, old memory, stale report, or generated graph;
- a required current-state claim is not revalidated live;
- forbidden raw/private value reaches a durable sink;
- exact retry changes state twice or a conflicting retry is silently accepted;
- stale generation/lease/capsule result is accepted;
- hook blocks host execution or uses a shared/developer DB fallback;
- LLM/Graphify/memory closes acceptance;
- a cleanup deletes unresolved evidence, authority, user-owned config, or untracked data;
- tests are green but an open Critical/Important finding remains;
- a release requires undocumented manual repair;
- a provider key reaches any plaintext file (`providers.secrets.json`, etc.), database row, log, evidence, projection, error message, or API response;
- model selection or an outbound provider call exists outside its single confined module;
- a permission decision is made outside the host adapter, policy is modified from outside authenticated operator-window IPC, or a raw permission payload reaches `nous_events`;
- documentation claims a capability that the current runtime cannot reach (including claiming OS keychains proven without native/self-provisioned execution instead of `UNPROVEN`, or claiming live Grok approval parity beyond `mock-proven only`).

## 10. Evidence record template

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
- Coverage closure (bounded paths/importers/proofs this receipt covers):
- Invalidated by (later changed paths or governing boundary):
- Carried-forward receipts (exact accepted SHAs, if non-interference was proven):
- Open Minor/accepted ceiling:
- Rollback or disable path:
- Verdict: ACCEPTED | REJECTED | BLOCKED
```

Raw command output belongs only in bounded local attempt evidence and follows retention policy; the living document stores the result and resolvable pointers, not the dump.

## 11. Living-document protocol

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

## 12. Change log

| Version | Date | Change |
|---|---|---|
| 2.3 | 2026-12-07 | Adit's decisions `A`–`C` and `1`–`10` ratified. `D10` provider/key criterion split and old wording marked `Superseded 2.3`; `B1` re-scoped (Nous worker caller of record, Rust OS keychain custody strictly for Tauri-spawned K2 runs while standalone `mcp-server.ts` stays `process.env`-only, non-empty env wins over keychain, headless Linux env-only with zero file fallback, visible/toggleable/recorded fallback with `OQ-1`/`OQ-4`/`OQ-5` safe defaults, native keychains explicitly `UNPROVEN` unless self-provisioned/hardware-verified); `K2` gains Jev prefilter + `n`/`n_min`/95% CI calibration criteria; `H0-ACP` added (`grok-build` labeled `mock-proven only`, `--always-approve` dropped, operator-window IPC switches emitting `permission_policy_changed`, `.env*`/`*.pem` blocked-on-owner `OQ-3`, pathless ask, `agy` model visibility `OQ-2`); rejection conditions extended; `H0 / D1` scoped to PTY path; §12 Change log reordered reverse-chronologically. No capability status advanced. Plan v2.4 note (2026-12-07): `OQ-1`–`OQ-4` wording updated to the final owner answers (desk fallback default `true`; `claude-*` on `agy` shown and badged, never default/fallback; sensitive files `AskUser` `60s` in-workspace / `Denied` outside; per-replay confirmation instead of per-project consent); `OQ-7` stays held (`mock-proven only`, live `grok` `UNPROVEN`) [Update 2026-12-08: OQ-7 waived by Adit (mock-only proof accepted; live grok smoke deferred), see [`docs/carbon-plan/inputs/adit-oq7-waiver.md`](../carbon-plan/inputs/adit-oq7-waiver.md)]; version and capability status unchanged. |
| 2.2 | 2026-09-09 | Supersedes the pre-Tauri website-host gate with docs/contract publication then H0/D1 Rust host implementation. D0 remains collaborator-owned UI work; integrated desktop release still requires all authority and K4/K5 criteria. Adds interruption/termination, transient PTY, native-handle, IPC and exact K5 delivery proof boundaries. |
| 2.1 | 2026-08-31 | Added the K2/K3 producer-raised attention criterion at `c2342f6df484e78d97b46543a9f9cd45c17bd1e0`: three closed request kinds and five closed reasons survive validation/classification, force pending attention, and remain unable to grant approval or authority. Parent K2/K3 acceptance does not advance because production dispatch/persistence callers remain open. |
| 2.0 | 2026-08-30 | Reconciliation pass against the PRD and live repository. Corrected the header `Version` to match this document's own change log (it had read one behind the last recorded row). Verified and left standing: the 12-contract MCP surface (`architecture/src/mcp/facades/catalog.ts` `NEUTRAL_FACADE_TOOLS`), the 43-migration count (`architecture/db/migrations`), `promoteVerifiedArtifact` and `createDurableK2TransportService` each having zero non-test callers, the `/api/host-control` route existing with no bound outbound adapter, and the D10 mockup-parity structural claims (rail labels, view-switcher labels, browser capture pair). No requirement or acceptance criterion changed. |
| 1.9 | 2026-08-29 | Recorded five checkpoints and moved the tree to 43 migrations. `9299bbcfef72b333416621f193063ed8760c48e9` closes the E5 resumable-invalidation wedge: a `decision`-kind dependent carrying a charset-permissive id was admitted by ingest, pushed into the frontier, refused by the strict `decision_id` CHECK, and rolled the pass back — pinning the cursor with no dead letter and no halt escalation. Expansion is now gated at the discovery site because such an id is a provable leaf, the edge is still marked stale, and the strict CHECK is retained as the durable proof; the fake client was corrected to model the CHECK, which is why the defect had been green. `a2c881c2d8b966fb59b0b34378afff12fffedcd0` wires the Work page's Browser surface to the live digest-only read with the screenshot choice disabled and its reason exposed; it closes no browser capability criterion, and the removed endpoints stay `410 FEATURE_REMOVED`. `8f9d5c8bbd524f5a7a6f28a1ad2915154becffed` adds K4 activation-measurement/corpus-qualification and K5 cache-input/candidate-reader libraries, all four verified to have zero non-test importers. `f73220a713a91dfb10529bda7bf036a1033ae19e` and `9823a2f802c74235290b67668289d43fc10faa89` are module extractions verified by differencing the removed block against the added block: the moved bodies are line-identical (92/92 and 132/132 lines, zero differing lines), and the only differences are the import statements each new module declares for itself. They add no capability. Resumable `invalidation_pending` is no longer listed as open E5 work; aggregate-comparison wiring and version invalidation remain the two `[~]` dependency criteria. |
| 1.8 | 2026-08-29 | Closed the K3 rebuild-equivalence criterion: derived-baseline semantics at `9fb9153f8aa37351328813eaaffdb8e125a60f05` (baseline reconstructed from append-only publications; rebuild never clears staleness; byte-equal `deepEqual` proof on the guarded cluster), then first-publication anchoring at `1d11c7651e34cc5b1a73fdbbb8b80a55d2184382` after independent review showed same-version parent republication silently rebaselined (RED observed, GREEN 16/16). Full matrix `acceptance_pass` with 42 migrations, 26/26 + 7/7, zero skips after both changes. Declared the wall-clock `published_at` ordering ceiling pending a separate migration gate. Zero new migrations. |
| 1.7 | 2026-08-29 | Recorded the accepted exact-HEAD Hermes pointer-metadata pilot at `7a99e0fd05a2ad30243153d2e92ac867cfe86c02`: 0/20 overlap, all 20 runtime/untracked pointers degraded, real mandatory composition P0=4 and P2=0, K4 resolver invoked without an overview, 1,060-byte/character/token ceiling, unmeasured cost, and `activationEligible=false`. Kept the measurement/default-on criterion open pending a second reviewed corpus, measured quality/recall/latency/cost thresholds, explicit activation, and live host delivery; no learned Hermes semantics are claimed. |
| 1.6 | 2026-08-29 | Recorded the 42-migration flags-on knowledge pilot using synthetic semantic fixtures through real production persistence/callers, explicit K3 rebuild-equivalence action, shipped cache retention planner/executor, pure E5 aggregate derivation, and concrete next actions without promoting learned-Hermes, global-default, or parent-gate claims. |
| 1.5 | 2026-08-29 | Recorded K4 exact descriptive knowledge consumption by default-off mandatory task composition at `bb575ab4d05ff22bf07f6d178c3ee4a921aa0beb`: four independent P0 witnesses remain mandatory, accepted K4 items become current P2, durable UUID stays private, and guarded PostgreSQL proves P0+P2 plus overview-off zero knowledge SQL. Live host, corpus, measurement, activation/default-on, expansion, cache-wiring/eviction, and parent gates remain open. |
| 1.4 | 2026-08-28 | Recorded the bounded single-repository project-derived corpus at `ffe80f9` without promoting representative K4 sampling or activation, and recorded the exact-key L1/L2 compiled-cache library, migration, 67 focused logic tests, and 12 guarded PostgreSQL assertions at `1c7223c` as `[~]` library-level proof. Production resolver/caller/delivery, cache eviction, and parent acceptance remain open. |
| 1.3 | 2026-08-27 | Recorded the pure frozen `task` compiler and pure capped `expansion` compiler accepted through pushed checkpoint `f2769aa27e0d0764e6251d1f5a87e800bbf6a6d7`, replacing the stale "no task-capsule compiler exists" K4 criterion with the accurate open gap — a default-off mandatory-witness composer exists but has no production caller. Marked K5's task/expansion criterion `[~]` on focused-test/review evidence and a synthetic contract-derived corpus, explicitly not real-project sampling. Corrected the D9 `origin` Git remote claim from `github.com/ikhwan-Ap/Nous` to its current `github.com/ikhwan-Ap/Mantha`, stated as a hosting-location change and not a product rebrand. |
| 1.2 | 2026-08-26 | Recorded guarded disposable-PostgreSQL K4 overview-caller proof at `e374d36843da05ef68d46e2b9f42d70d03786618`, marked the orientation-only K5 compiler core accepted at `0288fa97325924804aad4be546990b8ca130e716`, and recorded the fail-closed K4→K5 structural seam at `9d953985e472c47b9e5a50eca6122fd81050f852` without claiming any non-empty authority mapping. Kept task/expansion/cache and parent closure open, and named the approved workspace mockup as the D10 UI target without promoting current React or D0 acceptance. |
| 1.1 | 2026-08-25 | Recorded the default-off production K4 orientation consumer at `7b02c81` with injected-client proof only, separating lifecycle TEXT identity from the private durable knowledge UUID and keeping guarded-PostgreSQL caller proof plus task-context/corpus/measurement/activation gates open. Added proof carry-forward by demonstrated non-interference with `coverageClosure`, `invalidatedBy`, and exact-SHA receipt provenance; added the network-transmission privacy invariant and a future mechanical local-core/cloud separability gate. |
| 1.0 | 2026-08-25 | Recorded the K4 slices integrated at pushed checkpoint `8117e23` and marked two K4 criteria `[~]` for shape only — SessionStart delivery and the mission ratchet — while stating the reason they are not `[x]`: `buildKnowledgeOverview` has no production caller and the `orientation_projection` lane passes no overview, so real manifests deliver `null`. Kept parent K4 `[ ]` and left the task-capsule criterion open against a compiler that does not exist. Removed the product-facing rebrand from D9's remaining ceiling, which is now exactly the evidence-corpus labelling and reactivation scans, and recorded the retained `hermes` path/slug as live bindings. Also corrected the header version, which read 0.8 against an existing 0.9 change-log row. |
| 0.9 | 2026-08-25 | Closed the D9 documentation-cleanup criterion: removed current-product Omni wording and the deleted integration module path from the README, docs index, living architecture, context/cache spec, host adapter contract, and governance skills, restating the boundary as historical rather than as a disabled worker that could be switched on. Recorded D9's exact remaining ceiling as two criteria — evidence-corpus historical labelling and the inbound-reference/settings reactivation scan — keeping the parent `[~]`. Added `legacy-branding-docs-removed.test.ts` to hold the docs/skills surface to a justified allowlist, and retired the third-party UI design-reference attribution after provenance showed no distributed derived material remained. Also dropped obsolete `v14`/`v15` checkpoint labels where they read as current workspace version identity, keeping dated change-log rows verbatim. |
| 0.8 | 2026-08-25 | Split the K1–K4 capability row into per-lane statuses at pushed checkpoint `4260cfd` and recorded accepted K1/K2/K3 criteria with explicit open remainders, keeping every parent lane `[~]` or `[ ]`; recorded K3's reviewer-gated ceiling and marked the K4 representative-corpus and default-on criteria as unsatisfiable from K3 evidence; accepted the Omni runtime-deletion invariant while leaving documentation cleanup and rebrand open; scoped the minimal-surface invariant and the no-caller rejection condition to public contracts rather than reviewer-gated internal persistence; and refreshed D7/D9/D10 for the host-control seam and operator workspace chain. |
| 0.7 | 2026-08-23 | Restated the stable horizon as harness-neutral with Claude Code as reference adapter proof; neutralized adapter startup delivery wording, refreshed the D10 workspace status to the v14 review slice, and corrected the D11 open ceiling to the full context compiler. |
| 0.6 | 2026-08-21 | Restated D8 as implemented/tested Graphify components with open release/acceptance, without master-plan G2 shorthand or G0–G2 accepted claims. |
| 0.5 | 2026-08-20 | Added pending acceptance for evidence/knowledge/decision isolation, deterministic context compiler and L1/L2 cache, lazy workspace/runtime publication, website-first packaging order, historical-only Omni cleanup, and complete provider/model gateway removal; replaced fixed MCP-count acceptance with caller-backed minimal-surface gates. |
| 0.4 | 2026-08-20 | Accepted K0 contracts and isolated PostgreSQL promotion proof separately from future K1–K4; fixed deterministic lifecycle execution as a host-scheduled one-shot CLI; recorded removal of the branded proxy/account runtime, exact 12-contract settings alignment, and truthful remaining UJI corpus/hook blockers. |
| 0.3 | 2026-08-19 | Added independent post-stable K1–K4 acceptance for event-driven typed project knowledge, bounded asynchronous distillation, lifecycle review/invalidation, project-aware retrieval, and two-branch checkpoint recovery. |
| 0.2 | 2026-08-18 | Added explicit current-checkpoint status semantics and production-path gates for resume, achievement, Graphify, Omni, CDP, and final local acceptance. |
| 0.1 | 2026-08-17 | Initial backward-defined acceptance contract for stable Claude Code reference, portable multi-host lifecycle, Tauri/CDP, and measured runtime evolution. |
