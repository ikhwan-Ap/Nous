# Nous — Active Product Plan

## Current direction — approved 2026-09-09

**Baseline:** `ab882ec57de96c1b5804160b15d65a0f2e0292fe`, published on `main`.
Verify live Git before each edit/publication; collaborators share this repository.
**Repository:** `https://github.com/ikhwan-Ap/Nous.git`; local `hermes` is only a
checkout basename. This tracked document remains the single execution plan.

The PM approved this sequence:

1. Reconcile README, AGENTS, SUBAGENTS, PRD, DoD, architecture and H0 contract;
   verify and commit/push a documentation-only checkpoint.
2. Implement H0/D1 directly in **Tauri/Rust**, first the typed host contract and
   owned PTY/process lifecycle, then native control and K5 delivery. No Node PTY
   implementation is a prerequisite.
3. Integrate the existing React UI. The PM's 2026-09-09 follow-up assigns minimal
   desktop/control integration to this host lane; visual redesign remains the
   collaborator's work. Reuse the current UI rather than waiting for redesign or
   replacing its layout. The website remains a **UI/reference preview**, not the
   production CLI host. Integration owns only the required UI call sites/tests
   and package wiring; unrelated UI changes remain outside this handoff.
4. Close integrated desktop acceptance with all remaining authority, K4/K5,
   recovery, security, and UI criteria. BYOK and second-host work remain later.

This supersedes the website-host-before-Tauri and BYOK-before-Tauri ordering.
It does not declare Tauri implemented or waive release proof. The TypeScript
lifecycle/context services and PostgreSQL remain in place; Rust owns process
transport, not a second lifecycle or model/tool loop. The implementation baseline
is [NOUS_TAURI_HOST_ADAPTER_V1.md](contracts/NOUS_TAURI_HOST_ADAPTER_V1.md).

### Current implementation ceilings

- Task-scoped mandatory authority, cache v2 and `compiled_context_janitor` are
  production-wired at `a27275f`; the active K5 correction below records its proof.
- `ecdddcd` fixes CLI discovery; `ee57f31` fixes a Graphify acceptance fixture;
  `ab882ec` corrects H0 ownership documentation. None implements a PTY host.
- The genuine CLI test proves V1 identity delivery through a temporary hook
  launcher. It already had its own binary resolver. Doctor discovery is not
  the cause of that test passing, and the test does not prove K5 V2 or Tauri.
- K4/K5 parent acceptance remains open: indexed repositories do not establish
  representative semantic quality, expansion still needs its caller, and
  native context delivery is not the same as a process spawn.
- Evidence promotion has a non-test helper caller in
  `accepted-checkpoint-producer.ts`; a runtime entrypoint for that helper is not
  established by the current source audit. This does not close upstream
  reachability, achievement, E5 aggregate/version-invalidation, or workspace criteria.
- Use the DoD criteria and live source, not task labels, to close any parent.

### US-09 Golden-Path Proof & `OQ-1`–`OQ-7` Reconciliation (2026-12-07)

- **Schema & worker baseline:** The current tree carries **49 migrations** (applied idempotently by the US-06 one-command supervisor `scripts/nous-desktop.ts` via the `nous_schema_migrations` ledger) and **16** deterministic `lifecycle-worker` lanes (`architecture/src/cli/lifecycle-worker.ts`, including `knowledge_publication`).
- **Golden-Path scripted proof (mock-ACP, PG 17 `127.0.0.1:55433/nous_acceptance`):** `scripts/acceptance/golden-path-usability-smoke.ts` + `src-tauri/tests/desktop_acp_e2e.rs` verify throwaway PG 17 bootstrap + 49 migrations (`nous_schema_migrations` count = `49`, idempotent rerun = `0`), `scripts/nous-desktop.ts --smoke` (`GET /api/health` = `200`, unauth `GET /api/project` = `401`, `host-endpoint.json` mode `0600`), Session 1 (`cursor-agent` mock: K5 attached on first prompt, read + edit + pathless permission approval + `acp_record_git_sha`, automatic `/api/lifecycle/recent-work` reflection, `0` raw leaks in `nous_events`), Close & Reap (`AcpRuntime::shutdown` + `xvfb-run nous-host` `SIGTERM` leaving `0` surviving PIDs, `acp-thread-index.json` `cwdDigest` with `0` raw path bytes), Session 2 cold-restart same-harness resume (`host:session:resumed` + second `host:turn:completed` with `0` replay-duplicated events), Session 3 cross-harness continuation to `agy` mock (`claude-*` badged `"third-party via agy"` and never defaulted, `[Nous K5 Task Context v1]` + `[Nous Continuity Handoff v1]` `<= 2 KiB`), and Playwright Dark & Light rendering of built `dist/` via `/usr/bin/google-chrome` (`0` console errors, `0` skips).
- **Final `OQ-1`–`OQ-7` status & honesty ceilings:**
  - `OQ-1`: ACP desk `autoFallbackEnabled` defaults `true` (visible + recorded; K2 fails closed without calibration receipt).
  - `OQ-2`: `agy` shows `claude-*` badged `"third-party via agy"`, never default or fallback target (`hideThirdPartyAgyModels = false`).
  - `OQ-3`: In-workspace sensitive files (including `US-05p` `.git/hooks`, `.git/config`, `.npmrc`, `.pypirc`, `.netrc`, SSH keys, keystores) use interactive `AskUser` (`60s` timeout -> `cancelled`); outside-workspace files stay `Denied`.
  - `OQ-4`: Every cross-harness desk replay of prompt + context requires fresh per-replay confirmation (`fallback_replay_pending` -> `acp_respond_fallback_replay`; no per-project standing consent toggle).
  - `OQ-5`: `useOsKeychain = true` and `authMode = cli_login` remain marked `"default, owner skipped"`. Native OS keychains (Windows Credential Manager, macOS Keychain, and unprovisioned Linux Secret Service) remain explicitly **`UNPROVEN`**.
  - `OQ-6`: PR #18 merged at Gate A (`22f6445`); owner ratified 4 stacked PRs (`PR-A`..`PR-D`) targeting `main` (owner merge approval required).
  - `OQ-7` **(Acceptance Gate Held):** `WP-05` (`grok-build`) stays **acceptance held — `mock-proven only`**, live `grok` CLI **`UNPROVEN`**. `docs/carbon-plan/inputs/adit-grok-deferral.md` records a deferral and is **NOT** a close-out waiver. Neither `WP-05` nor `US-09` is marked accepted until Adit either supplies a passing live `grok` smoke or explicitly confirms the `OQ-7` waiver.

### Desktop shell checkpoint — 2026-09-09

Reviewed shell checkpoint `d239201520c7b816fe322e5fb80ae441f770ff33` is pushed on
`docs/tauri-host-direction`, based on `90e66a102dc83f89f48751b020e6aa1fa4a9452b`,
not the earlier `main` direction baseline above. Local/remote SHA equality was
verified. Changed paths are the 22-file checkpoint diff (Rust shell/IPC and ledger
validation, Tauri config/ACL/lock/icon, development helper/smoke and living docs).
Repository/documentation guards passed 209/209 with zero skips.
The packaged existing React UI and local operator IPC are implemented in
`src-tauri/`; the real-WebView smoke proves visible DOM, epoch IPC, explicit
unavailable-admission refusal and external-navigation denial. This is not a
launch-capability claim: the desktop still uses `UnavailableAuthority`.

- Reuse: existing React assets, Tauri ACL, the Rust host library, existing
  TypeScript canonical resolver/composer; no new lifecycle store or Node PTY.
- Current checks: Rust library 80/80; all-targets runner reports another 9
  integration results (CLI discovery tests can early-return, so no new genuine
  CLI-consumption claim); fmt/clippy/build pass. Current React build and
  TypeScript typecheck pass. Security audit has 0 high/medium, one unrelated
  low finding for an absent backup folder; do not start a database to satisfy it.
- Review corrections: reject invalid envelopes before ledger capacity, explicit
  local command ACL and origin guard, remove machine-specific toolchain scanning,
  independently bound probe readiness/cleanup, and document Cytoscape's measured
  incompatibility with prototype freezing. Independent review and focused cleanup
  re-review are CLEAN for the shell-only scope; current native smoke passes.
- Coverage: packaged asset loading, local epoch/control refusal, local-navigation
  fence, request-validation ordering, developer helper and test-owned cleanup.
  Invalidated by changes to these files, Tauri/toolchain pins, ACL/config, frontend
  assets, or admission/process activation. No PostgreSQL or model was needed for
  this shell proof.
- Next: implement real output/reap and native cleanup, then bind the trusted
  TypeScript admission/context bridge. Native session correlation, honest
  interrupt outcomes, UI terminal integration, resume and exact K5 consumption
  still require their own proof.

### PTY reader memory slice — checkpoint

Based on `29995100baed642c4954c93decc705c34a796c9f`. The actual reader previously
used an unbounded channel; registry limits did not bound that queue. The current
`src-tauri/src/pty.rs` delta uses a 1 MiB byte queue and 16 KiB chunks, waits for
space before reading, wakes on drain/disposal, and distinguishes read failure
from EOF. An injected reader carrying more than 2 MiB proves full-buffer pause
and exact bytes after draining. Review asked for one further proof, because a
small-output test cannot show that ConPTY shutdown is safe while the reader is
parked: a native `cmd.exe` now emits roughly 2.4 MB with nothing draining it,
the test waits until the queue is actually saturated, then closes, observes the
child exit and disposes while full. It finishes in about five seconds with no
owned process left, so disposal does not deadlock against `ClosePseudoConsole`.
Current checks: 88 library tests, six native cmd PTY tests, Clippy all-targets
and fmt clean.

This bounds the Rust reader queue only. Two activation gaps stay open and are
not weakened by this bound: no production code drains the queue yet, so the
future output loop must drain regardless of window focus or visibility, and
`Overflow`/`ReadFailed` still need honest wire events rather than being folded
into EOF. Registry byte accounting and this queue budget must not be allowed to
contradict each other once both are live. No desktop admission is enabled here.

### Host observation and renderer bridge — checkpoint

Published head: `d1b4c12d3b50095f1865a796261704d02c8dc84f` on
`docs/tauri-host-direction`; local/remote equality verified.
Base: `6b7db7f1ddb45387570bac887ab13ff394191ab4`. The bounded PTY queue now has
a production consumer. The supervisor polls owned processes independently of
renderer visibility, emits sequenced frames and frozen events, and iteratively
decodes UTF-8 across reads. Decoded frames remain at most 16 KiB even when invalid
bytes expand into replacement characters. Overflow consumes a missing sequence
before its marker. EOF alone releases nothing; disposal requires both observed
child exit and reader termination, preserving queued output and the final
incomplete UTF-8 replacement character before exit.

Review found and corrected an ownership defect: a read failure previously made
the child disappear from the poll set. It now records `transport_failed` without
freeing the slot; input/resize refuse, another start cannot replace the child,
and local close remains available. A close past ten seconds emits a failure
without escalating into another kill. Application exit separately requests close
and waits within one shared ten-second reap budget; it returns any unobserved
identities rather than claiming clean teardown. A native two-child test proves
the observed-exit shutdown path with undrained output.

The minimal existing-UI slice adds the official Tauri API, a single-epoch bridge
with reply validation, and pure session reducers with epoch/incarnation/replay
fences, bounded display retention, and visible loss markers. IPC connectivity
never enables Start by itself: launch also requires genuine admission and a
bound capability. Transport failure leaves local Close available. No redesign,
raw durable output, alternative lifecycle authority, or Node PTY is introduced.

Review then measured its own remaining Critical live (I1): with the two-fact
reap, ConPTY delivers no EOF while the host still holds the pseudoconsole, so a
native `cmd` exit was observed but never reaped — a session-scoped stall. The
fix is `finalize_reader`: once the exit is observed with the reader still
parked, the host drops its own master/writer handles (child handle and queued
output untouched) so the reader reaches its end and the reap completes on a
later poll. A unit test pins finalize-before-dispose ordering and a native test
proves the production supervisor observes a real `cmd.exe` exit and releases
the slot. Input/interrupt/resize on a finalized terminal answer
`transport_failed`. The contract now records the failed-row/overlay semantics:
`failed` is the reserved reaped-with-failure row with no current producer, the
read-failure overlay refuses only `input`/`resize` on the occupied states, and
shared fixtures must key on `(state, transport_failed, operation)`.

The three tracked-tree guard failures were a scanner defect, not raw-data
residue: the committed Windows `.ico` (binary by construction) was scanned as
tracked text. A frozen exact-path binary-asset allowlist now exempts it in
both scanners, and a companion guard proves every listed path is tracked,
non-empty, and genuinely binary, so the exemption cannot smuggle text past the
scan.

The bootstrap-gated UI never mounted the Work page in a backend-free desktop,
so the status chip was unreachable. The connection indicator now also renders
on the bootstrap loading/error screens — real IPC probe, no backend response
faked, Start still impossible. The packaged real-WebView smoke asserts the
indicator plus epoch IPC, refused unadmitted start, and blocked navigation.

Current checks: 105 Rust library tests (including the native supervisor-exit
proof), six native cmd PTY tests, Clippy all-targets and fmt clean; full
TypeScript convergence 4,442 pass / 0 fail / 215 skips; packaged smoke PASS
with the indicator assertion. Final independent re-review was CLEAN for the
four reviewed corrections, closing C1/I1/I2/M9. The 21 changed paths are enumerated
by that immutable commit; coverageClosure includes Rust ownership/observation,
the two tracked-tree guards, official renderer bridge/reducers and bootstrap
indicator. invalidatedBy: edits to these paths, transport/contract semantics,
frontend/ACL packaging, dependencies or toolchain. No DB proof was rerun: this
slice did not change the TypeScript authority/persistence path. This checkpoint
is not production readiness or a model-consumption receipt.

Ceilings at that checkpoint: `UnavailableAuthority` refuses every start.
Startup-ready, startup-timeout and interrupt confirmation producers were not wired; native
session correlation, admission, K5 consumption and a live terminal pane remain
open. The bridge/reducers do not yet establish live terminal consumption. The
registry byte counter drains within a poll and is not a second backlog budget;
the PTY queue owns actual pending bytes; the overflow gap burns one sequence
regardless of loss volume. Poll mutex latency under sustained output,
unobserved shutdown failure and abnormal-exit coverage remain review items for
the activation slice. No parent gate closes from these library checks.

### Startup timeout producer — checkpoint

Published head: `49ef2d0b158112824c3654cac8a7740b8f7a2655`, based on
`d1b4c12d3b50095f1865a796261704d02c8dc84f`, on `docs/tauri-host-direction`;
local/remote equality verified. Changed paths: `src-tauri/src/supervisor.rs`,
`src-tauri/src/bin/nous-host.rs`, and this plan. First producer for the startup vocabulary, implemented
timeout-first because readiness has no honest local signal yet: `startup_ready`
requires the correlated native-session startup event that does not exist, while
the timeout is a pure local deadline. An accepted `start`/`resume` opens the
30-second contract ceiling in the supervisor; a process still `starting` past
it emits exactly one `startup_timeout`/`deadline_expired`, keeps its slot and
ownership, and is never escalated into a close — an unanswered terminal query
looks identical to a hung CLI, so the report claims only that nothing was
observed. A process that became ready never reports the timeout.

Review returned no Critical/Important findings; its two cheap minors are
closed (a `Closing`-state regression test, and `CLOSE_REAP_DEADLINE` now
derives from the frozen limits like the new constant). One reviewer point is
recorded rather than fixed: with no production writer for the ready state,
every genuinely admitted launch would time out at 30 seconds by construction —
the event truthfully reports non-observation, and only the future
`startup_ready` producer (needs the correlated native-session startup event)
makes it discriminating. Renderers must not surface it as a fault indicator
until then.

Checks at that head: 108 library tests, clippy all-targets and fmt clean;
independent review found no Critical/Important defects. coverageClosure: local
startup-clock arming, one-shot deadline emission, Ready/Closing suppression,
unchanged slot ownership and frozen deadline values. invalidatedBy: supervisor,
command arming, state/ledger changes or any native admission/readiness producer.
Native desktop activation was not exercised; unchanged earlier shell/PTY proof
is not a startup-handshake proof. Ceiling: no readiness producer, no admission
(start is still refused by `UnavailableAuthority`, so the armed deadline is
reachable only by unit test today), no interrupt confirmation, no live terminal
consumer. The existing renderer reducer marks `startup_timeout` as failed;
activation must separate missing readiness from a broken transport before that
reducer is connected to a live pane.

### Next admission slice — internal preparation, not launch

The proposed capture of `deliverStartIntent` into an HTTP response was rejected
after live code inspection: the push adapter converts delivery into `started`,
and merely binding it advertises `connected:true`. Returning an intent from a
pull request proves neither. Keep the old `/start` response and unbound
capabilities unchanged.

The bounded TS slice was published at
`ca154c3624287d22cc01a1b6e3e02a1abaf6c924` against base
`2b7131b339babc119423c3cc0ba66c1a19f67edb`. It extracts the existing canonical
resolve/context composition into one internal helper (`host-control-admission.ts`)
consumed by `createHostControlService.start`; the other controls share its
identity resolver via the unchanged public refusal mapping. Internally distinguish resolver outage
(`authority_unavailable`) from absent execution and context failure; the old
start boundary retains its existing closed wire mapping. Tests must cover
canonical project/session/execution equality, invalid/foreign/absent identity,
resolver outage, disabled/refused/throwing context composition, valid context
passthrough, and unchanged unbound capabilities/start responses. No endpoint,
credential, adapter binding, database schema or event changes in this slice.

reuseDecision: reuse the existing resolver/composer, not a fake delivery adapter.
assetLifecycle: host-control integration owner; current caller is service start,
planned caller is native admission preparation; focused tests plus existing
service/route/registration consumers; retain while either needs the boundary,
retire with both callers. closure: source/tests and bounded check counts only;
no runtime payloads or private state retained. Native channel credential
bootstrap and privileged-vs-preview access still need an explicit host-owned
contract before any compiled context is exposed. No new HTTP resolve endpoint
or process launch is implied by this internal extraction.

Initial verification: seven behavioral RED failures against the minimal helper;
83 focused helper/service/Claude-adapter/HTTP-route/registration tests now pass,
and TypeScript typecheck passes. The P0 test fixture initially failed compilation
because its active-task record did not name the task; it now uses the existing
compiler's exact task identity. Full convergence: 4,451 pass, zero fail, 215
skips; build passes with the existing large-chunk warning; security audit has
zero high/medium and one existing low backup-folder finding; diff check passes.
Independent review is CLEAN (no Critical/Important findings); the reviewer
read primary paths without Git and the coordinator independently verifies base
SHA. Changed paths: `host-control-admission.ts`, `host-control-adapter.ts`,
`__tests__/host-control-admission.test.ts` under `architecture/src/lib/integrations`,
and this plan. coverageClosure: internal canonical identity/context preparation
and existing start/stop/input/resume consumer semantics. invalidatedBy: changes
to those paths, resolver/composer return contracts, wire results, native route
binding or context validation. No PostgreSQL acceptance was run for this
extraction: query/schema/persistence code is unchanged; this is in-process
control-boundary proof only. Current canonical states, including running/terminal idempotence, are
preserved; the helper is not a native spawn authorization. Its output still
requires the existing `buildClaudeStartIntent` validation before outbound use.

### Renderer timeout correction — activation prerequisite

Reuse `src/lib/host-session.ts` and its tests, without adding a pane or changing
layout. A valid startup deadline event records readiness non-observation, not
`transport_failed`; preserve local interrupt/close and keep input unavailable
until correlated readiness. A later valid ready event clears only the startup
timeout; it must not clear a real transport failure or revive an exited/closing
process. Test hostile/stale events, repeat timeout, late readiness and control
availability before enabling any desktop launch. Owner: existing host session
projection; consumer: planned live pane. Retain only source/tests and bounded
verification counts. No raw terminal data is persisted and no capability is
activated by this correction.

Implemented against `ca154c3624287d22cc01a1b6e3e02a1abaf6c924`: five behavioral
RED failures, then a distinct `readinessTimedOut` flag kept apart from `failed`,
phase-gated to a requested launch/resume, cleared only by later valid readiness,
described as missing readiness while a transport failure still outranks it.
Review found an Important stale-readiness defect: `startup_ready` could promote
an unrequested idle session through the null-incarnation match. It was fixed by
requiring a requested launch/resume. The separate Important request for resume
coverage was not added in that checkpoint; it remains a regression-test gap,
not closed by the later re-review's CLEAN verdict on the fixes it inspected.
The misleading "already running" start hint was a Minor, changed to "already
owned" alongside stronger identity/precedence assertions.
Focused 36/36, full suite 4,461 pass / 0 fail / 215 skips after bundle restamp,
typecheck/build pass, security audit 0 high/medium with the one existing low,
diff check clean. coverageClosure: pure reducer event semantics and control/copy
truthfulness for readiness timeout. invalidatedBy: reducer/event vocabulary or
control-surface changes, or any native readiness producer. Ceiling unchanged: no
readiness producer exists, admission stays refused by `UnavailableAuthority`, no
live pane, and no PostgreSQL rerun (no persistence touched).

### Host output pane in the existing UI — display-only integration

Implemented against `5eb770a5c94f5e0e34dd50d54b8766c2bd8b5d9e`: a pure
subscription store (`use-host-session.ts`) wires `connectHostBridge` output and
status events through the existing `applyOutput`/`applyEvent` reducer, and
`HostSessionPane` renders retained chunks as JSX-escaped monospace text with
explicit "output lost" markers, the honest `describeSession` line, and four
force-disabled controls (a wired click handler does not exist, so no control may
render enabled; a source-scan test pins no `dangerouslySetInnerHTML` and no
click handlers). Mounted desktop-only in `WorkPage`, off the Browser canvas,
moving no existing element. Review found three Important defects (a rejected
subscription channel leaked the settled listener, the hook's `bridge` field was
unreachable by render, controls trusted the resting state instead of being
forced off). Re-review confirmed those fixes but returned two remaining Minors
(tooltips and incarnation rebinding). Follow-up code was tested, but no final
independent review of those last edits was obtained before publication; the
prior CLEAN claim was overstated. At current inspection, an unbound disabled
Close still inherits "End the owned CLI process", and a null-to-explicit
incarnation rebind is still ignored. Both need bounded follow-up tests/fixes.
This is an empty-state scaffold in production, not a demonstrated live terminal.
Focused 55/55; full suite 4,480 pass / 0 fail / 215 skips;
typecheck/build pass; security audit 0 high/medium. One transient full-suite
failure was the corpus inventory guard reacting to `git add -N` intent-to-add
entries (three empty blobs sharing one digest), resolved by genuine staging —
not a code defect. coverageClosure: display-only pane, subscription lifecycle,
loss visibility, forced-disabled control truthfulness. invalidatedBy: reducer or
bridge contract changes, an admission/launch consumer, or wiring any control.
Ceiling: no identity is bound in production (`bind` has no caller), no
readiness producer, no admission, no CPR/device-status answering, no launch.

### Shared H0 wire fixtures — scoped parsing proof

Published head: `eb2052fe15374d22b06d134867a2340e2acedde7`.
Base: `71306dc06ce29773c6deba44b36a811b34cfe878`. Task #576 adds 40 synthetic
messages under `docs/plans/contracts/fixtures/nous_local_host_v1/fixtures.json`,
consumed by `src/lib/host-contract-fixtures.test.ts` and
`src-tauri/src/contract_fixtures.rs` (test-only registration in `src-tauri/src/lib.rs`).
No runtime, dependency, schema, credential or frozen-contract change.

The TS suite checks actual outgoing `host_control` args against input/resize
request fixtures, validates responses via the production bridge, and checks
recognition/ignore behavior via the production reducers. Rust checks serde
round-trip/rejection over all four message kinds. Seven named genuine refusals
cannot be replaced by fallback expectations (removal mutations assert each
coverage guard fails); five named hostile serde cases are required on both sides.
Seven events, five details and all six accepted operation phases are represented.
The 16,384/16,385-byte fixtures test the renderer limit; Rust serde accepts both
as strings, not as admissible producer output. Enum additions and full reducer
state semantics are explicitly outside this fixture proof.

Initial missing-file RED was an infrastructure failure, not behavioral TDD.
First review found two Important test gaps (fallback-contaminated refusal
coverage and missing outgoing request comparison); both are corrected.
Independent re-review: specification PASS, quality PASS with one retained
cosmetic Minor (malformed request fixtures fail deep equality rather than an
explicit body-presence diagnostic). Checks below were run by the coordinator,
not by the read-only reviewer. Focused TS: 44/44 plus typecheck; Rust full
library baseline: 109/109, then changed fixture module 1/1 (108 filtered), fmt
and all-target clippy with warnings denied PASS. Final convergence: 4,524 TS
tests passed, zero failed, 215 skipped; build passed with the existing chunk-size
warning; security audit zero high/medium and one existing missing-backup-folder
low; `git diff HEAD --check` passed. No new native window or PostgreSQL acceptance
was run for this test-only slice.

reuseDecision: create one shared fixture set using existing bridge/reducers and
serde structs. assetLifecycle: H0 contract lane owns it; TS and Rust suites are
consumers; retire/migrate on contract supersession. closure: synthetic fixtures,
tests, bounded check counts only. coverageClosure: the four named test/fixture
paths and their existing wire consumers. invalidatedBy: any fixture, serializer,
bridge/reducer validation or frozen wire contract change. No PostgreSQL rerun
is needed because no persistence boundary changed. No native activation,
readiness, K5 delivery or H0 parent acceptance is claimed.

The next native admission step still needs an agreed privileged host channel
and credential bootstrap before binding a real endpoint. An HTTP client class
or dependency alone would not close that boundary; no endpoint/token is
invented as part of this fixture slice.

### Renderer regression follow-up — no new runtime capability

Task #577, base `eb2052fe15374d22b06d134867a2340e2acedde7`, closes the gaps
retained above without redesigning the existing pane. Scope:
`src/components/workspace/HostSessionPane.tsx`, `src/lib/use-host-session.ts`,
`src/lib/use-host-session.test.ts`, `src/lib/host-session.test.ts`,
new `src/lib/host-session-pane.test.ts`, and this plan.

An explicit incarnation now pins a previously unpinned binding; a wrong first
frame is refused, while repeated/unspecified rebinding preserves adopted output.
All four display-only controls explain either host absence or unwired handlers,
not actions unavailable to the user. The unused fabricated identity for deriving
hints is removed. A small presentational view remains called by the same runtime
hook wrapper and is tested through installed ReactDOM's static renderer: disabled
attributes/tooltips, escaped HTML-shaped text, and explicit ordered loss markers.
No layout change or dependency is added. The living architecture and PRD also name the already-published
scaffold/wire checkpoints with their unchanged activation ceiling. A resume-timeout regression now pins
unchanged ownership, local controls and matching late readiness; production
resume logic did not change.

RED: explicit binding stayed null; two rendered-tooltip assertions failed after
separately correcting the test renderer's JSX setup. GREEN: 104 focused tests
including the shared wire suite; typecheck and diff check PASS. The resume test
is added coverage of existing behavior, not claimed as a behavioral RED.
Independent source review: specification PASS, quality PASS, no blocking
findings; the explicit React import is retained because the Node test JSX
transform uses it at runtime (the production build uses automatic JSX).
Final diagnostic rerun: 4,529 passed, zero failed, 215 skipped. The preceding
full run had two failures whose names were lost to summary-only filtering;
without a code change the diagnostic rerun passed. Their cause remains unknown,
not claimed fixed. Build passed with the existing chunk-size warning, security
audit zero high/medium and one existing backup-folder low, typecheck/diff PASS.
These results do not establish flake-free or native acceptance. This follow-up
closes the specifically tested renderer gaps retained in the prior receipts.

reuseDecision: reuse reducer/pane contracts, split only a rendered view consumed
by its real hook wrapper and markup tests. assetLifecycle: renderer owns it;
retire with pane replacement, not with a standalone parallel UI. closure:
source/tests and bounded receipts only. coverageClosure: renderer binding,
disabled copy, markup safety and resume timeout projection. invalidatedBy:
binding, reducer, presenter, bridge or native-control integration changes.
No Rust, database, credentials, launch controls or lifecycle authority changed;
no native window, CPR handling, or live K5 consumption is proven by this slice.

### Admission bridge client — a caller, not a binding

Task #578, base `f82855a002bdbf43b44ecba9ba8ac607d5aac59f`. Adds
`src-tauri/src/bridge.rs`: a loopback HTTP/1.1 client implementing the existing
`AdmissionAuthority` trait, so Rust can *ask* the trusted TypeScript resolver
whether an identity was admitted. Registered in `src-tauri/src/lib.rs`.

It is deliberately not wired into `src-tauri/src/bin/nous-host.rs`. The binary
still installs `UnavailableAuthority` and still refuses every start, because
the endpoint and credential bootstrap remain an open PM decision. Nothing in
this slice invents an endpoint, reads a default from the environment, or
constructs a caller: the module has no consumer in the tree, by design.

HTTP is hand-written over `std::net::TcpStream`. The alternative was an HTTP
client crate, which for one fixed POST and one small JSON answer would have
added a dependency tree and invalidated the lockfile carry-forward, pulling a
full toolchain convergence tier into an otherwise contained slice. If this ever
needs TLS, redirects, chunked encoding, or connection reuse it should become a
crate rather than grow. `Cargo.toml` and `Cargo.lock` are unmodified.

Every failure mode resolves to a closed refusal; there is no path from a broken
bridge to a launched process. `Answer::Admitted` is constructed at exactly one
place, requiring 2xx **and** an exact `contractVersion` **and**
`status == "admitted"`. A non-2xx body is never parsed, so a 500 page
containing `"status":"admitted"` admits nothing. An unrecognised refusal reason
falls to `not_admitted` rather than through. The resolver may not name a
transport-layer refusal the host owns (`stale_host`, `unauthorized_window`):
those collapse to `not_admitted` too.

RED: 10 compile errors against the absent module. GREEN: 13 tests, then 22
across two review rounds.

The first review found no false-admission path and confirmed the declared
ceiling, and returned three Important items, all fixed with covering tests:
(1) the claimed network bound was per-syscall only, so a responder trickling
one byte at a time could hold the calling thread indefinitely — split into
`STEP_DEADLINE` plus a wall-clock `TOTAL_DEADLINE`, since once bound that
thread answers IPC and an unbounded read would freeze the user's own interrupt
and close; (2) `sessionRef` was forwarded unvalidated although a later slice
passes it to a CLI as an argument, so a value like `--dangerously-skip-permissions`
would arrive as a flag — now bounded to 128 bytes of graphic ASCII, no leading
`-`; (3) `BridgeEndpoint` derived `Debug` while holding the token, latent
rather than live, now a hand-written impl printing `<redacted>`.

The re-review confirmed those three closed and found one more Important, which
the fix for (1) had exposed: completeness was still decided by EOF alone. Two
consequences, one availability and one honesty. `Connection: close` is a
request, not a guarantee — HTTP/1.1 defaults to keep-alive and typical
TypeScript frameworks hold the socket, so a **correct** resolver would have
looked like a ten-second outage on every start. And a body cut short after a
complete JSON object would have been parsed as whole. Both close with one fix:
read exactly the declared `Content-Length`, and treat EOF before it as
truncation. A mutation check confirms the guard is load-bearing — removing the
length check reds 11 of the 22 tests, not just the two written for it.

Two added tests initially passed for the wrong reason and were corrected rather
than kept: a hostile `sessionRef` written with a literal quote exercised the
malformed-JSON path instead (now built through serde), and the trickle test
asserted only an upper time bound, which any early failure would satisfy (now
asserts the lower bound too, proving the caller actually rode the ceiling).

Checks at this state: `cargo test --lib` 131 passed / 0 failed (up from a 109
baseline), `cargo fmt --check` clean, `cargo clippy --all-targets -D warnings`
clean, `Cargo.toml`/`Cargo.lock` unmodified. No TypeScript, database, or
renderer path changed, so no full TS suite, PostgreSQL acceptance, or build was
rerun for this slice.

reuseDecision: create, implementing the existing `AdmissionAuthority` trait
rather than a second authority convention. assetLifecycle: the H0 host lane
owns it; the binary becomes its consumer once the endpoint decision lands;
retire it if admission moves off HTTP. closure: source and tests only —
disposable command output was removed rather than retained.
coverageClosure: response parsing, refusal mapping, bounds, and endpoint
construction. invalidatedBy: the frozen wire contract, the `AdmissionAuthority`
trait, the resolver's response shape, or binding it into the binary.

Ceiling: no caller, no endpoint, no credential bootstrap, no readiness
producer, no launch. Loopback is containment, not authentication of whoever
holds the port — the reviewer's standing point that whatever answers that
address receives the bearer token is a **constraint on the pending PM endpoint
decision**, not something this slice closes. Start remains refused. H0, K4, and
K5 parents remain open.

### Unconfirmed interrupt — closing the other half of a silent control

Task #579, base `cb339035fc5b0d7ea34e8f17d4a5066ed0a2d30d`. Scope:
`src-tauri/src/supervisor.rs` and the arming call site in
`src-tauri/src/bin/nous-host.rs`.

The contract has defined `INTERRUPT_DEADLINE_SECS = 5` and the
`interrupt_observed` / `interrupt_unconfirmed` events since it was frozen, with
no producer for either. The supervisor armed the startup and close deadlines
only, so a user who pressed interrupt was told the request had been delivered
and then never learned whether the turn stopped — the same silence the startup
timeout work already corrected for launch.

`Supervisor::interrupt_requested` now arms a one-shot deadline, mirroring
`launch_requested` and `close_requested`. Expiry reports exactly that no
confirmation was observed. It never escalates into a kill or a close, never
mutates state, and retains ownership so the user's explicit close stays
available. A second press while one is outstanding does not restart the clock:
rearming would let impatience postpone the report indefinitely.

Review found the first implementation guarded on `occupies_slot`, which is
vacuous there — `poll` already iterates `live_identities()`, which applies that
same filter. Worse, the case it appeared to defend was reached through a path
it could not see: a reap needs both the observed exit **and** the reader
finishing, so between them a process is known dead while its registry state is
still `Ready`. The deadline crossing in that window would have reported "the
turn never stopped" about a process whose exit is reported one poll later. The
predicate is now `!reaped`, plus an explicit `Closing` exclusion matching the
startup deadline's existing rule that the close path owns reporting once the
user has closed. A mutation check confirms both are load-bearing: restoring the
old guard reds both regression tests.

One test also passed for the wrong reason and was replaced rather than kept —
it queued the exit and the reader end on the same poll, so the function
returned at the reap before the interrupt block was ever evaluated.

RED: four compile errors against the absent method. GREEN: `cargo test --lib`
135 passed / 0 failed (up from 131), `cargo fmt --check` clean, `cargo clippy
--all-targets -D warnings` clean, `cargo check --bin nous-host` clean.

An incident worth recording: a PowerShell mutation-check script rewrote the
file with `-Encoding utf8`, which corrupted every non-ASCII literal — including
the `"aéb"` assertion in an unrelated UTF-8 decoding test, turning a real
guarantee into mojibake that still passed against its equally-corrupted input.
It was caught because that test failed during the mutation run for a reason
unrelated to the mutation. Repaired per line; the diff is 195 insertions and
one deletion, confirming no residue. Whole-file rewrites are not an acceptable
mutation technique on files with non-ASCII content.

reuseDecision: reuse the existing `Watch`/deadline pattern rather than adding a
second timing mechanism. assetLifecycle: the supervisor owns it; the renderer
projection is its consumer; retire with the event vocabulary. closure: source
and tests only. coverageClosure: interrupt deadline arming, one-shot emission,
and the reaped/closing exclusions. invalidatedBy: the event vocabulary, the
reap ordering in `observe`, or an `interrupt_observed` producer.

Ceiling: no `interrupt_observed` producer exists. Confirming that a turn
actually stopped needs an observation source that does not exist yet, and
terminal text reading "done" may never drive lifecycle status — so this closes
the unconfirmed half only. No native Windows/ConPTY interrupt proof was run,
the renderer is not yet asserted to surface the event, and no control is
activated. Start remains refused.

### Device-status answerer — the renderer obligation, unwired

Task #580, base `139a4f3ae789f1241af0fa7533115d24f5a33829`. Adds
`src/lib/device-status.ts` and its tests. Nothing else changes.

The contract records a measured ConPTY behaviour: the CLI opens with a
cursor-position query (`ESC [ 6 n`) and writes **nothing further — not even its
banner** — until the terminal answers. Unanswered, the pane stays permanently
blank and looks exactly like a hung launch. The contract assigns answering to
the renderer, because the host deliberately does not parse escape sequences and
could not answer without becoming a terminal emulator.

This is a pure scanner: text in, replies out. It writes nothing. The real
engineering is the streaming case — the PTY reader splits on byte counts, so a
query straddling two frames is the normal case, and a carry buffer is required.
Recognition is exact (`ESC[16n`, `ESC[?6n`, `ESC[6m` are not answered), because
a reply becomes a write into the CLI's stdin: input the user never typed.

Review returned two Important items, both fixed. (1) The match loop re-sliced
the buffer per hit and capped nothing, so a megabyte of query bytes — a CLI
printing a log, not necessarily an attacker — meant quadratic copying plus
unbounded unsolicited writes; it now scans by index with
`MAX_REPLIES_PER_CHUNK`, and the scan continues past the cap so the carry tail
stays correct. (2) **Recorded, not fixed:** CPR is also used to *measure* a
terminal — write `ESC[999C`, query, read the column back as the width. A fixed
`1;1` answers "one column wide" and can drive such a CLI into pathological
wrapping. That is a different and lesser failure than the blank pane, but it is
real, and fixing it needs the pane's live column count rather than a constant.
The comment now names the consequence instead of calling `1;1` unconditionally
honest. If garbled wrapping appears once a writer exists, suspect this first.
Also recorded: only `ESC[6n` is answered, so a CLI using the private
`ESC[?6n` variant would still get silence and still show a blank pane.

Two tests passed for the wrong reason and were replaced rather than kept: one
asserted only `pendingBytes() === 0` under a name promising more, and the cap
test asserted `<= 64` where the true value is `0`, so it held under almost any
mutation. The carry state is now pinned exactly (`=== 3` after a genuine
prefix, `=== 0` after a dead one). Coverage added for a realistic CSI prelude,
an invalidated prefix, a mid-query chunk split, a re-query after bulk output,
and the two-escape case that justifies taking the last escape.

RED: module absent. GREEN: 10 tests, then 17 after review. Mutation check:
removing the carry buffer reds exactly the two split-chunk tests. Full suite
4,546 passed / 0 failed / 215 skipped; build passes with the existing
chunk-size warning. One earlier full run reported a single failure whose name
was lost to summary-only filtering; it occurred before the new files were
staged — the same shape as the corpus-inventory guard reacting to unstaged
files seen at `71306dc` — and two subsequent runs were clean. Recorded as
unreproduced with cause unconfirmed, not claimed diagnosed.

reuseDecision: create; no existing module scans terminal output, and the Rust
side must not (contract section 2). assetLifecycle: the renderer owns it; its
consumer is the future writer seam; retire it if the pane becomes a real
terminal emulator. closure: source and tests only. coverageClosure: query
recognition, streaming carry, and reply bounds. invalidatedBy: the recognised
query set, the reply value, or wiring a writer.

Ceiling: **no caller.** Nothing writes these replies, because writing means
`send('input', ...)`, which needs a bound admitted identity production does not
have — the same gap that blocks every other control. So the blank-pane failure
is *not* fixed by this slice; the answer exists but is not yet delivered. No
native ConPTY re-verification was run. This is not a terminal emulator and
models no cursor.

### Pane status coverage — and an isolated pre-existing flake

Base `89a9082ee096d8a76055139b5a4c4c89d97ab9c4`. Two renderer paths:
`src/lib/host-session-pane.test.ts` and a corrected ceiling comment in
`src/components/workspace/HostSessionPane.tsx`.

The reducer's handling of `interrupt_unconfirmed` and `readinessTimedOut` was
tested; whether either ever reached the DOM was not. That gap matters
precisely because those two slices exist to end a silence — a status the pane
never renders leaves the user exactly as uninformed as before. Three markup
tests now pin it: the unconfirmed interrupt states that the process remains
owned, a readiness timeout is stated without claiming a transport failure, and
a real failure outranks the timeout when both flags are set.

Honest framing: all three passed on first run. This is **added coverage, not a
fixed defect** — no production behaviour changed. A mutation check confirms the
tests bind: deleting the pane's unconfirmed-interrupt line reds exactly the one
test written for it. The pane's ceiling comment still claimed device-status
queries were "out of this slice"; the answerer now exists at `89a9082`, so the
comment names the real remaining gap instead — the answerer has no writer.

**Pre-existing flake, isolated and NOT introduced here.** The full suite failed
on `disposable browser smoke ... profile gone` twice running: after a
successful `disconnectBrowser`, the disposable Chrome profile directory still
existed. Isolation: the test passes alone; the failure appears only under the
full suite's parallel load; and a full run at the pushed baseline with these
changes stashed **also failed** — with a *different* browser test
(`cancelSession removes session and locks synchronously`). A failure that moves
between tests across runs, reproduces without the change, and disappears in
isolation is a race in the browser suite's teardown on Windows, where Chrome
releases profile handles asynchronously after exit. The final run with these
changes rebuilt and applied: 4,549 passed / 0 failed / 215 skipped.

Recorded rather than fixed: the browser lane is not this lane, the cause is
diagnosed but unproven, and the smoke test does clean up after itself in its
`finally` (verified — no profile residue accumulates from these runs). Worth a
bounded slice of its own; not worth widening this one to reach it.

### Device-status writer — the obligation discharged, still unreachable

Base `416b7bf1d8d6ce205dcf6fd9d51bb72ee16e44a8`. Changed paths:
`src/lib/use-host-session.ts`, `src/lib/use-host-session.test.ts`,
`src/components/workspace/HostSessionPane.tsx`, plan.

The answerer landed at `89a9082` with nothing calling it. This connects it:
`attachHostBridge` now feeds delivered output through one answerer per
attachment and writes each reply back through the bridge's `input` operation.
One answerer per attachment, not per frame — the PTY reader splits on byte
counts, so a query straddling two frames is the normal case and its carry
state must survive between them.

Two boundaries were designed in rather than discovered: the reply is addressed
to the identity this projection owns, never to anything in the frame, so host
output cannot redirect a write at another execution; and `write` is optional
on the bridge interface, so a read-only bridge stays read-only and simply
answers nothing.

RED was genuine: 3 of 9 new tests failed against the absent writer. The other
6 assert that nothing is written (no session, after dispose, after exit,
ordinary output, refused write, absent writer) and passed before the change —
they are guards, not evidence of the feature, and are recorded as such.
Mutation checks confirm two guards bind: dropping `session.exited` reds the
exited test, dropping the `active` check reds three including the dispose
test. Full suite 4,558 passed / 0 failed / 215 skipped, build OK, typecheck
clean. The browser flake recorded above did not reproduce this run, which is
what an intermittent race looks like — it is not evidence it is gone.

Ceiling, and it is the whole point: **this path cannot execute in production
today.** Answering requires a bound admitted identity; start is still refused
by `UnavailableAuthority`, so no session exists and the writer never fires. No
native ConPTY handshake was proven — a CLI has never actually been unblocked
by this code, only by its tests. What this closes is the renderer half of the
contract obligation, so that when admission lands the pane is not silently
blank for a reason nobody remembers.

reuseDecision: reuse the existing answerer and the bridge's frozen `input`
operation; no new transport, no new vocabulary. assetLifecycle: the hook owns
the wiring, the pane consumes it, retire with the renderer obligation.
closure: source and tests only. invalidatedBy: admission landing (which makes
this reachable and demands a live ConPTY proof), or the reply becoming
layout-derived rather than constant.

Still open and unchanged: the constant `1;1` reply misreports terminal width
to a CLI that measures by CPR, and start remains refused pending the endpoint
and token bootstrap decision.

### Control availability — naming the real refusal

Base `be956f81f71253d406a5d3bf7377d2058d726ba6`. Changed paths:
`src/components/workspace/HostSessionPane.tsx`, `src/lib/host-session.ts`,
`src/lib/host-session-pane.test.ts`, `src/lib/use-host-session.test.ts`, plan.

The pane hardcoded one blanket hint — "Controls are not wired in this build" —
on all four controls, while `describeControls` already existed, was tested
against every phase, and knew the actual reason. Blaming the build sends the
user hunting a bug that is not there; the truth is either that Nous has not
admitted this work or that the admission bridge is not connected, and only one
of those is something anyone can act on. The pane now derives availability
from the contract instead of asserting it.

**A real defect surfaced, and only because an old assertion resisted.** The
displaced test required no owned-process language on an unbound pane. It kept
failing after the swap: `describeControls` emitted "End the owned CLI process."
and "Interrupt requests do not prove the turn stopped." unconditionally — hints
describing action on a process that did not exist. Fixed at the source in
`host-session.ts` (both now read "No session is owned." when nothing is), not
by relaxing the test. Had the assertion been loosened first, a disabled Close
button would still be claiming an owned process today.

One test of mine was wrong and was corrected rather than accommodated: I
asserted that an unadmitted running session refuses all four controls. It does
not, and should not — admission gates *starting*, never *stopping*. A process
this pane already owns stays interruptible, closable and writable, or the user
cannot end what is theirs. Only start refuses, because one session is already
owned.

The `pane source guards` check required a literal `enabled: false` in the pane
source. That literal no longer exists and pinning it would pin a dead
implementation, so the guard now asserts the pane calls `describeControls` and
contains no literal `enabled: true` — an invented `true` is how a dead control
starts looking live.

RED was genuine: 4 of 5 new tests failed against the hardcoded hint. Full
suite 4,563 passed / 0 failed / 215 skipped; build OK; typecheck clean.

Ceiling: **the controls still do nothing.** No `onClick` is wired, and the
source guard still forbids one — an enabled button without a wired admission
path is a fake control, which is worse than a disabled one. What changed is
that each control now states truthfully why it refuses. Start also remains
refused end to end by `UnavailableAuthority`, so `startCapable`/`admitted` are
false in production and the enabled paths above are reachable only by test.

reuseDecision: reuse `describeControls` rather than duplicating availability
logic in the view. assetLifecycle: the contract module owns availability, the
pane consumes it, retire together. closure: source and tests only.
invalidatedBy: handlers being wired, or admission landing.

### Endpoint handoff — the bootstrap decision, resolved and narrowed

Base `8ff67138d331a61fabb90a9f1e16b7c6a8230245`. New paths:
`architecture/src/lib/integrations/host-endpoint-handoff.ts` and its test.

**The blocking decision was partly a false premise, and measuring it first
shrank the work.** Earlier receipts recorded "the bridge needs an endpoint
address and token bootstrap" as an open question. Inspecting live state shows
most of it already exists: the admission endpoint is
`POST /api/host-control/start` (`routes/host-control-routes.ts:153`, mounted at
`server.ts:495`, resolving through `resolveAdmittedStartExecution`), the bind
and port are the established `NOUS_V2_BIND`/`NOUS_V2_PORT` (127.0.0.1:4500),
and the credential header is the existing `x-nous-session`. No new endpoint,
port convention, or auth scheme was invented. The genuine gap was only this:
Rust does not know the port or the token.

PM chose the user-directory handoff. The reason it beat an environment
variable is specific rather than stylistic: **this host spawns CLI child
processes, and children inherit the parent environment**, so an env-carried
token would attach the admission credential to every CLI the host launches,
readable from an ordinary process listing. A file read once at startup and
held in memory is inherited by nothing.

What the module refuses is as important as what it writes. It will not publish
a token beside a non-loopback bind, and will not publish an endpoint with no
token — both failures are silent otherwise, looking fine until something else
is already reading the port. The same checks run again on **read**, because
the file lives on disk and could have been edited after it was written;
trusting it because this module once wrote it correctly would trust an
attacker's edit just as readily. A mutation check confirms the read-side
loopback guard binds. Writes go through write-then-rename so a host reading
mid-write sees a live endpoint rather than a truncated one, with owner-only
permissions set before the file holds the token.

Also recorded, because it justifies treating the session token as a
credential rather than a label: request scope is **server-owned**
(`host-control-routes.ts:82-83`) — `projectId`/`sessionId` in a request body
are compared but never select a scope. The header is what determines which
execution gets admitted.

RED was genuine (module absent). Full suite 4,573 passed / 0 failed / 216
skipped; typecheck clean. The one skip is the permission-bit assertion, which
is meaningless on Windows and skipped there rather than faked.

Ceiling: **nothing calls this yet.** Nous does not write the handoff at
startup, `nous-host.rs` still installs `UnavailableAuthority`, and `start`
remains refused end to end. This is the mechanism only, deliberately landed
before the caller so the security properties could be reviewed without a live
admission path riding along. Residual risk stated in the module: the file is
protected by filesystem permissions, so anything already running as this user
can read it — the same boundary as the user's shell history or SSH keys.
Defending past that needs OS-level secret storage, a separate decision.

reuseDecision: reuse the existing endpoint, port convention, and session
header; create only the handoff file. assetLifecycle: Nous writes it, the Rust
host reads it, retire when admission moves to an OS keystore or an inherited
launch channel. closure: source and tests only. invalidatedBy: a change to the
session-token scheme, or Tauri taking over launching the server.

### Local admission bootstrap — the caller, and two corrected premises

Base `211459ea95d94c7589c6dc3f0cb50cf4b0f06af6`. New paths:
`architecture/src/lib/integrations/host-endpoint-startup.ts`,
`architecture/src/routes/native-admission-routes.ts`,
`scripts/acceptance/native-admission-fixture.ts`, `src-tauri/src/endpoint.rs`,
three new test files and one new guard. Modified: `architecture/src/server.ts`,
`host-endpoint-handoff.ts` and its test, `host-control-registration.test.ts`,
`src-tauri/src/bridge.rs`, `src-tauri/src/bin/nous-host.rs`, `src-tauri/src/lib.rs`,
`.gitignore`.

**Two premises in the receipt above were wrong, and a read-only audit before
writing code is what caught them.** First: the frozen Rust contract does not
POST to `/api/host-control/start`. `bridge.rs` targets
`/api/host-control/admission/start` and `/admission/resume` — paths with **no
TypeScript producer at all** — and expects `{contractVersion, status:
'admitted'|'refused', reason?, sessionRef?}`, a response vocabulary that
likewise had no producer. Second: the bridge authenticated with `Authorization:
Bearer` only, so "the credential header is the existing `x-nous-session`"
conflated two orthogonal things. They are not interchangeable: **the bearer
authenticates the native host process; `x-nous-session` selects which
server-owned session scope the request lands in.** The correct fix was to build
the missing TypeScript producer, not to bend the frozen Rust contract to an
endpoint that answers a different shape.

`routeNativeAdmission` is that producer. It adds no authority of its own: it
reuses `resolveAdmittedStartExecution` and `buildClaudeStartIntent`, and the
server now hoists **one** `composeTaskContext` shared by the native route and
`createHostControlService`, so the two paths cannot drift into disagreeing
about context. Server-owned scope is compared before any lookup runs, so a
foreign session is refused without touching the ledger. Envelope violations
(anything but the exact four keys, or an id outside `ID_RE`) never reach
authority.

`attachHostEndpoint` generates 32 random bytes per server run and publishes
the handoff **only after a successful loopback listen** — a `0.0.0.0` listener
never publishes — removing it on close and on process exit. Removal is
owner-token-gated: a stale instance's cleanup cannot delete a newer server's
handoff. Restart rotates the credential, and `LocalAdmissionAuthority` re-reads
the file on every admission attempt rather than caching it, so rotation is
picked up without restarting the host.

The cross-language test is the part worth citing: `endpoint.rs` spawns Node
running the real `routeNativeAdmission` over a real loopback socket and asserts
`resolve_start == Ok(())`, `resolve_resume == Err(ResumeUnavailable)`, a foreign
session `Err(NotAdmitted)`, and that the handoff file is gone after the fixture
exits. It exercises the actual route code, not a Rust-side mock of it.

Secrets and Git: `host-endpoint.json` and `host-endpoint.json.*.tmp` are
gitignored, verified by `git check-ignore -v` resolving both to `.gitignore:22`
and `:23` from repository root and from a nested directory. The token is never
logged, never printed by the fixture, and redacted from `BridgeEndpoint`'s
`Debug`.

Review returned CLEAN after one correction: its Critical finding ("the bridge
never sends `x-nous-session`") rested on a read that predated the edit, and it
retracted against `bridge.rs:163`.

Verification: Rust 141 lib tests + 9 integration pass, `fmt --check` clean,
`clippy --all-targets -D warnings` exit 0. TypeScript full suite 4,804 tests /
0 failed / 216 skipped; typecheck, build and security audit clean (one
pre-existing low advisory). One earlier full run failed a single unrelated
browser test (`compact/dark: each route is reachable from the rail`) under
parallel load; it passed 36/36 in isolation and the re-run exited 0. That is
the known browser-suite race already recorded in this plan, not a regression
from this wave.

Ceilings, explicitly. **Start is admitted only for a canonical admitted
execution whose intent is `schemaVersion '1'`.** A `'2'` intent — compiled K5
context — is refused `context_incomplete`, because the native transport cannot
carry those bytes yet and silently stripping context would be worse than
refusing. **Resume is refused `resume_unavailable` in every case**; no native
resume mapping exists anywhere in the stack, and the adapter still hardcodes
rejection. **There is no end-to-end proof against the production server and
PostgreSQL** — the cross-language test used a stub resolver, so what is proven
is the wire and the refusal vocabulary, not a real admitted launch. The pane
still hardcodes `startCapable`/`admitted` false, so nothing in the UI can reach
this yet.

reuseDecision: create the native route and the startup publisher; reuse
admission authority, the intent compiler, the context composer, and the handoff
module unchanged. assetLifecycle: server owns publication and the bearer, Rust
owns reading, retire when V2 transport or an OS keystore replaces the file.
closure: source, tests, and one disposable acceptance fixture; no runtime
residue. invalidatedBy: a change to `ID_RE`, to the frozen refusal vocabulary,
or to who owns session scope.

### Post-bootstrap reconciliation and next executable slice

At `6db95bd644a36a6adc94f0d77cca4b1dd8d61739`, README, governance,
PRD, DoD, living architecture and the shell reproduction section are reconciled
to wired V1 admission, not the removed unavailable-authority stub. Independent
source review: CLEAN. Documentation/acceptance guards: 65 passed, zero skipped;
`git diff --check` clean. Fresh offline desktop build and real-WebView smoke
passed: packaged React visible, actual epoch IPC, refused unadmitted start,
external navigation blocked. This remains shell proof, not an admitted session.

Next implementation order under the existing H0/K5 approval:
1. Close the startup terminal-query cycle with RED -> GREEN tests. User `input`
   is correctly refused while `starting`, but the renderer's terminal reply
   currently uses that same operation. Add a separately bounded, owned terminal
   protocol reply rather than enabling arbitrary input before readiness.
2. Bind packaged UI data to the local backend (the Vite proxy does not exist
   for packaged `tauri.localhost` assets); retain private bearer handling in
   Rust and existing server-owned session scope.
3. Carry canonical selected execution identity to the existing pane, revalidate
   admission at launch, then bind correlated startup/context delivery using the
   existing SessionStart compiler/consumer. Do not disable mandatory context to
   make a launch look accepted.
4. Run an admitted real CLI/Desktop path with isolated PostgreSQL and flags ON,
   checking visible output, input/close and exact context consumption separately.

reuseDecision: reuse host ownership, renderer query parser and current hook/context
contracts; no new agent runtime or visual redesign. assetLifecycle: reply frames
are transient per owned process, dropped at disposal; retained outputs are source,
tests and bounded receipts only. Parent H0/K5 gates remain open.

### Owned terminal startup replies — `nous_terminal_reply/v1`

Diagnosis: the CLI writes nothing until its `ESC[6n` cursor query is answered,
but the renderer's answer travelled the `input` operation, which `Starting`
correctly refuses. Widening that refusal would have let any pane write arbitrary
bytes into a process before readiness, so the frozen `nous_local_host/v1`
enum and its `(Starting, Input) => Reject(NotRunning)` cell are unchanged.

The reply now travels a separate Tauri command, `host_terminal_reply`, carrying
a closed shape with `deny_unknown_fields` and no text field at all: the renderer
claims "frame N carried K cursor queries", Rust constructs only `ESC[1;1R`
repeated K times. Accepted only for the operator window, the current epoch, an
owned identity at the exact incarnation, a sequence the host already emitted,
and states `Starting|Ready`. Retries dedupe on the last `(sequence, count,
result)` slot; the write is reserved before I/O so a failed write never repeats.
A per-frame cap alone would still make ordinary output containing query bytes an
unbounded stdin channel, so each owned process also carries a lifetime ceiling of
64 replies, past which the answer is `request_capacity`.

A real defect surfaced from the live WebView probe, not from reasoning:
`capabilities/operator.json` never granted `core:event:allow-listen` /
`core:event:allow-unlisten`, so the packaged window could never subscribe to
`nous://output` or `nous://event` — the pane would have stayed blank in a
shipped build while every test passed. Both permissions are now granted and the
probe re-run asserts the registration.

Evidence: Rust serial run green (fmt/clippy clean; 141 lib, 8 terminal_reply,
6 pty_live, 2 claude_cli_live, 1 discovery), including a real `cmd.exe` ConPTY
that emitted its query, received the reply through the real dispatch path,
resumed output, stayed `Starting`, and reaped cleanly. TypeScript suite green
after rebuild; the packaged smoke passes with the event-listen and
unowned-reply refusal probes active.

Ceilings: no production caller binds a pane to an execution yet, so the
handshake is proven by tests and probes rather than by a shipped launch;
the reply is fixed at row/column 1;1, a display limitation, not a claim about
the real cursor; `startup_ready` still has no producer; the pty backpressure
test remains load-sensitive under parallel runs and is asserted serially.

reuseDecision: create a bounded side channel rather than widen a frozen enum.
assetLifecycle: Rust owns the reply bytes and the ceiling, the renderer owns
parsing; retire when the CLI no longer probes the terminal or a real cursor
model exists. closure: source, tests, contract section; no runtime residue.

### A pane bound to work an authority admitted

The pane had no production identity binder: `bind` existed and nothing called
it, so Start could never name real work whatever the host reported. Closing that
needed an identity the renderer is not allowed to invent, so it is assembled
from two places that already own it.

Recent-work now carries `executionId`, taken from the event's own
`host_execution` subject — the same subject the host-control ingest stamps —
under the identifier grammar admission enforces. Rows describing something else
carry null; a value the resolver would refuse carries null. The payload is never
consulted, so an unrelated event cannot advertise an execution it does not
describe.

`GET /api/host-control/admission-status?executionId=<id>` then answers whether
that one execution is admitted, reusing the existing `resolveHostExecution`.
Project and session in the answer are the server's own resolved scope; an
unresolved execution answers `admitted: false` with no identity at all, because
echoing the requested id back would let a pane offer controls over work nothing
vouched for.

That read belongs to the pane, not the work canvas. Wiring it into WorkPage
tripped the existing guard forbidding `/api/host-control` there — correctly: the
canvas is a read-only lifecycle projection, and a second surface holding a path
to an owned process splits the audit of who can touch one. The canvas hands over
an execution id; the pane owns the boundary. The guard was left as it was.

Binding requires an admitted answer, an identity inside it, and an epoch the
host reported to this window; `hostEpoch` moved into store state because reading
it off an existing session is circular before the first bind. An absent host
clears it, so a restarted host cannot inherit a pane.

Evidence: full TypeScript suite 4816 tests, 4600 passed, 0 failed, 216 skipped
after rebuild; documentation/governance guards 212 passed. RED first at each
step — the subject-derived identity, the route, the readable-answer contract, and
the epoch in state each failed before their implementation existed.

Ceilings: the controls render their real availability but still send nothing —
pressing Start performs no host operation, so this pane observes an admitted
session rather than driving one. The packaged build still needs a fetch base URL
and a CSP `connect-src` allowance for loopback, so this path is exercised
against the development server, not a shipped bundle. `startup_ready` still has
no producer.

reuseDecision: reuse `resolveHostExecution`, the event subject the ingest already
stamps, and the existing pane/controls projection; no new authority and no
visual redesign. assetLifecycle: the route is read-only and server-scoped, the
pane owns the host boundary, retire when execution identity reaches the renderer
through a richer admitted-work contract. closure: source, tests, contract and
DoD text; no runtime residue.

### Controls that actually send

The pane rendered honest availability and pressed nothing: `phaseFromResponse`
had no consumer and no button had a handler, so a user with admitted work still
could not start it. A guard even pinned that state, forbidding `onClick` in the
pane because "an interactive control without a wired admission path is a fake
control" — true while the path was missing, and no longer the thing to protect.

Sending goes through one gate. `sendControl` re-checks the SAME
`describeControls` result the button renders and refuses on an unbound session,
so a control the pane shows as unavailable cannot reach the host by a shortcut.
The guard now asserts that gate instead of forbidding interaction: a handler
calling the bridge, `invoke`, or `fetch` directly fails it. `input` still sends
nothing — it needs text this pane does not collect.

An accepted response advances the session through a new `response` action, which
applies only for the bound identity and current epoch; a refusal moves no phase,
so a refused Start leaves the pane telling the truth. `send` resolves false when
no bridge exists, which is not a refusal the host gave.

The live probe then found something worth keeping: with no Nous service running,
workspace bootstrap fails and the app stops at its service-unavailable screen —
the Work page and its pane never mount. That is correct behaviour, not a defect:
a desktop that cannot reach its lifecycle authority must not offer controls over
work it cannot resolve. The probe's first assertion demanded the pane
unconditionally and was wrong; it now asserts the pane's controls when it is on
screen, and otherwise asserts the bootstrap screen is what replaced it, so a
silent render failure still fails.

Evidence: full TypeScript suite 4819 tests, 4603 passed, 0 failed, 216 skipped;
`nous-host` rebuilt; the packaged WebView probe passes with the pane/bootstrap
check, event-listen registration and unowned terminal-reply refusal active. RED
first for both the gate and the response action.

Ceilings: the send path is proven by unit tests and by a packaged build that
refuses; an accepted Start against a live admitted execution still needs the
production server and isolated PostgreSQL. The packaged build continues to need
`VITE_API_BASE_URL` and a CSP `connect-src` loopback allowance before it can
reach that server at all. `input` has no text affordance; `startup_ready` still
has no producer.

reuseDecision: reuse `describeControls`, `phaseFromResponse` and the existing
bridge `send`; no new operation and no widened vocabulary. assetLifecycle: the
gate lives beside the pane that renders availability, retire if control
availability ever moves out of the renderer. closure: source, tests, guard
rewrite, probe; no runtime residue.

### The packaged window can reach its own service

A premise recorded in the previous receipt was wrong and is corrected here.
That receipt said the packaged build needed `VITE_API_BASE_URL` and a CSP
`connect-src` loopback allowance. Reading the auth path showed a third and
larger obstacle: the browser preview only works because the Vite proxy injects
`Authorization: Bearer $NOUS_V2_API_TOKEN`. A packaged build has no proxy, so
`/api/project` and `/api/session` answer 401, `bootstrapWorkspace()` fails, and
the app stops at its service-unavailable screen — exactly what the live probe
showed. Origin and CSP were never the binding constraint; the missing
credential was.

Handing the token to the webview was rejected: `endpoint.rs` states that
secrets never enter renderer state or argv, and a token in a renderer is a
token in every page that renderer can be made to load. Loosening `authorized()`
for the desktop origin was rejected too — an Origin header is renderer-supplied
and proves nothing. So the Rust host, which already holds the local handoff
credential, makes the read itself: the renderer sends a path, never the token.

The credential's reach is bounded on both sides independently. The service
grants it four exact GET paths beside admission (`isDesktopReadPath`), and the
host checks the same list before spending it (`api_read.rs`). Exact paths, not
prefixes: a prefix on `/api/project` would carry `/api/project/switch` and turn
a read credential into one that re-scopes the operator's project. The method is
part of the decision — admission stays POST-only, reads GET-only, and an
unnamed method authorizes nothing — so a read path can never be written through
this credential. Admission remains native-only; every other protected path
keeps its API-token check and merely *also* accepts the native credential, so
the website preview is unaffected.

Because reads travel IPC, no loopback CSP allowance and no
`NOUS_V2_ALLOWED_ORIGIN` entry were needed: the attack surface is smaller than
the plan this replaces. `tauri.conf.json` is unchanged.

The probe caught a real ordering defect that reasoning had missed: `read`
consulted the endpoint before the allow-list, so a forbidden path reported
`authority_unavailable` whenever no service was running — a permanent refusal
disguised as a temporary one. The allow-list now runs first, pinned by a unit
test as well as the probe.

Evidence: full TypeScript suite 4826 tests, 4610 passed, 0 failed, 216 skipped;
Rust lib 147 passed, 0 failed; packaged WebView probe PASS, now asserting that
an allow-listed read reports `authority_unavailable` with no service and a
forbidden path is refused `unsupported_operation` by the host itself. RED first
for the allow-list, the server gate, and the renderer reply reader.

Ceilings: this proves the desktop *can* reach the service and that the
credential is bounded; it does NOT prove a successful bootstrap against a
running service, which needs the production server and isolated PostgreSQL.
Only GET reads take this path — mutations still fall through to `fetch` and are
unavailable to a packaged build. `input` still has no text affordance;
`startup_ready` still has no producer; resume is still refused everywhere.

reuseDecision: reuse the existing endpoint handoff, its bearer, and the bridge's
HTTP exchange; no new credential, no new transport, no widened contract
vocabulary. assetLifecycle: the service owns its allow-list and the host owns
its own, retire both when a V2 transport or an OS keystore replaces the file
handoff. closure: source, tests, probe assertions; `runtime/*.txt` scratch
deleted. invalidatedBy: a change to who may hold the endpoint credential, or a
path entering the allow-list that is not a pure read.

### The desktop runs: a packaged window bootstrapped against a live service

The previous receipt could only claim the desktop *could* reach the service.
This one is the launch it named as its own ceiling: production server on
`127.0.0.1:4500` against the disposable acceptance cluster
(`127.0.0.1:55433/nous_acceptance`, 47 migrations applied, acceptance PASS),
packaged window, real WebView. Result: **workspace BOOTSTRAPPED — the Work
surface and its host pane mounted**, reached through the host read path with no
API token in the renderer.

Two defects stood between the last receipt and that result, and neither was
visible from reasoning alone.

**Chunked reads reported a healthy service as an outage.** The bridge decided
completeness by `Content-Length` only. Reading the wire showed the service
answers GET with `Transfer-Encoding: chunked` and no length at all, so the read
ran to EOF and returned `authority_unavailable` — a working service
indistinguishable from a missing one. The read loop now also completes on the
terminating zero chunk, and the body is joined before it reaches the renderer;
malformed framing is refused rather than passed on half-decoded. The refusal
path for a genuinely absent service is unchanged.

**The probe measured too early.** Bootstrap is asynchronous; sampling the DOM
immediately caught the "Connecting…" frame and reported a successful bootstrap
as a failed one. The probe now waits for either outcome to settle. This was a
false negative in the *measurement*, and it had been about to be recorded as a
product failure.

The probe is now honest in both directions, which is what makes the PASS worth
anything: with the service running it reports BOOTSTRAPPED and asserts the
allow-listed read answered 200; with the service stopped it reports the
authority unavailable and that the app stopped at its service screen. Both were
observed on this workstation by starting and then stopping the server —
verified by killing the exact PID after finding the first stop had left the
child process listening.

Evidence: full TypeScript suite 4826 tests, 4610 passed, 0 failed, 216 skipped;
Rust lib 150 passed, 0 failed; acceptance harness `acceptance_pass` on the
isolated cluster; packaged WebView probe PASS in both service-up and
service-down modes. RED first for chunked decoding, reproducing the live
`authority_unavailable` before fixing it.

Ceilings: this proves bootstrap and bounded reads, NOT an admitted launch. An
unadmitted start is now refused `not_admitted` by the live authority rather
than `authority_unavailable` — the authority was reached and said no, which is
progress, but no execution has been admitted and no CLI has been launched.
Mutations still do not travel the host path. `input` has no text affordance;
`startup_ready` has no producer; resume remains refused everywhere. The
disposable cluster was stopped and removed after the run.

reuseDecision: reuse the existing bridge exchange, endpoint handoff, acceptance
harness, and probe; no new transport and no new credential. assetLifecycle: the
chunked decoder belongs to the bridge that frames these requests, retire it if
that transport is replaced. closure: source, tests, probe assertions; scratch
and cluster removed. invalidatedBy: the service adopting a different transfer
encoding, or reads moving off this host path.

#### Receipt — the packaged Start reaches the host and its refusal is legible

Measured on this workstation against the isolated disposable cluster, the real
production service, and the packaged WebView, by clicking Start in the window
rather than by calling a function. Result: **the control reached the native
route and the route's answer is now visible — `context_incomplete`. No CLI was
launched, and none should have been.**

Two defects sat between an admitted execution and a legible answer.

**An admitted dispatch could not be selected.** Registration emits
`lifecycle:task:updated` under a `lifecycle_task` subject, while recent work
read an execution identity only from `host_execution` subjects. The direct
admission read said `admitted: true` and the Work row still carried no
execution, so Start stayed disabled over work an authority had already
admitted. Recent work now reads that identity from the execution table itself,
joined on the exact active submission — project, plan, plan version, run, task,
generation, `status='active'`, `state='dispatched'`, and all four
capsule/dependency values. The identity is matched against the payload, never
sourced from it, so no event can advertise work it does not describe, and no
task id is promoted to an execution. The event window is still capped before
the join.

**A refusal looked like a dead button.** The bridge decoded the rejected
response and the reducer discarded its reason, projecting accepted phase
changes only. Pressing Start against a schemaVersion 2 intent therefore
appeared to do nothing at all. One validated refusal is now retained per
session and rendered independently of phase; an accepted control or a new
binding clears it. Foreign identity, stale epoch, wrong contract version, and
unrecognized reasons still move nothing.

Evidence: full TypeScript suite 4829 tests, 4612 passed, 0 failed, 217 skipped;
`npm run typecheck` exit 0; acceptance harness `acceptance_pass` on a freshly
created disposable cluster, 47 migrations applied, every suite passing; the
real-PostgreSQL dispatch-identity regression written RED first, failing with a
null execution before the join existed, and covering fourteen identity
mismatches plus a cross-project collision and a superseded submission; the
packaged probe reporting `registered`, `intentVersion 2`, `selectedRecords 4`,
`admitted true`, `startEnabled true`, and finally `clickedStart true`,
`refusedVisible true`, `refusal context_incomplete`, `launched false`.

Ceilings: this proves the control path end to end, NOT a launch. The native
route still refuses schemaVersion 2 with `context_incomplete` because no
bounded transport delivers that context — that refusal is the next
implementation boundary and must not be disabled to manufacture a launch.
`startup_ready` still has no producer; `input` has no text affordance; resume
remains refused. The probe's browser session was a fixture: `initWorkspaceSession`
issues a prefixed token the browser contract rejects, so the probe adapted it to
hex in the database. Fresh desktop session binding is therefore unproven and
still owed. The disposable cluster and probe scratch were removed after the run.

reuseDecision: reuse the existing registration, admission read, bridge exchange,
acceptance harness and packaged probe; no new event, no widened payload, no new
refusal token. assetLifecycle: the dispatch join belongs to recent work and
retires with the task-started event shape; the retained refusal belongs to the
session reducer. closure: source, tests and bounded receipt only; probe script,
screenshot and cluster disposed. invalidatedBy: the task-started payload or the
execution identity changing, or V2 delivery making the refusal unreachable.

### V2 startup delivery — working slice, not packaged acceptance

Based on `99ed9b41b9de7e176029516cbed6b3506b0a5145`; these changes are not yet
published. The native V2 admission refusal remains in place.

- The exact GET `start-context` route resolves current admitted scope and returns
  the existing production-built V2 intent. It does not mark a launch or delivery.
- The real orientation CLI now calls `session-start-task-context.ts`. Correlated
  fresh SessionStart reads the existing user-directory handoff, requests context
  with the Nous session header, validates exact project/session/execution and the
  whole V2 body using the existing builder, then emits `additionalContext`.
  Missing/corrupt/wrong-source correlated starts emit the existing safe fallback;
  uncorrelated sessions keep the ordinary orientation path. Responses are capped
  at 512 KiB and two seconds total; redirects are not followed.
- A real PTY child initially received only the execution id: its project/session
  variables were absent. The host now passes all three admitted identifiers.
  No endpoint credential or context body travels in the environment.
- Dependency inspection found two paths pulling PostgreSQL into the hook merely
  to import a constant or slug validator. Both pure values now have driver-free
  owners with backward-compatible re-exports; validation law is unchanged. A
  fresh-process module-cache guard detects PostgreSQL transitively and has a
  positive control against the former database-bearing import target.
- Review also corrected transient control feedback: validated `already_active`
  and `already_closed` replace stale refusal text without changing phase, exit,
  or readiness. An identical rebind remains a no-op, not an invented host event.

Checks so far: 94 focused renderer/bridge tests; 73 focused task-hook, existing
orientation, real Node CLI entrypoint and intent-adapter tests; typecheck passes.
The native scope regression failed before the fix and passed afterward on the
installed gnullvm toolchain. Initial MSVC invocation failed at the linker; that
is not counted as a product test result. Independent review of the hook corrections
found no blocking defect. Its undeclared-esbuild concern was removed by using
Node's actual module cache instead (no package/lock change).

Still to execute: trusted project-root selection (the native child was observed
at the user home, not the repository), a per-launch delivery acknowledgment that
cannot replay across ownership/incarnations, the `startup_ready` producer,
fresh durable desktop session bootstrap, then a real packaged-window/CLI and
isolated-PostgreSQL proof. Neither successful hook stdout nor a process spawn is
that proof. The previous probe's SQL token adaptation remains fixture-only;
changing token grammar alone cannot create the missing durable session binding.

reuseDecision: reuse handoff, compiler validation, hook envelope and reducers;
assetLifecycle: ephemeral per-start delivery, no new durable state; closure:
source/tests and bounded check counts only. No parent H0/K5 criterion closes.

### Desktop usability follow-through — PM-approved 2026-09-11

The PM explicitly requested items 2–5 of the observed usability gaps: launch
local dependencies from the app, start a new CLI session through the UI, send
operator input and see replies, and select/resume previous sessions. This is
minimal integration of the existing UI, not a redesign or permission bypass.

Execution order: finish native session binding (#591), correlated readiness and
K5 delivery (#590), new-session admission from the UI (#600), operator input
(#598), exited-session recovery (#593) and verified native resume (#599), then
cold/warm dependency startup (#597). Dependencies must be reused when already
running; no preserved database may be overwritten or silently migrated by a
probe. No model/tool loop is moved into Nous.

Current uncommitted slice after `566f934616cc69b8c32b4be08a7b0d4a4094d20e`:
- An exact native-only POST bootstraps a server-issued durable workspace session.
  Empty body only; the server selects the registered project. GET stays read-only,
  stale supplied sessions refuse, and both minted and reused sessions are checked
  against registration and a subsequent durable lookup.
- Rust exposes only that fixed POST to the local operator window. The handoff
  credential stays native. Renderer scope is held in module memory; browser hex
  session storage and auth state remain unchanged.
- Local-use measurement against the separately initialized `nous_live` database:
  fresh packaged UI, no browser token injection or SQL session adaptation, a
  newly dispatched task selected, Start enabled and clicked, terminal output
  received, no control refusal, then `startup_timeout`. Readiness is NOT proved.
  The submission still came from the host CLI, not a New Session UI action.
- Focused checks: route/auth 10 passing, renderer bootstrap 8 passing, Rust lib
  161 passing; typecheck, Vite and packaged host build pass. Vite retains the
  large-chunk warning. Independent review and guarded PostgreSQL acceptance are
  still pending; the live-use measurement is not formal acceptance.

reuseDecision: reuse existing workspace session persistence, bounded HTTP bridge,
registration owner and React bootstrap. assetLifecycle: H0 owns the native-only
bootstrap; its consumer is packaged startup, and it retires with that bridge.
closure: retain source/tests and bounded results only; local probes, screenshots
and WebView profiles are disposable. No H0/K5 parent closes from this slice.

### PM follow-up backlog — 2026-09-11

These are pending follow-ups recorded at the PM's request, not implementation
or acceptance receipts. Static source inspection only; no tests or rendered
UI verification were run for these notes. Revalidate source before execution.

- [ ] **Server reuse cleanup:** `architecture/src/server.ts` duplicates
  `resolveOrigin`, `corsHeaders`, and the allowed request-header list already
  owned by `architecture/src/lib/http/cors.ts`. Reuse that helper instead of
  maintaining two CORS policies. Its general and mutation rate limiters also
  repeat the same fixed-window algorithm: use the smallest local helper if
  parity is proven, retaining separate buckets and limits. `reuseDecision`:
  reuse the existing HTTP owner; only extract the duplicated local algorithm,
  with no speculative cross-project/global asset. `assetLifecycle`: HTTP owns
  the helpers, existing HTTP consumers use them, CORS parity and independent
  quota/reset tests validate them, and they retire with those consumers.
  `closure`: retain source/tests and bounded results; no raw probes or new
  skill/convention. This note does not authorize implementation or publication.
- [ ] **D0 mockup-to-UI reconciliation:** continue the existing D0 handoff,
  not a second implementation plan. Inventory the approved
  `docs/design/mockups/nous-product-workspace.html` against shipped components,
  separating visual parity, local interaction wiring, live API/IPC wiring, and
  missing contracts. Initial source observation: `WorkPage.tsx` renders Details
  and Focus disabled; `Layout.tsx` owns an inspector and focus state but does not
  expose those actions through its outlet context, while `layoutStore.ts` already
  provides `toggleFocus`. This is a local wiring candidate, not evidence that a
  backend is missing. Existing theme-parity tests cover palette, not full rendered
  or interaction parity. Enumerate remaining gaps and reuse current shell/store
  owners before proposing changes; preserve the collaborator's approved design.
  Do not copy mockup fixture data or simulated success into production, and do
  not mark a required control complete merely because it refuses honestly.

### D0 gap inventory — source audit 2026-09-11

Audit baseline: `edd582c0b065290708fbc419e03d60a2652f60b5`, branch
`docs/tauri-host-direction`, with the preceding PM backlog edit present. This
inventory covers all six mockup sections, Browser, shared shell and native host
connections. It is source inspection, not rendered parity or runtime acceptance:
no application, CLI, database or test suite was launched for this audit. Each
implementation row remains open. Existing dated receipts retain their own scope.

| Area | Existing connection / owner | Measured gap and next bounded action |
| --- | --- | --- |
| Desktop read transport | `src/lib/api.ts` → `desktop-api-transport.ts` → `host_api_read` → native handoff/service. Rust `src-tauri/src/api_read.rs:27` permits only project, session, recent-work and admission-status reads. | **Cross-page blocker, and the Rust half is now BLOCKED on tooling** — `api_read.rs` is edited at `c098450` but no Rust toolchain or C++ linker exists on this machine, so it has never been compiled. See the resume board for the exact install needed. Evidence list/detail, Graphify projects/status/view, Health/gates, Alerts, Checks and Browser status are outside the renderer allow-list. A refused native GET throws; it does not fall back to fetch. The service also restricts its native credential (`host-endpoint-startup.ts`; its additional start-context path serves the CLI hook, not the renderer). Extend only audited, project-bound, bounded read contracts on both sides; preserve method/window/scope guards, never add a general proxy. |
| Shared shell and navigation | All six routes are mounted in `src/App.tsx:67`; the rail uses `RAIL_SECTIONS`; theme has a persisted store and CSS tokens. Work collapse reaches `layoutStore`. | **CLOSED by D0 slices 7 and 8.** The column is shell chrome (`ShellWorkColumn`, fed by the shared `useLifecycleWork` read): it survives leaving Work on all five other routes, at the same width, showing the same work, and focus still removes it — on Work and away from it. The stage header is shell chrome too (`ShellStageHeader` + `describeStageIdentity`), naming each section in the mockup's own words and giving the Details overlay the 44px band it anchors to; Work keeps its own header because only that canvas knows which work is open. Historical statement of the gap: **Partial slicing.** Mockup work/project column and stage header persist across sections; shipped `SessionPanel` and stage header live only in `WorkPage`. Mockup details overlay is 320px; shell inspector docks at 312px. Mockup compact breakpoint is 900px, current shell is 1024px with a top strip. Surface inset, request row and composer sizing also differ. Reconcile shared composition with the approved mockup using existing owners, not a new shell/store. |
| Details / Focus | `Layout.tsx:40` owns selection, inspector and focus; Graphify already calls `toggleFocus`. Work row selection already opens the inspector at wide widths. | **CLOSED by D0 slices 3, 13, 14 and 15.** Proven through the real controls in Chromium against a built bundle: Details opens and closes; it is offered only where a panel can actually dock (`canOpenDetails`, so no clickable control opens nothing at compact widths); focus hides the work column and exiting returns the operator's OWN width rather than re-expanding to a default; and focus closes Details without reopening it unasked. Historical statement of the gap: **Local wiring plus layout semantics.** Work's stage buttons are disabled (`WorkPage.tsx:381`); outlet context exposes only work collapse. Merely attaching callbacks is insufficient: current focus leaves collapsed 44px rails, while the mockup hides the work column/closes details; compact mode omits the inspector. Prove open/close/focus/restore through the controls at supported widths. |
| Work identity and timeline | `recent-work.ts:297` reads bounded project-wide events carrying event id plus optional task/run/session/execution ids; Work renders those rows and polls every 15s. | **CLOSED by D0 slice 4** — `selectWorkActivity` groups on explicit identity only. Historical statement of the gap: `WorkPage.tsx:430` passed all entries to Timeline for every selection; changing its key only remounted the same project log. The list is events, not grouped work/executions. Group/filter using explicit identities; keep uncorrelated events separate, preserve truncation, and do not infer missing execution membership. Agent instructions/tool durations in the mockup have no equivalent bounded detail feed here. |
| Work evidence detail | Recent-work already carries bounded evidence pointers; Work's `Evidence` renders them. | **CLOSED by D0 slice 5** — the selection carries its own pointers and the panel renders those; no browser-task request is made. Historical statement of the gap: **Wrong endpoint/identity.** `lifecycleWorkSelection` uses the event id (`inspector-selection.ts:249`); `InspectorPanel.tsx:130` passes it as taskId to `TaskEvidence`, which calls `/api/browser-tasks/:id/evidence`. That route checks a browser-task identity, not lifecycle work. Reuse the selected lifecycle pointers/canonical evidence owner instead of treating a lifecycle event as a browser task. Work's inline pointers also lack the mockup's open-detail action. |
| Start / readiness / output | Admitted selection → pane → hook → `host_control` → Rust dispatch/admission → PTY is connected in source. Registered project cwd, start-context pickup and supervisor readiness polling now exist. Output/events return to the pane. | **Real-path acceptance open, not an absent host.** Older comments claiming no pane binding or V2 transport are stale. `DesktopHostStatus.tsx:22` always says launch unavailable even when admission enables Start. Derive current copy from actual state; test the shipped cold/warm start and correlated context/readiness before claiming success. |
| Composer and host controls | `host-bridge.ts:17` can send an input body; Rust handles bounded input and interrupt/close. | **UI connection missing.** Work input is disabled and submit only prevents default. `useHostSession.send` accepts no body and `HostSessionPane.tsx:241` gives Input no handler even when enabled. The pane renders four controls and multiple reasons instead of the PM-requested single stateful action and Enter submission. Reuse the existing bridge, preserve interrupt-versus-observed-stop semantics, and never equate interrupt with native session resume. |
| Session creation, recovery and resume | Native workspace-session bootstrap exists; the pane can select an already dispatched execution. Host bridge names resume and PTY has `LaunchPlan::resume`. | **Not just buttons.** No New Session UI/admission producer is connected. Native admission explicitly returns `resume_unavailable` (`native-admission-routes.ts:154`). Behind that refusal, `host.rs:215` discards the resolved resume reference and `PtyTransport::stage_resume` has no caller, so it must be wired before enabling resume. Renderer host state belongs to a mounted hook and is lost on pane unmount; no snapshot/rebind command exists among registered IPC commands. Complete exact native history/identity recovery, not a guessed start under an old label. |
| Dependency startup | The packaged binary discovers a CLI, creates PTY state/window and starts its observation thread (`bin/nous-host.rs:225`). React can retry bootstrap. | **Implementation missing.** It does not start/reuse the lifecycle service or PostgreSQL. `beforeDevCommand` is development tooling, not packaged startup. Existing #597 covers cold/warm startup; preserved DBs must never be recreated or silently migrated. |
| Evidence | List/detail routes reach artifact persistence; ledger filters, reload, detail, Map and Checklist toggles exist (`pages/artifacts/index.tsx`). | **Visual and data gaps differ.** Current details expand inline and also select the shell inspector, rather than the mockup's one detail surface. Map groups by artifact state; Checklist reports field presence, not lifecycle relationships/acceptance. Artifact detail SQL exposes content identity/history but no version-lineage edge (`artifact-query.ts:40`). Reuse canonical workspace relationships where identities match; remaining lineage/association fields need a bounded read projection, not invented edges or integrity PASS from a stored digest. |
| Structure | Real Cytoscape component, node selection, adjacency, breadcrumb/reset, verified contents/community navigation and Graphify status/view routes exist. | **Mostly composition/presentation after desktop reads.** The graph is a 320px card with details below plus the shell inspector; mockup is a canvas with connected-node sidebar. Selection adds a border/dimming, not mockup recenter/enlarge. Explicit zoom/fit controls are absent although Cytoscape supports them. Hardcoded canvas colors bypass theme tokens — premise re-verified against live source 2026-09-12: `GraphView.tsx:144,146,155,168,169` plus `graphify-model.ts:382-388`, ten literal hex values. **First obstacle is harness reach, not the fix:** the parity harness leaves `/api/graphify/view` unstubbed, so this canvas has never been drawn in any test. See the resume board. Keep real DTO capabilities, including verified contents; the mockup's empty deeper-structure fixture is not authority to remove newer data. |
| Health | Page reads health and governance gates; service/runtime, policy posture and project binding are mapped with a local detail dialog. | **Incomplete aggregation, not wholly missing data.** Browser status, Graphify status and native IPC presence already have separate owners but Health does not consume them. DB latency, evidence watermark and worker last-observation facts shown by mockup lack a matching health field. Integrate existing bounded facts first; report genuinely absent measurements as unknown, never derive process health from a policy flag. |
| Alerts / Attention | Scoped alerts route/persistence, severity/status filters, local search, queue ranking, source-group Map and selected detail exist. | **UI and typed-relation gap.** Detail is a permanent side column, not the mockup's dismissible overlay. Frontend DTO does not carry typed task/run, blocker, expected-evidence or next-action relationships. Backend additionally returns generic payload/correlation metadata; those are not proof of those semantics. Reuse exact canonical relationships only through a reviewed mapping; do not label generic detail text a blocker or draw causal edges from source counts. |
| Checks / Acceptance | UI reads smoke files through summary/checklist routes, renders grouped gates and dialog, and separately exposes manual checklist edits. | **An existing better source is unwired.** `/api/lifecycle/workspace-projection` is mounted (`lifecycle-routes.ts:60`) and its PostgreSQL reader returns tasks, dependsOn, required criteria, verificationOwner, closureReason and candidateEvidenceRefs (`workspace-projection.ts:85`); no frontend caller exists. Use it for canonical checklist/map and preserve its open/candidate ceiling. Smoke files remain diagnostics/manual claims, not canonical acceptance. Full task→criterion→artifact edges still require explicit associations; do not invent joins. |
| Projects, Browser and live refresh | Graphify has project activation through `switchProjectWithConfirm` → POST `/api/project`; Work has Browser toggle/status and POST `/api/browser/read`; service has connect/disconnect and selection reads. | **Partial transport/placement.** No mockup project switcher in the work column, and no Browser connect/disconnect or selection-read UI caller. Current capture reads a page-body text digest, not selected-element text/bounds/DOM digest. Desktop POSTs use ordinary fetch rather than the native credential/session bridge; packaged CSP is not a permission to widen it. Exact mutations require their own trusted scope. SSE also uses ordinary EventSource, not native transport; Work polling does not make every other feed live. |
| Deliberate boundaries | Browser navigation/selection-mode mutation routes refuse without server-owned approval; screenshot route is removed (410); manual release approval remains human-owned. | Keep these boundaries. Do not enable screenshot, fabricate approval, publish raw content, or count an honest refusal as feature completion. Browser is optional and must not block finishing the primary Work loop. |

**Bounded execution order (same D0/H0 work, not another plan):**
1. Re-slice the shared shell and Work surface from the approved mockup, including
   icons, spacing, compact behavior and Details/Focus. Preserve working logic;
   replace conflicting presentation rather than patching its palette. Verify
   rendered parity first; missing API data does not block this visual work.
2. Repair the audited desktop reads and selected-work identity, timeline and
   evidence joins; wire them into those same mockup controls. Then connect the
   real composer and one stateful action. Scope-gate each newly exposed read;
   no general native proxy or second host-control panel.
3. Complete the existing new-session, recovery/resume and dependency-startup
   tasks. Integrate the already available canonical workspace read into Checks
   and compatible evidence views. Re-slice the remaining pages against their
   mockup surfaces, retaining useful existing logic and newer proven DTO data.
4. Keep Browser transport/approval, absent telemetry and unresolved relationship
   projections explicit. They do not justify blocking local UI fixes or adding
   a second task/evidence store. Visual parity is not permission to invent data.

**Acceptance scenarios for those implementations:** launch the packaged app
against authorized isolated dependencies; navigate each rail page and observe
its own real data; select work A then B and prove no cross-work timeline/evidence;
click Details/Focus/restore in light/dark and supported viewport widths; start
an admitted CLI, observe correlated readiness/context, submit a bounded safe
input with Enter and observe that CLI's reply; leave/reopen the pane, interrupt,
observe exit and resume the verified native session without spawning a disguised
fresh one. Repeat empty, stale, unavailable and wrong-project cases without
injecting success at the tested connection. Layout-only browser checks may use
controlled data but cannot certify the desktop/API/PTY chain.

**Verification debt:** existing theme parity tests compare tokens, not layout;
`shell-runtime.browser.test.ts` serves the bundle with stubbed API reads, not
native IPC or PostgreSQL; `host-session-pane.test.ts:83` explicitly expects four
buttons and repeated refusal hints. Those assertions preserve the current
implementation, not the PM's single-control acceptance. Replace obsolete
expectations as part of the behavior change using the real scenario; do not
manufacture RED or loosen expectations to keep historical counts green.

reuseDecision: reuse the approved mockup, canonical master plan, React/store,
scoped routes, workspace projection and native bridge; no new skill or runtime
framework. assetLifecycle: D0/H0 own the inventory for their existing consumers;
validate through the scenarios above and retire each gap when its exact behavior
is proven or explicitly deferred. closure: retain this bounded source inventory
only; no raw output, screenshots, credentials or source dumps were produced or
persisted. This audit does not close D0, H0 or K5 acceptance.

### D0 presentation correction — PM direction 2026-09-11

The PM reports that visual parity is essentially token-only: icon shapes,
placement, interaction, density and compact behavior have not followed the
approved mockup. The source audit above supports structural divergence; a
rendered comparison has not yet been performed in this session. Recommended
approach: re-slice the presentation from the existing approved mockup and revise
that design incrementally where each module's real workflow requires it. The
PM explicitly clarifies that design revision is welcome: the mockup is a
baseline, not an immutable restriction. Desktop density must preserve primary
features and discoverability. This is not a backend rewrite. A palette patch
preserves the wrong structure; a full application rewrite discards working
owners. Neither is the requested outcome. This records direction/proposed
implementation boundaries, not implemented UI or a new lifecycle execution grant.

- **Visual owner:** port the mockup's layout, icons, proportions, spacing, type,
  panel overlays, scroll ownership, focus and compact states to React. Preserve
  existing query/store/native implementations that are correct. Revise the same
  mockup when a module needs a design adjustment; do not fork a competing design
  or task store. TailAdmin or any component kit is not design authority. Existing
  local Apache-2.0 Material Symbols (`MaterialSymbol.tsx`) and installed Lucide
  are available; extend the existing local icon owner with required official
  assets and keep a coherent weight/size/style, rather than inventing glyphs or
  pulling a whole new UI framework. New host states extend the approved slots,
  not a competing control panel.
- **Module-specific density:** Work prioritizes conversation/control; Evidence
  prioritizes the ledger and selected proof; Structure prioritizes graph and node
  navigation; Browser prioritizes the actual page; Health/Alerts/Checks prioritize
  their statuses and next actions. Share visual primitives, not one dashboard
  template forced onto every module. Compact layouts reclaim auxiliary chrome
  first, preserve primary actions and reachable panel exits, and retain usable
  pointer/keyboard targets rather than merely shrinking everything.
- **Needs-first information hierarchy:** surface what the module's current work
  actually needs, compactly; place secondary detail behind a clear disclosure.
  Do not hide a useful feature merely to force one focus, and do not stack every
  available feature on the main canvas. Icons provide recognisable visual cues
  and actions; short text provides specific meaning, identity or values. Choose
  icon, text or both by that purpose, not an icon-only/text-only rule. Keep
  accessible names, tooltips, necessary evidence state, actionable errors and
  consequential-action confirmation. Routine explanatory prose, repeated
  descriptions and usage instructions do not belong on the main canvas; place
  them in detail/help on demand. Use one brief relevant status/refusal rather
  than duplicated reasons. Examples such as Add or Print describe copy style,
  not new features.
- **One composer/action:** draft text uses a send icon or Enter; a multiline
  field uses Shift+Enter for a newline and IME composition must not submit.
  Sending/loading, working, stop-requested, waiting and exited are distinct
  observed states. The primary icon follows the next legal action; no separate
  Input button. Use the existing mockup loading treatment without inventing
  progress percentages or marking a stop complete on click.
- **Control semantics:** stop-turn/interrupt is not process close. Continuing a
  still-owned CLI is not native resume of an exited session. Show pause/resume
  only when the adapter can actually supply the represented behavior; no frozen
  operation/refusal vocabulary changes are implied by the visual request.
  Existing input, native resume, history/rebind and new-session gaps remain work
  to implement, not features made real by drawing icons.
- **Directional toggles:** icons, accessible names and expanded/pressed state
  describe the action that will happen, derived from the same panel state. A
  left panel collapses left and reopens right; a right panel is the reverse.
  Focus has a reachable exit and restores the prior arrangement. Do not flip
  every icon indiscriminately: switch-mode and close/dismiss have their own
  semantics. The PM's unchanged-chevron example is an acceptance requirement,
  not a runtime defect reproduced by this audit.
- **Browser shared/split intent:** compact the Nous chrome, not the inspected
  website's layout viewport. A shared view must identify one actual owned target
  and generation for both human and agent; a split view must preserve that same
  page state rather than independently navigating a second copy. Fitting the
  presentation may scale the viewport representation, but must not resize the
  target into a different responsive layout; any pointer mapping must account
  for scale, offsets and scroll and reject stale-frame interaction. Actual
  viewport/zoom and connection freshness remain inspectable. The current CDP
  surface exposes digest reads, not a shared interactive page stream; neither
  the mockup nor the installed CDP library proves that transport exists. A
  bounded transient same-target viewer/input contract needs separate review
  before implementation. No removal of the existing screenshot-durability,
  raw-data or server-owned approval boundaries is authorized here.

Acceptance must exercise the actual controls: compare mockup and rendered React
at equivalent supported viewport/theme/state, verify toggles and focus restore,
submit via icon and Enter, observe real CLI reply/stop and the correct continue
or native resume path. For Browser, compare actual target viewport dimensions,
page state and target identity before/after shared/split changes, not merely the
outer panel width. Visual-only controlled data is labelled as such; it cannot
close native/API/CLI/CDP acceptance. Verify one assembled Shell/Work slice before
replicating it across pages. No application code has changed for this direction.

### D0 slice 1 result — Shell + Work presentation, 2026-09-11

Base `edd582c`, primary checkout, `docs/tauri-host-direction`. Working-tree
changes only; nothing staged, committed or pushed.

**Verified at the rendered boundary.** New `src/lib/shell-mockup-parity.browser.test.ts`
loads the approved mockup AND the built `dist/` bundle in the same Chromium at
the same viewport and compares measured geometry and real interaction. It reads
the mockup's own tokens rather than restating them, so the design stays the
authority. RED was observed first against the shipped bundle (Details disabled,
composer disabled, standing reason paragraph present), then GREEN after the fix:

- Details is a control, and its rendered width equals the mockup's `--details`
  (320; the shell shipped 312).
- Focus hides the work column and its exit restores it, matching
  `.app[data-focus=on] .work-list{display:none}`.
- The collapse control's icon changes with the panel state.
- The composer accepts a draft; Enter sends, Shift+Enter does not, IME
  composition does not. A refused send states exactly one reason and KEEPS the
  draft — clearing it would assert delivery at the seam that is not connected.
- Compact engages at the mockup's inclusive `max-width:900px` edge, not 1024.
- The standing `#stage-action-reason` paragraph is removed, not relocated.

Suite: 4894 tests, 0 failures, both browser matrices against a fresh build.
Obsolete expectations that encoded the rejected design (1024/312, composer
`enabled:false` with no send affordance, the required reason paragraph) were
replaced as part of the behaviour change, with their coverage retained. Focus
ownership moved to the shell so Graphify and Work read one resolved state.

**Explicitly NOT closed by this slice — still open work, not findings:**

- **Compact form.** The breakpoint matches; the shape does not. The mockup keeps
  a 44px column, the shell moves the list above the canvas as a full-width
  strip. A deliberate design decision, deliberately not settled here.
- **Native input, readiness, resume.** Untouched. `isTauri()` is false in this
  harness, so the host pane never mounts and nothing here reaches them.
- **Icon density pass** across Evidence/Structure/Health/Alerts/Checks, and the
  **Browser shared/split viewport** work, are untouched.

### D0 slice 2 result — one stateful host control, 2026-09-11

The packaged desktop rendered Start / Input / Interrupt / Close side by side,
each disabled with its own visible reason, so the pane read as five stacked
sentences. The PM rejected that on design grounds.

`describePrimaryControl` in `src/lib/host-session.ts` now projects
`describeControls` into the single next legal action, and the pane renders it as
one button whose icon and accessible name change with the state:

- nothing owned → **Start**; running → **Stop**; close requested → a waiting
  state that claims neither.
- **Input is gone.** Input is the composer field and the Enter key, which the
  Work composer owns after slice 1.
- **Exactly one refusal** renders, in one `data-host-refusal` slot, and only
  when the primary control is actually refused. Close keeps its own tooltip;
  an action description is never promoted into the refusal slot.
- **Close survives as a second control** because ending a process is genuinely
  not the same act as stopping a turn.
- **Pause/Resume is deliberately not drawn.** Native admission still answers
  `resume_unavailable`; an icon does not make a capability exist.

The refusal and event vocabularies are unchanged — this was a rendering
decision, as the PM framed it.

RED was observed first (4 buttons, no single-refusal slot, no Start/Stop
naming), then GREEN. Suite: 4897 tests, 0 failures, against a fresh build.
Obsolete expectations that pinned the four-button shape were replaced with
their intent preserved.

**Verification boundary, stated exactly.** This slice is proven at the
COMPONENT render boundary — `renderToStaticMarkup(HostSessionPaneView)` — which
is a real render of real markup, not a source-text check. It is NOT the
packaged desktop: the pane mounts only under `isTauri()`, so the browser matrix
never reaches it. Native start, input, readiness and resume acceptance remain
exactly as open as before this slice; nothing here closes them.

### D0 slice 3 result — Details is an overlay, 2026-09-11

The mockup declares `.details{position:absolute;top:44px;right:0;bottom:0}` with
`translateX(100%)` when closed: it slides OVER the canvas. The shell docked it
as a flex column, so asking for details silently took 320px away from the work
being read.

Width parity could not catch this — a 320px column and a 320px overlay measure
identically. What separates them is what happens to the canvas, so the new test
measures exactly that, in the mockup and in the app:

- RED, measured: opening Details took **320px** from the shipped canvas; the
  mockup's canvas changed by **0**.
- GREEN: the canvas width is unchanged on open, the panel computes to
  `position:absolute`, and it sits flush to the right edge.

`SHELL_STAGE_HEADER_HEIGHT = 44` now owns both the stage header's height and the
overlay's top edge, so the two cannot drift into a visible seam. The stage
header previously sized itself from padding and did not match the mockup's 44px.

Suite: 4898 tests, 0 failures, against a fresh build. One unrelated flake was
observed on the first full run (`cancelSession removes session and locks
synchronously` — a real-browser launch under contention with the parity matrix);
it passed in isolation and on a clean re-run of the full suite. Recorded rather
than hidden: it is a suite-contention flake, not a regression from this slice.

### D0 slice 4 result — one work log shows one work, 2026-09-11

`WorkPage` handed the timeline EVERY entry the project read returned, for every
selection, so opening other work re-rendered the same project-wide log under a
new title. Remounting on `key={selected.id}` never helped: it replaced the same
list with itself.

The audit row is confirmed against live code, not assumed. Entries already carry
explicit `taskId` / `runId` / `executionId` / `sessionId`; none of them was used
to decide what the log showed.

`selectWorkActivity` in `work-canvas.ts` now decides membership from EXPLICIT
shared identity only, with three refusals to infer:

- **A null identity is not an identity.** Two entries that both lack a task do
  not thereby belong together, so an uncorrelated event is never adopted by
  whatever happens to be selected.
- **Membership is not transitive.** A shares a run with B, B shares a task with
  C — C still does not join A's log, because nothing stated that relationship.
- **The selection is always its own first member.**

RED, at the rendered boundary through the real `/api/lifecycle/recent-work`
contract: selecting ALPHA rendered BETA's activity and an unbound ORPHAN event
alongside it. GREEN: each selection shows only its own activity, and ORPHAN
appears under neither. Controlled DATA through the production parse/render path
— not a mocked component.

Five unit tests cover the inference refusals the rendered boundary cannot reach
(transitivity, null-identity grouping, empty selection).

Suite: 4904 tests, 0 failures, against a fresh build.

### D0 slice 5 result — Details asks the right owner, 2026-09-11

`lifecycleWorkSelection` carries the lifecycle EVENT id, and `InspectorPanel`
handed that id to `TaskEvidence`, which calls `/api/browser-tasks/:id/evidence`.
That route resolves a browser-task identity. A lifecycle event is not a browser
task, so the request asked the wrong owner about the wrong identity — and the
Evidence tab was offered on the Work ROUTE regardless, so it could open empty.

The canonical pointers were already in hand: the same recent-work read carries
them and the Work canvas renders them inline. They now travel with the
selection, and the panel renders those. `TaskEvidence` has no caller.

The tab is now earned by DATA, not by route: offered exactly when the selection
carries pointers. The existing test asserting a route-based tab contradicted its
own title — "tabs appear only where real data sits behind them" — and was
replaced with both cases.

**RED was proven, not assumed.** The first fix attempt still failed, and the
cause was the FIXTURE, not the app: the contract's `POINTER_URI_SHAPE` requires
`scheme://…`, and `artifact:review:v3` is correctly rejected as malformed. The
fixture was corrected to follow the contract — the contract was not widened to
accept the fixture. Then the old call was temporarily restored and rebuilt to
confirm the test genuinely fails against it: it did, on
"lifecycle work must never be resolved through the browser-task route".

GREEN: the work's own pointer renders, and no `/api/browser-tasks` request is
made at all — asserted by watching the network, not by reading source.

Suite: 4905 tests, 0 failures, against a fresh build.

### D0 slice 6 result — Checks reads the canonical projection, 2026-09-11

`/api/lifecycle/workspace-projection` reads the lifecycle model from PostgreSQL
and was mounted with **zero** frontend callers, while the Checks page projected
smoke files — probe diagnostics and a hand-edited operator checklist.

`src/lib/workspace-projection.ts` is the new read, and everything about it is
shaped by one rule: **this read never claims acceptance.** Its ceiling is
`closure: 'candidate'` — evidence recorded, not verified — because the
projection itself reports `evidenceExistence: unavailable`. So:

- `candidate` renders as "Evidence recorded · not verified", never passed,
  accepted, achieved or done. A unit test asserts the copy against that list.
- The summary counts candidates as candidates and models no passed tally.
- Evidence pointers are COUNTED, never turned into a tick.
- `verificationOwner` is spoken, never inferred: a `completed` status does not
  promote an operator-required criterion to agent-satisfiable.
- Parsing fails CLOSED. One malformed row invalidates the snapshot rather than
  being dropped, and an unrecognised `closure` or `verificationOwner` is
  unreadable rather than coerced — the plausible default here is the dangerous
  one. An unavailable read says so instead of falling back to smoke files.

The Checks page renders this section first, above the smoke sections, which keep
their existing framing as diagnostics and manual claims.

**Desktop allow-list, extended on both sides for this one read.** It earns its
place by carrying the same guards as `recent-work`, not by being useful: GET
only, validated slug, known-project check, and a 403 unless the slug matches the
active project. Exact path — tests assert the sibling, trailing-slash and
`/api/lifecycle` prefix forms are all still refused, on both sides.

RED then GREEN at the rendered boundary (the canonical criteria were absent;
now both appear and the candidate one does not read as a pass), plus 14 unit
tests on the read contract. Suite: 4920 tests, 0 failures, fresh build.

**UNVERIFIED, with the exact blocker: the Rust half of the allow-list.**
`src-tauri/src/api_read.rs` was edited (array widened to 5, plus tests for the
admitted path and its refused look-alikes). It is **not compiled and not
tested**, so the packaged desktop path is NOT proven. The service half IS
verified. Treat desktop-side canonical Checks as open until `cargo test` runs.

**The exact blocker: no native linker for either installed toolchain.** This
was diagnosed in three wrong steps before the right one, so the findings are
recorded in order to stop the next attempt repeating them:

1. "No Rust toolchain is installed" — **wrong**. That checked only PATH and
   `~/.cargo/bin`. Two toolchains exist under `~/.rustup/toolchains/`
   (`stable-x86_64-pc-windows-msvc` and `…-gnullvm`), neither on PATH.
2. "The msvc failure is PATH ordering" — **wrong, though the symptom is real**.
   The `link` it invokes is GNU coreutils' `link` from Git Bash, which errors
   `extra operand …rcgu.o`. But reordering PATH cannot fix it: there is no
   MSVC linker to find. `C:\Program Files\Microsoft Visual Studio`,
   `C:\Program Files (x86)\Microsoft Visual Studio` and
   `C:\Program Files (x86)\Windows Kits` do not exist.
3. gnullvm gets further — its build scripts link — but the crate itself needs
   `x86_64-w64-mingw32-clang`, which is not installed.
4. `cargo check --lib --tests` does not avoid this: this crate's own
   `tauri-build` build script must still be linked, so type-checking fails too.

So the Rust half cannot be compiled, type-checked or tested here at all —
**not even partially**. Unblocking needs one of: the VS Build Tools C++
workload (for the msvc toolchain), or an LLVM/mingw-w64 clang providing
`x86_64-w64-mingw32-clang` (for gnullvm). This is an environment install, which
is the PM's call, not something to work around.

### D0 slice 7 result — the work column is shell chrome, 2026-09-12

The mockup keeps the work column beside every section
(`.app[data-section]:not([data-section=work]) .work-list{display:flex}`) and
removes it in exactly one case, focus.

**Read that rule to the end of the file.** The identical selector appears
TWICE, and the first occurrence says the opposite:

```
offset 13525:  .app[data-section]:not([data-section=work]) .work-list{display:none}
offset 21666:  .app[data-section]:not([data-section=work]) .work-list{display:flex}
               .app[data-section]:not([data-section=work])[data-focus=on] .work-list{display:none}
```

Later wins, so the column is SHOWN and focus is what removes it. Grepping the
first hit alone gives the exact opposite of the approved design — this was
re-verified against the file after the slice landed, and the implementation
matches the winning rule.

The shipped app rendered it **only**
inside `WorkPage`, so leaving Work took the operator's work list with it and
`/evidence`, `/structure`, `/health`, `/alerts` and `/checks` showed no column
at all. This is the D0 inventory's "partial slicing" row.

The premise was measured before it was fixed: `data-shell-work` and
`SessionPanel` appeared only in `WorkPage.tsx`, `SessionPanel.tsx` and tests.

**What moved, and why it had to move as one piece.** The column and the Work
canvas show the same work, so two owners would mean two reads, two parse
results, and a column that can disagree with the canvas beside it. So:

- `src/lib/use-lifecycle-work.ts` is the one read. Both callers ask for it and
  React Query's cache key makes that one request, not one per caller.
- `selectedWorkId` moved into the shell store. The column outlives a route
  change, so the operator's open row has to outlive it too. It is deliberately
  NOT cleared with `selection`, which is route-scoped by contract.
- `src/components/layout/ShellWorkColumn.tsx` renders the column from the
  shell, keeping `work.visible === false` under focus so focus still removes
  the marker rather than leaving an empty box of reclaimed width.
- `WorkPage` is the canvas alone. It no longer reads panel geometry.

RED first, and confirmed failing against the existing build — the column was
never visible on `/evidence`. GREEN at the same boundary after: real Chromium,
`dist/` from a fresh build, all five routes walked, same width as on Work and
the same work visible (`ALPHA planned the audit`).

**Seven source-pattern tests were rewritten, none loosened.** Their subject
moved modules; their rules did not. The read rules (project-scoped cache key,
bounded `limit`, session-bound transport, no browser-adapter queue) now assert
against whichever module issues the request, and the composed-surface suites
read canvas + hook + column together — so every `doesNotMatch` in them covers
MORE source than before, not less. Two rules were ADDED from this slice: the
canvas must not issue its own lifecycle read, and must not draw a second work
column.

**Three pre-existing typecheck errors fixed on the way** (PM asked for them):
`PrimaryAction: 'none'` reaching the `SendableControl` send seam — narrowed
before the handler rather than inside it; a `Record<string, unknown>` cast that
did not overlap; and `host-session-pane.test.ts` dispatching `{type:'event',
event:…}` where the reducer reads `payload`, so its ready event never reached
the reducer and the assertion was being met by the pre-ready state.

Typecheck clean. Parity matrix 12/12. Suite: 4921 tests, 4704 passing, 0
failures, 217 skipped, against a fresh build.

Still open, deliberately not folded in: the **stage header** is Work-specific
(identity row plus Browser/Details/Focus) while the mockup shares it across
sections too; giving it per-route identity is its own slice.

### D0 slice 8 result — the stage header is shell chrome, 2026-09-12

The mockup has ONE `.stage-head` inside `.stage`, above every surface, and
anchors the Details overlay to it (`.details{top:44px}`). It also names each
section in that row:

```
{evidence:'Evidence ledger', graphify:'Project structure',
 health:'Runtime health', alerts:'Attention queue', checks:'Acceptance checks'}
```

The shipped header lived only in `WorkPage`, while Details opens on
`/evidence` and `/structure` too — so on those routes the overlay began 44px
below a header that did not exist, and the gap showed the canvas behind it.

RED, confirmed against the existing build: `/evidence must carry the same stage
actions the shell anchors to — 0 !== 1`.

- `describeStageIdentity` projects the row for the sections the mockup names,
  using the design's own words verbatim. It returns **null on Work**: only that
  canvas knows WHICH work is open, and a generic "Work" would overwrite it.
- `ShellStageHeader` renders it above the outlet, inside a new stage column, so
  the overlay's anchor and the header are the same 44px band.
- The parity test reads BOTH numbers out of the mockup and asserts they agree
  there before measuring the app, so header and overlay cannot drift apart
  without the design moving first.

**A second RED found while wiring it, and fixed.** The first implementation
drew Details disabled on `/health`, `/alerts` and `/checks` — where the shell
describes no canvas, so it can never open. That is the dead-control pattern the
stage had removed once already: a button that can never act reads as a promise
the surface does not keep. The control is now absent there, Focus stays and
stays operable. (The first version of that test also matched those pages' own
row-level "details" buttons — 6 !== 0 — so it was scoped to the stage actions;
the rule was narrowed to the right subject, not relaxed.)

Parity matrix 15/15. Suite: 4924 tests, 4707 passing, 0 failures, 217 skipped,
against a fresh build. One unrelated browser-adapter smoke test failed on the
first full run and passed both in isolation and on a clean re-run — recorded as
a flake, not as proof.

**Also verified, not changed: `focus` away from Work.** The mockup carries a
combined rule `[data-section]:not([data-section=work])[data-focus=on]
.work-list{display:none}`. A rendered test on `/structure` shows focus already
clears the shared column and the exit restores it. That passed on the existing
build — it is recorded as a **baseline with new regression coverage**, not as a
fix.

### D0 slice 9 result — compact is the mockup's rail, 2026-09-12

The last recorded-open presentation item. The direction is explicit that the
port covers "focus and compact states", and the mockup's compact state is a
narrower COLUMN, still beside the canvas:

```
@media(max-width:900px){.work-list{width:44px}.work-copy{display:none}}
```

The shell instead restyled it as a full-width strip ABOVE the canvas. That is a
different layout, not a narrower one: it takes height at exactly the width
where height is scarcest, and it moves the only route to other work away from
where it sits at every other width.

RED, measured: `compact must narrow the column to 44px, not restyle it as a
strip — 848 !== 44`.

The fix is in the contract, not the components. `describeShellPanels` folds
compact into the one `workCollapsed` flag, so the compact form IS the rail the
manual collapse already produced. The strip branch in `SessionPanel`, the
`compact` prop threaded to it, and the shell's compact `flex-col` wrapper were
all deleted — they existed only to build the other layout.

**A bug I introduced mid-slice, caught by the suite, not by me.** First I put
compact into `collapsed` and `width` but left `toggleLabel` on the old flag, so
a railed column still offered to "Collapse work list". One flag now feeds all
three.

**That surfaced a real question the mockup answers badly.** It keeps the toggle
visible at compact, but its own media query pins the width regardless — so
pressing it there does nothing. Rather than copy an inert control, the contract
gained `toggleable`: false wherever the width is not the operator's to choose
(compact, focus). The column withholds the handler instead of rendering a
disabled button — the same rule applied to Details in slice 8.

**Four tests encoded the old strip and were rewritten to the mockup's rule**,
with their intent kept: the list must survive compact, must remain the route to
other work, and must not offer a control that cannot act.

**One test was moved rather than rewritten.** "No toggle points aria-controls
at a region its own branch does not render" tried to count branches in source
text and miscounted a nested row's `return (` as a component branch — a false
positive of exactly the kind that assertion exists to prevent. The dangling-
reference invariant now runs in the real DOM at both widths, checking every
`[aria-controls]` resolves; the source test keeps only the part source can
know.

Parity matrix 17/17 (two new). Suite: 4926 tests, 4709 passing, 0 failures, 217
skipped, against a fresh build. The `cancelSession` browser-adapter test failed
once on a full run and passed on the clean re-run — the same flake recorded in
slice 7, not a new one.

**D0 presentation items now all closed or explicitly deferred.** Remaining
open, each for a stated reason: the icon-density/standing-prose editorial pass
across Evidence/Structure/Health/Alerts/Checks (needs per-sentence judgment —
some prose there is a REQUIRED truncation disclosure the plan forbids removing);
Browser shared/split viewport (the plan itself requires separate review of a
bounded same-target viewer/input contract before implementation); and native
input/readiness/resume (blocked on the host adapter).

### D0 slice 10 result — the section is named once, 2026-09-12

Slice 8 gave the shell a header that names each section. The pages kept their
own `<h1>` saying the same thing, so from that moment the identity rendered
TWICE on one screen — the shell's "Evidence ledger" directly above the page's
"Evidence". A regression I introduced, found by looking for the icon-density
pass's first target rather than by assuming the previous slice was clean.

RED, measured: `/evidence repeats the shell's "Evidence ledger" in its own
heading — ['Evidence'] !== []`.

**The removal had a trap, and the suite named it.** Two page tests required
exactly one `<h1>` per page so a loading route is never an unnamed grey block.
Deleting the page headings without replacing them would have satisfied "no
duplicate" by making routes anonymous — trading a real accessibility guarantee
for a cosmetic one. So the shell's `#stage-identity` became the `<h1>`: it
renders unconditionally, which is exactly the property those tests protected.

Work is excluded by design and the tests now say so: `describeStageIdentity`
returns null there, because only that canvas knows WHICH work is open, so it
still owns its heading.

**What was kept, deliberately.** Each page's remaining line is a reading, not a
restatement of its title: Structure's authority boundary (AGENTS.md rule 9 —
hints are never proof), Evidence's read-only registry statement, Health's live
summary, Attention's current-queue description. The truncation disclosures
("Showing the first N records — a bounded slice, not a registry total") were
not touched; the plan forbids removing them and they are not identity copy.

**Five source tests followed the rule to its new owner**, none loosened; two
gained assertions they could not make before (the shell owns the heading; the
shell names sections from the design rather than a route-title catalog). One of
my own new assertions counted `<h1` in a comment as a second heading and was
corrected to count elements.

Parity 18/18, runtime browser suite 54/54 combined, both against a fresh build.
Suite: 4927 tests, 4710 passing, 0 failures, 217 skipped.

### D0 slice 11 result — one failed read, stated once, 2026-09-12

The direction's rule: "Use one brief relevant status/refusal rather than
duplicated reasons." Evidence announced a single unreachable registry THREE
times at once — a dismissible transport banner, an "Evidence unavailable"
title, and an in-place sentence — so the operator read three failures where
there was one.

RED, measured through the real error path (the route answers 500 via Playwright
routing; no component was stubbed and no success was injected):

```
one failed read must be stated once, got
["ErrorThe local Nous service is unavailable.",
 "Evidence unavailable",
 "The registry could not be read. The list above is not a verdict on what exists."]
```

**Which one is the duplicate matters.** The in-place state was kept: it sits
where the missing rows would be, and it carries the honesty caveat that the
list is not a verdict on what exists. The banner was removed — and its bounded
reason (`describeApiFailure`, so no raw backend message, path or stack) now
travels WITH the state it explains, so nothing actionable was dropped.
`ErrorAlert` remains in use for the per-row detail failure, which is a
different read with a different place.

**The first version of the test was too blunt and was sharpened, not
weakened.** It counted paragraphs, which made a heading plus its explanation
look like two claims — a normal empty state. It now counts independent PLACES
that report the failure, folding nested and sibling matches into their block.
That is the rule as written: one place, not one sentence.

Parity 19/19 against a fresh build. Suite: 4928 tests, 4711 passing, 0
failures, 217 skipped.

### D0 slice 12 result — the one-refusal rule, applied where it was not checked, 2026-09-12

Slice 11 fixed Evidence. The rule is not module-specific, so the same probe was
run against the other sections, each with the read that section owns failing —
one failure, so one statement is the honest answer.

`/alerts` and `/checks` were already clean; that is recorded as a **baseline**,
not as work. `/structure` reported one unavailable registry in three places:

```
["Graph view unavailable for the active project.…",
 "…Request rebuild / Rebuild requests are disabled while the registry…",
 "No project is registered. Project switching is disabled while the registry is unavailable."]
```

Two of those were the SAME reason written twice, once beside each mutating
control. The precedent set by the host-control slice applies: a refusal belongs
to the control it refuses, stated once. Both standing paragraphs are gone; each
disabled control carries the reason in its `title`, and the feed's own
unavailable line states the cause once.

The phrase is now a single constant (`REGISTRY_UNAVAILABLE`), because two
literals saying the same thing are two sentences that can drift apart — which
is how the duplication started.

Parity 20/20 against a fresh build. Suite: 4929 tests, 4712 passing, 0
failures, 217 skipped. The `cancelSession` browser-adapter flake appeared once
again on the first full run and passed on the clean re-run — same flake as
slices 7 and 9, still not investigated, still not claimed as proof.

### D0 slice 13 result — Details offered only where it opens, 2026-09-12

The "Details / Focus" inventory row asks for open/close/focus/restore proven
through the controls "at supported widths", plural. At compact width the shell
withholds the docked inspector entirely (`inspectorVisible = !compact && …`),
but the header's `available` flag asked only whether the route is a known
canvas. So the control was drawn, was clickable, and opened nothing.

This is the third instance of the dead-control pattern in this wave, and the
first one I created myself — by making the stage header shared chrome in slice
8 without asking the second question the shell already knew the answer to.

RED, at the compact breakpoint: clicking Details timed out waiting for
`[data-shell-details]` to become visible.

`canOpenDetails(pathname, compact)` now answers it in one place, used by both
the shell header and the Work canvas's own header through the outlet context —
so the two cannot disagree about whether a panel can dock.

**The test asserts the converse too**, deliberately: at a wide width Details is
offered, opens, and closes again. Without that half, "hide the control
everywhere" would have passed.

Parity 21/21 against a fresh build. Suite: 4930 tests, 4713 passing, 0
failures, 217 skipped.

### D0 slice 14 result — focus restore proven, and a measurement bug in my own tests, 2026-09-12

The "Details / Focus" row asks for focus AND **restore** proven through the
controls. The existing test proved the column comes back; it did not prove it
comes back **the way the operator left it**, which is the stronger claim the
shell contract makes — focus is held apart from the collapse flags precisely so
leaving it cannot overwrite the operator's arrangement.

New test: collapse by hand, focus, exit, compare against what the operator
chose rather than against the expanded default.

**It failed first, and the failure was mine, not the app's.** `44 !== 228` —
228 is not a layout, it is a frame of the 232→44 animation (`transition:width
.18s`). Per the policy, a failure caused by broken test setup is not behavioural
RED, so the measurement was fixed and the app was not touched. The result is
recorded as a **BASELINE with new regression coverage**: focus restore was
already correct.

**The same bug was latent in two more of my own assertions.** The shared-column
test compares widths across five navigations and the compact test measures a
freshly-painted column — both could have reported a difference that does not
exist, producing a false RED for a future slice to "fix". All width comparisons
now go through `settledWidth`, which waits for two equal readings, so what is
asserted is the arrangement rather than the animation.

Parity 22/22, run twice for stability. Suite: 4931 tests, 4714 passing, 0
failures, 217 skipped.

### D0 slice 15 result — the Details half of focus, 2026-09-12

The inventory row names both halves: the mockup "hides the work column /
closes details". Slice 14 covered the column. This covers Details, whose rule
(`toggleFocus` clears `detailsOpen`) had never been exercised through the
controls.

Two assertions, the second being the one that carries the honesty: focus closes
Details, and **leaving focus does not reopen it**. Details is something the
operator asks for, so restoring a work arrangement and re-opening a panel are
different promises — a shell that conflated them would show a surface nobody
asked for twice.

It passed unchanged, so it is recorded as a **BASELINE with new regression
coverage**, not as a fix.

**The "Details / Focus" inventory row is now covered end to end**: open/close
through the controls (slice 3), availability only where a panel can dock
(slice 13), the work column's restore-to-the-operator's-arrangement (slice 14),
and Details closing with focus without returning unasked (this slice) — each
driven through the real controls in Chromium against a built bundle.

Suite: 4932 tests, 4715 passing, 0 failures, 217 skipped. Parity 23/23.

### The `cancelSession` flake — investigated, NOT fixed, 2026-09-12

It has now appeared three times across full runs, and every GREEN in this wave
rests on the full suite, so it was investigated rather than re-noted.

**What was established:** 4/4 isolated runs of `browser-launch.test.ts` pass.
2/2 full-suite runs today pass. The `browser profile cleanup failed` marker —
the engine's own give-up signal — did not appear in any captured run.

**The mechanism hypothesis, with its numbers:** `teardown` retries `rm` six
times at 250ms, so it gives up permanently after ~1.5s and only logs. The test
then waits up to 10s for the profile to disappear — patience that cannot help,
because nothing is retrying any more. Under full-suite load Chromium releases
its Windows profile handles more slowly, which would fit "isolated always
passes, loaded sometimes fails".

**Ruled out by reading:** session capacity. The ceiling is 4 and this file holds
at most one slot at a time, so `SESSION_CAPACITY_FULL` is not the path.

**Not fixed, and deliberately so.** The hypothesis was not reproduced, so
raising the retry budget would be a change justified by a story rather than by
evidence — the exact pattern the eight-gap review caught twice before. The
next occurrence should be captured with the engine's stderr retained, since the
presence or absence of that one marker distinguishes the two candidate causes.

### D0 slice 16 result — Attention detail is a drawer, not a column, 2026-09-12

The inventory's Alerts row names two things. Only one of them survived contact
with live source, and the receipt records both outcomes rather than only the
convenient one.

**Premise 1 — confirmed, and fixed.** "Detail is a permanent side column, not
the mockup's dismissible overlay." True at `alerts/index.tsx`: the page laid
out `grid lg:grid-cols-[minmax(0,1fr)_22rem]`, so a 22rem column was reserved
at every wide width — before any issue was selected, holding only a "Select an
issue" placeholder — and once selected it offered no way to dismiss it. The
approved design is one rule, single-defined in the mockup (checked for the
duplicate-selector trap): `.op-drawer{position:absolute;z-index:9;top:0;
right:0;bottom:0;width:min(340px,calc(100% - 60px))}`.

**Premise 2 — FALSE, and not implemented.** The coordinator's brief said the
queue "does not label generic detail text". The live model already does exactly
the right thing: `attention-model.ts:233` renders `alert.detail` under the
label **Detail**, with an explicit comment that labelling it "Blocked by" would
assert a causal relationship the contract never records, and `Task / run`,
`Expected evidence`, `Current pointer` and `Next safe action` are already
explicit unavailables. Nothing was changed here; it is now pinned by assertion
instead. Per the standing rule, a wrong premise is reported, not implemented.

**RED, at the rendered boundary.** A new parity test opens the mockup's own
Attention drawer, reads `position` from it, then drives the shipped page
through a real click on a real queue row served by the real `/api/alerts`
contract (a new two-record fixture; the route previously answered `{}`, so the
queue had never rendered a row in this harness).

    Attention detail is positioned static; the approved drawer is absolute
    + actual 'static'   - expected 'absolute'

**A second RED, found by reading my own diff.** The first fix rendered the
drawer only when selected. But every queue row carries
`aria-controls="attention-drawer"`, so unmounting it left each control naming a
region that was not in the DOM — the exact defect the existing "no control
announces a region the page is not rendering" test guards, which did not catch
it because that test never selects an alert. The tightened assertion failed for
the right reason before the second fix:

    the drawer region must exist before selection because the queue control names it
    0 !== 1

**Changed.** `src/pages/alerts/index.tsx` only: the two-column grid became a
`relative` full-width queue; the drawer became an overlay pinned to the mockup's
own geometry, **mounted but `hidden` while closed** so the `aria-controls`
promise holds, carrying a titled head with an explicit "Close attention detail"
control. The placeholder card is gone — absent is honest, and a column that
exists to say "nothing selected" is neither. No model, contract, DTO or fact
row was touched: the drawer renders the same `attentionDrawer` projection it
always did.

**Verified.** `npm run build` (stamp `e4ac26171aee`); parity suite **26/26
passing, 0 skipped, 0 failures** in Chromium against that build; focused units
`src/lib/*.test.ts` + `src/pages/**/*.test.ts` **962/962 passing, 0 skipped**;
`npm run typecheck` clean. Chromium was present, so the browser suite really
ran — this is not a skip reported as a pass.

**Ceiling.** This is presentation and accessibility on a stubbed read. It proves
nothing about live PostgreSQL alerts, and nothing native: `isTauri()` is false
in this harness. The Alerts row's typed task/run, blocker and expected-evidence
relationships remain genuinely absent from the contract and stay rendered as
unavailable — no mapping was invented to fill the mockup's rows.

**Still open in this row:** the mockup's Map view as a task → blocker → evidence
projection, which cannot be drawn until a contract carries those edges.

### Resume board — where D0 stands at `c098450`, 2026-09-12

Written for the next session to start from, so nothing below has to be
re-derived by reading fifteen slice receipts.

**Published:** `c098450` on `docs/tauri-host-direction` carries D0 slices 7–15.
Full suite at that commit: 4932 tests, 4715 passing, 0 failures, 217 skipped,
against a build stamped from those sources.

**Closed inventory rows:** Shared shell and navigation (slices 7, 8);
Details / Focus (slices 3, 13, 14, 15); Work identity and timeline (slice 4);
Work evidence detail (slice 5); Checks canonical read (slice 6).

**What that GREEN does and does not cover.** `shell-mockup-parity.browser.test.ts`
drives the built `dist/` in Chromium against the mockup served same-origin. In
that browser `isTauri()` is false, so `WorkPage.tsx:502` never mounts
`HostSessionPane` and `desktopTransportAvailable()` returns false. This is a
property of the harness, not of the product: in the packaged desktop the same
call is true and both surfaces mount. So every native claim — start, input,
readiness, resume, and the desktop read transport — is **untested here**, and no
number of passing parity tests moves it. The packaged app is where that is
proven, and it has not been run in this wave.

**Blockers, each with its exact next action:**

1. **Rust half of the desktop read allow-list — BLOCKED, not open work.**
   `src-tauri/src/api_read.rs` is edited and shipped in `c098450` but has never
   been compiled: this machine has no Rust toolchain at all (`rustup`, `rustc`
   and `cargo` are absent; `~/.cargo/bin` does not exist) and no MSVC C++
   toolchain (`vswhere` absent). The `link.exe` on PATH is Git's Unix `link`,
   not a linker. Next action is an install, not a code change: either the VS
   Build Tools "Desktop development with C++" workload plus `rustup`, or a
   GNU-target `rustup` with mingw-w64. Until `cargo test --lib api_read` runs,
   the desktop path for canonical Checks is OPEN. Do not record it as green on
   the strength of the TypeScript half.

2. **Structure canvas colours — open, premise verified, no RED written.**
   `GraphView.tsx:144,146,155,168,169` and `graphify-model.ts:382-388` hold ten
   literal hex values, so the graph does not follow the theme. Verified against
   live source per the standing "verify audit premises" rule. A first attempt at
   the harness fixture was reverted before `c098450` so the commit would carry
   only proven-green state. The real obstacle is that `/api/graphify/view` is
   unstubbed in the parity harness — it answers `{}`, so the canvas renders its
   unavailable sentence and **no graph is ever drawn in any test**. Serve a small
   live-graph fixture first; only then can RED be written at the rendered
   boundary (same hex before and after a theme switch).

3. **`cancelSession` flake — unreproduced, deliberately unfixed.** See the
   section above for the mechanism hypothesis and what was ruled out. It has
   never failed in isolation (4/4) and did not fail in the run behind
   `c098450`. The next occurrence must be captured with the engine's stderr
   retained: the presence or absence of `browser profile cleanup failed`
   separates the two candidate causes. Raising the retry budget now would be a
   fix justified by a story.

**Not started, each for a stated reason:** Browser shared/split viewport (the
plan itself requires a bounded same-target viewer/input contract to be reviewed
first); native input/readiness/resume (blocked on the host adapter, see above);
the remaining Evidence / Health / Alerts presentation rows in the D0 inventory.

### This wave

- [ ] Documentation/contract reconciliation reviewed and published.
- [ ] Shared H0 request/result fixtures and Rust contract tests.
- [ ] Rust owned PTY lifecycle, input/output bounds, interrupt versus close,
  native-session mapping and recovery.
- [ ] Window-scoped Tauri IPC plus trusted TypeScript authority/context bridge.
- [ ] Genuine Windows CLI controls and exact K5 V2 consumed-byte proof.
- [ ] Collaborator UI handoff, desktop convergence and release acceptance.

Work uses a named working branch from the published baseline. This wave's PM
approval covers documentation commit/push followed by implementation, not force
push, merge-to-main bypass, UI overwrite, developer DB use, or settings changes.

## Historical baseline notes through c067f8b

The following receipts describe earlier checkpoints, not the current schedule,
branch, remote, or feature status. Current direction and ceilings above supersede
older sequencing/absence claims; immutable historical evidence remains historical.

- **Status:** P0/P0.5, G1.5, G2, and bounded F1 are accepted; W/E1 and E5 have reviewed integrated slices with real PostgreSQL proof; K1 and K2 remain integrated at their recorded ceilings; K3's canonical lifecycle is accepted to `4260cfd` and its rebuild-equivalence closure is proven at `1d11c7651e34cc5b1a73fdbbb8b80a55d2184382` under ratified derived-baseline semantics with a declared wall-clock ordering ceiling; K4's now-default-ON consumers and exact descriptive P2 task composition were exercised **enabled** with synthetic semantic fixtures through real production persistence/callers in a scoped disposable-PostgreSQL pilot (42 migrations; 6/6 overview plus 13/13 mandatory-authority assertions; zero skips), while the exact-HEAD Hermes pointer-metadata pilot at `7a99e0fd05a2ad30243153d2e92ac867cfe86c02` found 0/20 overlap, 20 degraded runtime/untracked pointers, P0=4, P2=0, and `activationEligible=false`; both prove mechanics and honest absence rather than learned Hermes semantics; `c067f8ba50edc93090526339c70602083d870e7b` makes K4/K5 controls default-ON with explicit disable retained; K5 includes pure orientation/task/expansion compilers, the P2 mapper, and default-ON P0+P2 composition; CACHE includes exact-key L1/L2 at `1c7223ce6323a0b4f677a5ea75f3f90675c65323`, pure bounded retention planning at `3a527e7e2c9d13b94c297b9eb6c2dd71ae9deadc`, and project-scoped PostgreSQL execution at `6255622b040273b8ce680608e8011e32e665e9e4`; E5 includes reviewed pure dependency aggregate derivation at `f129da9f63d1f43e1c128b3dc347e64252de9689`, which remains unwired, and a resumable `invalidation_pending` frontier whose permissive-dependent-id wedge is closed at `9299bbc`. The pilot's 42-migration receipt stays true at its recorded checkpoint while the current tree carries 49 migrations including the task-scoped mandatory-context successor and `lifecycle_events` alias view. Concrete next work is production flow and representative multi-project measurement over the authorized read-only `my-monorepo`, `routersmartpos`, and `fraud-report-system` corpus, authoritative cache-key inputs and production wiring, aggregate-comparison wiring, and live host delivery—not indefinite deferral behind `[~]` labels.
- **Updated:** 2026-08-31
- **Repository identity:** **Nous**. The product, package `name`, and active project slug read `nous`; the Git remote `origin` is `https://github.com/ikhwan-Ap/Mantha.git`. That remote change is a hosting-location move, not a product rebrand — no code or documentation elsewhere names the product Mantha. The local checkout path still ends in the historical `hermes` directory, but that filesystem basename is not project identity; project-local MCP, hooks, workers, and PostgreSQL bind the active project as `nous`.
- **Released baseline:** `89dc450` on `main`
- **Current pushed product checkpoint:** `c067f8ba50edc93090526339c70602083d870e7b` on `fix/workspace-regressions`, verified equal to `origin/fix/workspace-regressions` in live Git. It adds the project-local PostgreSQL/MCP `knowledge_dispatch` claim/submit bridge, durable unpublished K3 candidate-classification/attention receipts with database-enforced false authority, and default-ON K4/K5 overview, mission advisory, mandatory task, and mandatory orientation controls with explicit disable retained. Verification on the changed boundaries: guarded PostgreSQL fresh-applied all 44 migrations and passed dispatch 2/2 with zero skips; focused dispatch/MCP tests passed 42/42; focused default-ON K4/K5 tests passed 54/54; acceptance documentation guard passed 55/55; typecheck, build, security audit, and `git diff --check` passed. Genuine current-session claim/source-read/Agent/submit remains open.
- Four further checkpoints follow the five below, none of which adds capability or closes a gate. `1254c03cba936906698e6a28aac4ae306ada052a` records the measured mockup-parity enumeration described in the D0 row. The other three are behaviour-preserving module extractions, each verified by differencing the block removed from the source file against the block added to the new module:
  - `ffbb551914b3e311c31049df51314cf50e0655dc` lifts orientation content derivation out of `orientation-projection-worker.ts` (1376 → 710 lines); 628 of 630 moved lines identical, the two differences being one added `export` keyword and one `node:fs` import that shed a now-dead `rmSync`. `publishFilesAtomically` and `cleanupUnreceiptedPublication` were deliberately left co-located, because the markdown-first/manifest-last rename ordering and the inode-identity capture that pairs with it are one mechanism whose agreement nothing would check across a module boundary. A duplicated `sha256Prefixed` introduced during that extraction was collapsed to one exported definition before the commit.
  - `f55433985115effb7e287c4a3b57321bab6504bf` lifts decision-authority annotation and recall gating out of `memory-records.ts` (1088 → 926 lines); all 168 moved lines identical with none unaccounted for. The memory write transaction (`withMemoryTransaction`, `insertRecordAndOutbox`, `memoryRetain`) stayed whole and the new module issues no writes. The classification vocabulary that the write path emits and the read path parses back stays as one definition in `memory-records.ts` and is imported rather than copied, which makes the two modules mutually referential; the cycle was verified to resolve under ESM from either entry point, yielding initialised function bindings and readable re-exported constants on both sides.
  - `d3d5a4a65cf07102a946f44f386744d27e7e82d6` lifts staging-directory reclaim out of `evidence-publication.ts` (1107 → 976 lines); 131 of 137 removed lines identical, the remaining six being the `export` keyword added to five symbols that stayed behind plus a `readdirSync` import that moved with its only call site. The crash-recoverable publish path stayed whole: `publishStaged` carries an explicit comment requiring its final integrity check and `renameSync` to remain adjacent and synchronous, and a module boundary is exactly the gap that comment warns against. The path-shape regexes stay single-definition alongside the path producers whose output they match.
- The five checkpoints added since the pointer-metadata pilot are, in ancestry order: the E5 resumable-invalidation wedge closure (`9299bbcfef72b333416621f193063ed8760c48e9`), the digest-only Browser surface wiring (`a2c881c2d8b966fb59b0b34378afff12fffedcd0`), the K4 activation-measurement plus K5 compiled-context cache-input fan-in (`8f9d5c8bbd524f5a7a6f28a1ad2915154becffed`), and two behaviour-preserving module extractions — plan-file movement (`f73220a713a91dfb10529bda7bf036a1033ae19e`) and the Graphify ignore engine (`9823a2f802c74235290b67668289d43fc10faa89`). Both extractions were verified by differencing the block removed from the source file against the block added to the new module: the moved bodies are line-identical (92/92 and 132/132 lines, zero differing lines), and the only differences in either commit are the import statements each new module must declare for itself. They add no capability and close no gate. Earlier accepted ancestry includes the bounded compiled-context cache (`1c7223ce6323a0b4f677a5ea75f3f90675c65323`), exact descriptive K4 task consumption (`bb575ab4d05ff22bf07f6d178c3ee4a921aa0beb`), cache-retention planning (`3a527e7e2c9d13b94c297b9eb6c2dd71ae9deadc`), Graphify MCP truthfulness (`4998b5049f5c90a3b5cafcab8635e5344f5e3b65`), bounded cache-retention execution (`6255622b040273b8ce680608e8011e32e665e9e4`), pure E5 dependency-aggregate derivation (`f129da9f63d1f43e1c128b3dc347e64252de9689`), and the exact-HEAD Hermes pointer-metadata pilot (`7a99e0fd05a2ad30243153d2e92ac867cfe86c02`). Earlier accepted slices retain their recorded ceilings. Git ancestry is authority; task UI, memory, agent reports, and compact recovery metadata cannot promote status.
- **Current documentation branch:** `docs/tauri-host-direction` (branched from the published `main` baseline for this checkpoint wave)
- **Flow audit:** historical local evidence under ignored project runtime storage; not a tracked current-plan dependency.
- **Canonical architecture specifications:**
  - Multi-project continuity, workspace boundaries, outage, and worker scheduling: [`docs/architecture/NOUS_MULTI_PROJECT_CONTINUITY.md`](../architecture/NOUS_MULTI_PROJECT_CONTINUITY.md)
  - Evidence deduplication, claim anchors, authority, confidentiality, invalidation, and supersession: [`docs/architecture/NOUS_EVIDENCE_SPEC.md`](../architecture/NOUS_EVIDENCE_SPEC.md)
  - Multi-project mission interpretation, typed knowledge identity/granularity/freshness, and decision authority: [`docs/architecture/NOUS_KNOWLEDGE_AND_DECISIONS_SPEC.md`](../architecture/NOUS_KNOWLEDGE_AND_DECISIONS_SPEC.md)
  - Deterministic context compiler, L1/L2 compiled-context cache, and Graphify structural integration: [`docs/architecture/NOUS_CONTEXT_AND_CACHE_SPEC.md`](../architecture/NOUS_CONTEXT_AND_CACHE_SPEC.md)

> This tracked file is the single current product/execution plan. Detailed subsystem law lives under `docs/architecture/`; completed task detail remains read-only history. The PM authorized this documentation checkpoint and the subsequent Tauri/Rust implementation on the explicitly named working branch, with normal review and publication gates. This does not authorize force-push, implicit merge to `main`, deploy, persistent services, new settings/hook activation, developer/production databases, or work outside the declared roadmap.

## Active K5 correction — approved 2026-09-08

Execution continues in the primary `main` checkout under the PM's current instruction. This approval covers task-scoped floor/schema evolution, separate project overview, exact-identity cache wiring, and janitor; it does not imply publication or host-adapter capability. The contract amendment is in `docs/architecture/NOUS_CONTEXT_AND_CACHE_SPEC.md`.

- [x] Verify the collision: submission uniqueness is project+plan, legacy floor uniqueness is project-wide. Confirm actual caller identities before changing them.
- [x] Prove explicit `capabilityRequirements: []` is deny-all, not absent (RED then GREEN; derivation 10/10).
- [x] Evolve mandatory persistence forward-only into execution/task-scoped authority; preserve unscoped historical data without guessing an owner. Reuse ledger validation/digest/transaction mechanics, not a second semantic authority. Files: `architecture/db/migrations/`, `architecture/src/lib/context/mandatory-context-store.ts`, `submission-mandatory-attestations.ts`, `architecture/src/lib/persistence/orchestration-submissions.ts`.
- [x] Register scoped floors atomically for every task; remove `projectMandatoryFloor` bypass and repair query mocks. Exact retry resolves validated durable timestamps and reconstructs missing projections. Prove simultaneous plans/tasks, replay, stale run refusal, rebuild, and rollback in `orchestration-submissions.acceptance.test.ts`.
- [x] Carry canonical execution identity through `architecture/src/server.ts` into `mandatory-task-projection.ts`; verify current durable scope before compiling. Project-only `orientation_projection` in `architecture/src/cli/lifecycle-worker.ts` must publish discussion/navigation without a selected executable task, never choose a plan implicitly. Update corresponding consumer/manifest/hook tests before behavior.
- [x] Version exact cache key to include output-affecting capsule and dependency identity; consume trusted binding generation already emitted by `host-control-executions.ts`, candidate manifest and existing L1/L2. Test key misses, authority-outage refusal, corruption handling, and byte parity. No raw payloads or invented generation defaults.
- [x] Wire bounded cache candidate reads, policy, and janitor through existing retention planner/delete executor and worker registry. Prove positive deletion, active retention, caps, and project isolation before closing `EIGHT_GAP_LANE.md` gap 4.
- [x] Run focused tests/typecheck, guarded PostgreSQL migration/reapply and caller proof, build, security/diff checks and independent review. Record exact scope and ceilings in living docs; no claim of native host delivery while adapter is absent.

Convergence measured 2026-09-09 on the disposable acceptance cluster
(`127.0.0.1:55433/nous_acceptance`), each gate run serially: guarded PostgreSQL
acceptance 222 tests / 221 pass / 0 fail / 1 skipped; `npm test` 4621 tests /
4406 pass / 0 fail / 215 skipped; `npm run typecheck` clean; `npm run build`
succeeded; `npm run security:audit` `ok: true` with 0 high, 0 medium and one
pre-existing low (`BACKUP_DIR_MISSING`). Independent review of the cache and
janitor slice returned CLEAN after the per-caller validation and scoped
`sourceStateDigest` fixes. Ceiling unchanged: no outbound host adapter is bound,
so nothing here claims native host delivery, expansion integration, or
representative-corpus closure.

Reuse decision: migrate the existing mandatory floor mechanism to verified task scope while retaining historical project attestations only as unscoped provenance. Owner: context persistence and host-bound compiler; consumers: registration, task composition, project orientation, then cache worker. Lifetime: valid active run for execution; old events remain provenance, old cache is disposable. Closure retains source/tests and bounded evidence; disposes raw probes/output after verification, with no deletion of unknown or unique work.

## 1. Product promise

Local contributor tooling (2026-09-08, pending upstream integration):
`npm run doctor` provides read-only setup diagnostics, documented in the
[acceptance guide](../../scripts/acceptance/README.md#local-setup-diagnostics).
The companion acceptance fixtures now model prepared Graphify watermarks,
explicit knowledge disablement with a default-on read check, and canonical
host transcript paths. These changes do not close a product lane or activate a
host adapter. Guarded PostgreSQL acceptance remains the runtime evidence gate.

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
  → launch/bind the selected registered harness adapter at the project root
  → the adapter delivers the precomputed bounded continuation
  → revalidate plan/task, decisions, blockers, evidence, repository, and digest
  → current: continue from next safe action
     stale/conflict/unavailable: orient and discuss instead of auto-running
  → canonical lifecycle
```

Missing, stale, blocked, or rejected checkpoints do not prevent fresh-start orientation. Starting fresh does not erase project history; current authority may still be surfaced as context, while the user may explicitly reformulate the outcome and supersede old plans through normal lifecycle decisions.

The website previews the operator UX; Tauri/Rust is the first production H0 host. Continue submits bounded canonical identity to the trusted lifecycle resolver, never arbitrary executable/argv/root/environment/credentials. Rust owns CLI process/PTY transport, not the model/tool loop. Hooks remain bounded observers/delivery points and never launch the CLI. Native resume is optional: a fresh admitted session may continue from current bounded Nous context. Final UI acceptance is a release requirement, not a prerequisite for desktop host implementation.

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
- **Evidence:** proves source identity, pointer, digest, class, containment, availability, and freshness. Detail: [`NOUS_EVIDENCE_SPEC.md`](../architecture/NOUS_EVIDENCE_SPEC.md).
- **Published knowledge:** canonical project meaning for its represented scope while current. Detail: [`NOUS_KNOWLEDGE_AND_DECISIONS_SPEC.md`](../architecture/NOUS_KNOWLEDGE_AND_DECISIONS_SPEC.md).
- **Decision authority:** formal choice, ratification, supersession, and invalidation. Knowledge may reference decisions but cannot create or approve them. Detail: [`NOUS_KNOWLEDGE_AND_DECISIONS_SPEC.md`](../architecture/NOUS_KNOWLEDGE_AND_DECISIONS_SPEC.md).
- **Live repo/runtime/tests:** final authority for current implementation claims.
- **Graphify:** current source structure only; never business meaning, decisions, or PASS proof. Detail: [`NOUS_CONTEXT_AND_CACHE_SPEC.md`](../architecture/NOUS_CONTEXT_AND_CACHE_SPEC.md).
- **Memory:** bounded continuity and authority pointers; never a second knowledge store. Detail: [`NOUS_MULTI_PROJECT_CONTINUITY.md`](../architecture/NOUS_MULTI_PROJECT_CONTINUITY.md).
- **Nous orchestration and continuity:** owns canonical project/run/task/session identity, work DAGs, lifecycle transitions, checkpoints, evidence, and bounded context across harness changes. Canonical Nous session/execution IDs are distinct from adapter-native process, session, and worker handles; the current Claude reference mapper still uses native `session_id` directly, so generic identity mapping remains open under H0.
- **Harness adapters (H0 target):** will translate bounded capabilities for an installed coding harness—start, live input, optional native resume, events, and cancel/stop. Current code proves Claude Code hook ingestion, bounded startup delivery, a bounded start-intent adapter, and bounded inbound host-event persistence behind `/api/host-control`. The Claude adapter contract sets `start: true` and keeps `stop`/`liveInput`/`nativeResume` false, but no adapter is bound in `server.ts`, so the live service reports every control unavailable. The opt-in genuine-host gate (`claude-host-control-native.acceptance.test.ts`) was executed on 2026-09-09 against a real Claude Code 2.1.224 process and passed 4/4, emitting `genuine_host_gate_proven`: a real host consumed the bytes the production `buildClaudeStartIntent` produced and recorded them in its own transcript. That proves the `start` seam end to end and nothing else — it does not bind an adapter in `server.ts`, does not make `stop`/`liveInput`/`nativeResume` reachable, and its hook launcher remains labelled scaffolding rather than product surface. The native fixture already had its own executable resolver. Its temporary hook launcher proves bounded V1 identity delivery only, not a shipped host, K5 V2 consumption, or interactive controls. Agent SDK is rejected for this boundary because it runs the agent loop in the caller's process and would make Nous the harness. Claude Code Channels are a research-preview candidate only for events delivered to an explicitly user-launched, already-running session; they cannot cold-start a host. The ratified product starts and presents the installed CLI through the Tauri/Rust host. PID/session registries or transcript paths are not attachment authority; native PTY behavior must be proven. Input write, interrupt request, observed turn stop, process close, and native resume remain distinct facts. Claude Code is the first proven reference, not the product boundary; other harnesses may later implement the same capability contract.
- **Deterministic validator/store:** owns schema, bounds, redaction, project binding, identity, provenance, dependencies, and allowed publication transitions.
- **`authorize_action` is advisory; the host enforces.** Its verdict is metadata that never participates in computing itself: `AUTHORIZE_ACTION_ADVISORY` declares `authoritative: false`, names `host_permission_system` as the enforcement authority and `pm` as the approval authority, and is frozen at `0306c42` because the one object is shared by reference with every classifying response — an unfrozen advisory would let a single consumer rewrite the enforcement framing of every later verdict. Nous never blocks a host tool call.
- **Mutating-mode policy is immutable at runtime, not merely at compile time.** `MODE_EFFECTS` is deep-frozen per facade and per mode; the derived allowed-mode arrays are frozen so no importer can `push` an undeclared mode past the gate; and `NEUTRAL_APPROVABLE_OPERATIONS` is exported as a view that owns no `Set` internal slots, so `Set.prototype.add.call(...)` throws rather than minting an approval key a trusted startup grant would then honour. `as const` alone was insufficient because the table is exported — a downgrade of a mutating mode to `read` would have walked straight past the PM approval gate.
- **Hooks:** bounded sensors and delivery only; no evidence-body read, Graphify build, broad scan, or independent orchestration authority.
- **Adapter startup delivery** (Claude Code: `SessionStart`): reads a precomputed orientation; it never analyzes the project.
- **Harness runtime and permissions:** the selected harness owns its model loop, credentials, native tools, permissions, private session state, and process-level cancellation semantics; Nous never reimplements those internals.
- **Local host transport:** the target production host is Tauri/Rust, which owns the installed Claude Code process and PTY through the shared adapter contract. The website remains a UI/contract preview and does not require a Node host implementation. Neither host becomes a second lifecycle authority.
- **Retired experiment:** the runtime and its dedicated executable contract are deleted and guarded. Historical evidence remains historical; the deprecated inbound `omni-rewind://` token remains only so old ephemeral pointers parse and fail closed. Excluded from the target architecture and native token saver. O1's tracked-tree evidence-labelling and reactivation scans are closed by `legacy-experiment-evidence-and-reactivation.test.ts`; machine-global and untracked local settings remain outside repository authority.

## 5. Ratified overall lifecycle flow

This is the shared top-level journey for both greenfield and existing projects. It is the navigation spine for detail subsystem specifications:

```text
1. User states an idea, problem, change, or desired outcome
   ↓
2. Nous binds the target project and orients the selected coding harness from current lifecycle state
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
7. Nous prepares and owns the plan, task DAG, scopes, dependencies, and acceptance
   ↓
8. `orchestrate` validates the lifecycle-bound structure; it does not execute
   ↓
9. A generation- and dependency-bound task capsule is frozen
   ↓
10. The selected harness adapter executes the bounded work with its native runtime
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
15. The adapter delivers one precomputed bounded resume to the next harness session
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
| **MCP Control Plane** (`docs/mcp/MCP_LAYER_FOLDERS.md` & `architecture/src/mcp/facades/catalog.ts`) | Smallest justified query/control surface, audiences, trust, project binding, modes, bounded errors | Compatibility-only aliases, defensive/hypothetical tools, domain hardcode | 13-contract audit baseline |
| **Contracts** (`docs/plans/contracts/*`) | Lifecycle contract (v1), Claude Code host adapter (v1), artifact pointer (v1) | Retired runtime contracts or future runtime speculations | Current frozen v1 specifications |

Document rules:

1. One requirement has one authoritative home; other documents link to it rather than restating a divergent copy.
2. Every document declares `status`, `owner`, `depends on`, `inputs`, `outputs`, `authority`, `failure behavior`, `acceptance`, and explicit `non-goals`.
3. Multi-project identity and isolation are cross-cutting gates for every project-bound subsystem, not a late UI feature.
4. Diagrams are orientation; executable contracts, live code, and fresh acceptance evidence determine implementation truth.
5. A subsystem detail remains `DISCUSSION REQUIRED` until the user ratifies it; absence of a decision must not be filled by implementation guesswork.
6. Accepted discussion updates this master index and exactly one authoritative detail document in the same review wave.

### 6.1 Native context economy; retired experiment removed from the target architecture

The intended context-economy path is a Nous-owned deterministic subsystem, not the retired experiment runtime. It reduces repeated context through project-scoped retrieval limits, stable digests, unchanged-state deduplication, bounded resume/capsule compilation, and explicit token/byte budgets. It never summarizes away evidence requirements, manufactures semantic truth, mixes projects, or converts stale context into current authority. Detail is specified in [`docs/architecture/NOUS_CONTEXT_AND_CACHE_SPEC.md`](../architecture/NOUS_CONTEXT_AND_CACHE_SPEC.md).

The retired experiment is not a dependency, hook, MCP contract, worker authority, or future context-economy implementation. Its dormant runtime and dead executable contract are deleted and guarded; historical experiment evidence remains historical. The deprecated inbound `omni-rewind://` token remains only to parse old ephemeral pointers and fail closed. The evidence-corpus labelling and reactivation-scan pair remain open, and neither rewrites history. No new work may integrate or reactivate the retired runtime.

## 7. Current source-of-truth insertion map

The source trace is current through pushed checkpoint `c067f8ba50edc93090526339c70602083d870e7b`. R3 has scoped dispatch/result v2 with durable host-attested capsule/dependency identity and server-resolved lease fencing plus default-ON mandatory task composition; the dependency digest remains an opaque host attestation at the host boundary, while E5 has a separate pure canonical aggregate derivation core for validity edges. R13 has a production project-local K2 claim/submit caller, durable unpublished K3 candidate-attention admission, default-ON K4 orientation and mission consumers, the accepted K4→K5 descriptive authority mapper, and default-ON mandatory P0 plus exact descriptive P2 task composition. Historical synthetic and Hermes-only pilots retain their recorded ceilings; `activationEligible=false` describes only the historical evaluator result, not current runtime activation. The authorized representative read-only corpus is fixed as `my-monorepo`, `routersmartpos`, and `fraud-report-system`. Genuine host delivery and measured multi-project quality/provenance/recall/capsule-size/fallback/latency/cost remain open.

| Boundary | Current source | R13 change boundary |
|---|---|---|
| Canonical pointer registration | `architecture/src/lib/persistence/artifact-lifecycle.ts:254` `registerArtifactPointer` | Wire one production verified promotion transaction; currently no normal production caller |
| Evidence inspection | `architecture/src/lib/persistence/evidence-inspect.ts:555` `inspectEvidence` | Revalidate binding, containment, bytes, digest, and freshness before eligibility |
| Event append/validation | `architecture/src/lib/events/store.ts:147` `appendNousEvent`; `architecture/src/lib/lifecycle/contracts.ts:304` `validateEventEnvelope` | Emit metadata-only `lifecycle:evidence:verified` atomically with verified promotion |
| Decision authority | `architecture/src/lib/lifecycle/decision-invalidation-worker.ts:173` and `:517` | Reuse authority references/pattern; do not store knowledge in decision tables |
| Dependency traversal | `architecture/src/lib/lifecycle/invalidation.ts`; K3 knowledge dependency persistence | Reuse E5's validated `knowledge` dependent kind and existing graph. No parallel knowledge graph; remaining work is parent E5 bounded-resumable and version-invalidation closure |
| Memory recall | `architecture/src/lib/persistence/memory-recall.ts:67` | Keep continuity-only; resolve knowledge IDs through the new retriever |
| Main resume compiler | `architecture/src/lib/lifecycle/main-resume-worker.ts:37` and `:161` | Add bounded current knowledge to precomputed input and source digest |
| SessionStart delivery | `architecture/src/cli/claude-hook-ingest.ts:203` | Keep delivery-only; no semantic work here |
| Task-context selection | No current production capsule builder; the former orphan was deleted under G1 seam convergence | Introduce a bounded host-verifiable task-context contract only when a real consumer supplies independently verifiable identity; never manufacture a caller |
| Graph hints | `architecture/src/lib/lifecycle/graphify-capsule-hints.ts` `buildGraphifyCapsuleHints` | Keep structure-only and separate from semantic references |
| Mission classifier | `architecture/src/lib/tools/mission-classifier.ts`; `architecture/src/lib/knowledge/orientation-advisory.ts` | The deterministic classifier remains final; the independently default-ON advisory reads only a validated published orientation manifest, retains explicit disable, and may tighten, never loosen, the verdict |
| Permission-relevant caller | `architecture/src/mcp/facades/authorize-action.ts`; `architecture/src/mcp/facades/mission-knowledge.ts` | Live mission mode uses the shared default-ON advisory caller with explicit disable retained; caller input cannot choose project trust/approval or supply knowledge authority |
| Diagnostic caller | `architecture/src/mcp/facades/route-request.ts`; `architecture/src/mcp/facades/mission-knowledge.ts` | Live detect mode uses the same advisory helper, preventing divergent classification. The dynamic project-profile regex path remains deleted; fixed deterministic safety hints are final and no project file may inject a matcher |
| Command safety | `architecture/src/lib/tools/action-gate.ts:3` | Remain untouched by knowledge |
| Dormant ownership projection | `architecture/src/lib/tools/ownership.ts:29` | Do not activate; only `isReadOnlyIntent` currently has a production caller |

Historical copies under any host worktree root are not production source and never enter this map.

## 8. Current program order and implementation DAG

`ab882ec57de96c1b5804160b15d65a0f2e0292fe` is the published baseline on `main`; this documentation wave is reviewed on `docs/tauri-host-direction` and must be verified from Git before publication. Recent accepted ancestry includes `0288fa97325924804aad4be546990b8ca130e716` (orientation-only pure compiler core), `e374d36843da05ef68d46e2b9f42d70d03786618` (guarded disposable-PostgreSQL K4 overview-caller proof), `9de8a10ce05f338a1ca5ac31f04f108cbce35d40` (pure K4→K5 descriptive authority mapper), `2aea76c6784fd3f054447e2957d4e4884db8b804` (host-attested task-context identity and exact-equality result fencing), `d0f635f5f2221ef430bf68fa7b5d6dd0f2ffdef7` (pure frozen `task` compiler), `f2769aa27e0d0764e6251d1f5a87e800bbf6a6d7` (synthetic contract-derived task corpus evaluator and pure capped `expansion` compiler), `bb575ab4d05ff22bf07f6d178c3ee4a921aa0beb` (default-off K4 exact descriptive P2 task consumption), and `76dae492a092efdbbceb8dacda6f066757fe3905` (Claude transport ownership decision). Earlier checkpoints retain their exact recorded ceilings. Git ancestry is authority; the recovery ledger may lag.

Status vocabulary is evidence-sensitive:

- **`[x] integrated`** — production seam and real dependency proven;
- **`[u] unit-accepted`** — logic proven with fake/mock/fake-host dependency;
- **`[o] operator-gated`** — code is ready but activation requires an explicit human decision;
- **`[ ] open`** — required implementation or evidence is absent.

Current accepted capabilities are D1, D5, D6, D7, K0, and bounded F1. W/E1, orientation delivery, the orchestration workspace, K1, K2, K3, K4, K5, and CACHE have integrated or accepted-ceiling sub-slices with explicit remaining work; D2 and D4 remain operator-gated, while D11 and the parent K4/K5 gates remain open. K3 is accepted only to its committed ceiling at `4260cfd`; K4 has guarded caller proof, flag-gated exact P2 task consumption after the independent P0 floor, an active-checkout flags-on trial, and a scoped disposable-PostgreSQL pilot using synthetic semantic fixtures through real production persistence/callers, and the exact-HEAD Hermes pointer-metadata pilot at `7a99e0fd05a2ad30243153d2e92ac867cfe86c02` (0/20 overlap, 20 degraded, P0=4, P2=0, `activationEligible=false`), but not live-host or representative-corpus closure; K5 has pure orientation/task/expansion cores, a default-ON production task composer, a bounded disposable cache library/migration, a pure retention planner, and a bounded project-scoped delete executor, plus pure cache-input derivation and a pure candidate reader at `8f9d5c8bbd524f5a7a6f28a1ad2915154becffed`, but no live delivery or expansion integration; the production cache path is now wired (authority-first `composeMandatoryTaskProjection` consumer with exact-identity v2 keys, payload-schema validation at the L2 boundary, frozen `COMPILED_CONTEXT_JANITOR_POLICY` owner, and the registered `compiled_context_janitor` lane, all proven on guarded PostgreSQL including positive superseded-run deletion with two active plans retained). The Definition of Done owns criterion-level detail.

This table is dependency order, not schedule. Scheduling is owned by PRD §6.2 and the current PM correction. The website is a preview/reference surface owned by a separate UI lane; H0/Tauri is the next host-runtime implementation. B1/BYOK and a second adapter remain later horizons. A lane not named there is not scheduled, however ready its dependencies look.

| Order | Lane | State | Outcome |
|---:|---|---|---|
| 0 | **S0 — Stable baseline** | **ACHIEVED** | Preserve `89dc450` and recorded evidence as immutable history. |
| 1 | **A0 — Flow/source trace** | **ACHIEVED** | Actual reachability, authority defects, R13 insertion points, memory boundary, and classifier callers are mapped. |
| 2 | **L0 — Canonical truth and publication semantics** | **RATIFIED 2026-08-20** | The laws and deferred choices in §9 are the implementation contract. |
| 3 | **P0/P0.5 — Gateway deletion and dead-history cleanup** | **ACCEPTED ON WORKTREE; RELEASE PIN PENDING** | The live gateway and dead test-only compatibility residue are deleted and independently reviewed. This acceptance is not durable release history until curated by reviewed file/hunk. |
| 4 | **G1.5 — Acceptance honesty hardening** | **APPROVED; RELEASE PIN PENDING** | Separate real-PostgreSQL proof from logic/mock suites, verify applied schema, reject migration-order cycles, and fail closed on concurrent/local-cluster cleanup hazards. The harness is independently reviewed; acceptance is not durable release history until curated into a reviewed checkpoint commit. |
| 5 | **F0/K0 — Safety, contracts, trustworthy-source foundation** | **`[x] integrated`** | Frozen v1 contracts, authority prerequisites, and verified project-bound source promotion exist; this is foundation only, not a knowledge store or semantic executor. |
| 6 | **G2 — Live PostgreSQL submission proof** | **APPROVED; RELEASE PIN PENDING** | Real registration/resolve/submit/append, stale-generation rejection, one-winner coordinator lease contention, and schema/migration parity are proven on the isolated cluster and independently reviewed (Task #305). This proves lifecycle persistence only; it does not prove native host execution, and it is not durable release history until curated into a reviewed checkpoint commit. |
| 7 | **F1 — Reference-harness proof + task-context identity predecessor** | **REFERENCE PROOF ACCEPTED; TASK #455 INTEGRATED AT `2aea76c`** | One genuine Claude Code-produced receipt proved the generic dispatch, registration, fenced result, event, and projection path on checkpoint `ead4b22190a20c8a43d10881869480d19d99180d`. Task #455 at `2aea76c6784fd3f054447e2957d4e4884db8b804` adds scoped dispatch/result v2, durable bounded host-supplied capsule/dependency identity, exact-equality result fencing, and server-resolved lease takeover semantics. The focused guarded PostgreSQL proof applies all 39 migrations and passes 18/18 assertions with no skip. Ceiling: `dependencyDigest` is an opaque host attestation, not an independently recomputed dependency fingerprint; no task compiler is claimed. Hook activation remains a separate explicit operator gate. |
| 8 | **W/E1/E2 — Workspace and evidence foundations** | **REVIEWED INTEGRATED SLICES; PARENT ACCEPTANCE OPEN** | Nous has minimal lazy bootstrap, raw-byte SHA-256/size identity, canonical-pointer lineage, operation/run receipts, retention/tombstones, and bounded claim anchors. Full W crash-recovery/publication and E3/E4 authority/confidentiality acceptance stay open. |
| 9 | **O0 — Orientation projection delivery** | **INTEGRATED; FULL COMPILER OPEN** | The one-shot projection worker and file-only SessionStart adapter deliver bounded orientation. Native resume is optional: Nous continuity carries only current goals, decisions, tasks, evidence pointers, checkpoints, and next action—not a copied full transcript or private harness state. |
| 10 | **K1 — Existing-document eligibility and durable jobs** | **INTEGRATED SEAM; UPSTREAM PRODUCTION CALLER OPEN** | Deterministic eligibility, durable jobs/leases/cursors, evidence recheck, and poison-event quarantine are integrated through `bd224a0`, and the `knowledge` lane is live in `lifecycle-worker`. The eligible-event seam is wired inside `promoteVerifiedArtifact`, but that promotion function itself has **no non-test caller**, so eligible events originate only from acceptance suites today; the lane is production-reachable while its upstream producer remains open. Ineligible input still creates no adapter dispatch. |
| 11 | **K2 — Harness-neutral semantic capsule and batch review** | **PRODUCTION MCP BRIDGE INTEGRATED; GENUINE HOST RECEIPT OPEN** | Checkpoint `c067f8ba50edc93090526339c70602083d870e7b` adds the project-local PostgreSQL/MCP `knowledge_dispatch` caller: claim derives project and holder server-side, leases one trusted K1 job, persists the exact K2 capsule, and returns a bounded handoff; submit restores the exact capsule/current fence and validates the bounded result in one transaction. Guarded PostgreSQL fresh-applied all 44 migrations and passed 2/2 with zero skips. Nous owns no model/provider/Agent loop. Parent K2 stays open only for MCP reload/discovery and one genuine Claude-owned source-read/Agent/submit receipt. |
| 12 | **K3 — Canonical lifecycle and invalidation** | **INTEGRATED AND ACCEPTED TO THE COMMITTED CEILING (`4260cfd`); PARENT OPEN** | Canonical scoped identity, admission classification, reviewed publication, exact current-version resolution, append-only lineage with a committed-retirement revival gate, scoped versioned aliases with database-enforced ambiguity refusal, and durable four-facet freshness including parent-summary staleness are integrated and independently accepted on guarded PostgreSQL via `knowledge-parent-lifecycle.acceptance.test.ts`. Pure-logic checkpoint `c2342f6df484e78d97b46543a9f9cd45c17bd1e0` preserves a producer-raised attention marker through admission classification and keeps `authorityGranted: false`; even a deterministic identity classification remains pending when a request exists. Knowledge is an ordinary `knowledge` dependent in E5's existing graph — no parallel knowledge dependency graph was added. **Ceiling:** checkpoint `c067f8ba50edc93090526339c70602083d870e7b` now persists bounded classification and producer-raised attention on unpublished candidate versions with database-enforced `authority_granted=false`; genuine live-host production remains open. Publication, lineage persistence, and alias acceptance each require a reviewer identity and are host/PM-driven; the scheduled `knowledge_reconciliation` lane recomputes freshness only and ratifies nothing. No capsule compilation, context budgeting, or orientation service is included. The DoD's full-matrix rerun and knowledge-table rebuild-equivalence criterion is now closed at `1d11c7651e34cc5b1a73fdbbb8b80a55d2184382` (derived-baseline semantics, first-publication anchor, declared wall-clock ordering ceiling); the remaining K3-adjacent `[~]` criteria live under parent E5. |
| 13 | **K4 — Truth resolution and bounded consumers** | **FLAGS-ON BRANCH TRIAL + GUARDED CALLER + BOUNDED PROJECT CORPUS ACCEPTED; PARENT OPEN** | Historical default-off consumer checkpoints remain integrated through `8f0aafa`; guarded disposable-PostgreSQL caller proof remains accepted at `e374d368`; `bb575ab4d05ff22bf07f6d178c3ee4a921aa0beb` adds exact descriptive K4 items to mandatory task composition as current P2 after the independent four-witness P0 floor. Checkpoint `c067f8ba50edc93090526339c70602083d870e7b` makes overview, mission advisory, mandatory task, and mandatory orientation default-ON for the live trial while explicit disable retains the guarded fallback. The `ffe80f9` evaluator measures six shapes from one repository with mechanical unreviewed role classification and a lane-declared non-project-derived P0 floor; `activationEligible` is hard false. **Ceiling:** live host consumption, representative multi-project invalidation proof, quality/provenance/recall/capsule-size/fallback/latency/cost thresholds, activation thresholds, and enabled default-on production proof remain open. |
| 14 | **K5 — Deterministic context compiler and cache economy** | **FLAGS-ON BRANCH TRIAL + PURE CORES + BOUNDED CACHE LIBRARY ACCEPTED; PARENT OPEN** | Pure orientation, frozen `task`, and capped `expansion` compilers plus the descriptive P2 mapper remain accepted through `f2769aa`. Mandatory P0 plus accepted K4 descriptive P2 now have a flag-gated production composition path at `bb575ab4d05ff22bf07f6d178c3ee4a921aa0beb`, enabled in this checkout's branch-level trial, but web/dev has no outbound host adapter and expansion remains unwired. `1c7223ce6323a0b4f677a5ea75f3f90675c65323` adds exact-key bounded L1 LRU/promise dedupe and L2 PostgreSQL storage with byte parity, natural invalidation, semantic migration reapply, authority-first refusal, and corruption/conflict checks. Pure deterministic retention planning is accepted at `3a527e7e2c9d13b94c297b9eb6c2dd71ae9deadc`, and bounded project-scoped PostgreSQL deletion at `6255622b040273b8ce680608e8011e32e665e9e4`. `8f9d5c8bbd524f5a7a6f28a1ad2915154becffed` added cache-input derivation and a bounded candidate reader as libraries. The cache is disposable and now has its production caller: the exact-identity v2 key/store/migration, authority-first `composeMandatoryTaskProjection` consumer with `validateTaskContextOutput` at the L2 boundary, frozen `COMPILED_CONTEXT_JANITOR_POLICY`, and registered `compiled_context_janitor` lane are proven on guarded PostgreSQL (write→L1→L2, authority-outage refusal with warm cache, superseded-run deletion with two active plans retained, idempotent retry). Live Tauri host delivery, expansion integration, representative/default-on measurement and parent acceptance remain open. |
| 15 | **F2 — Curated lifecycle checkpoint** | **BLOCKED BY K4/K5/CACHE + REMAINING AUTHORITY CLOSURE** | Execute in dependency order: close required E3/E4/E5/D production authority prerequisites; wire a genuine K1 producer and bounded incremental indexing for the authorized read-only `my-monorepo`/`routersmartpos`/`fraud-report-system` corpus; prove K2 claim/source-read/Agent/submit; review K3 candidates; measure default-ON K4 consumption; deliver K5 orientation/task/expansion; wire authority-first cache resolution and bounded eviction; then bind genuine H0 controls. Run local tests/build, guarded PostgreSQL, review, and exact-file curation per slice rather than reopening accepted historical ceilings. |
| 16 | **D0 — Website UI preview** | **SEPARATE COLLABORATOR LANE; NOT A HOST GATE** | [`docs/design/mockups/nous-product-workspace.html`](../design/mockups/nous-product-workspace.html) and the current React surface are the visual/contract preview owned by the PM's collaborator. Their rendered-parity and UI acceptance work remains separate; it does not authorize a Node PTY host and does not block starting H0/Tauri. H0 host controls are implemented in the target Tauri/Rust runtime, then the UI can consume the frozen contract. |
| 17 | **H0 — Tauri/Rust local host controls** | **NEXT IMPLEMENTATION; CONTRACT TO FREEZE** | Tauri/Rust is the first production host runtime. It owns one explicitly selected installed Claude Code child process and PTY, while Claude Code retains its model/tool loop, permissions, worktrees, and private session state. The shared adapter contract must cover start, bounded output frames, live input, interrupt/stop, native resume by validated session id, host events, process health, and closed failures. Client input cannot supply an executable, arbitrary command, cwd, environment, provider, model, credential, or raw lifecycle payload. The existing TypeScript contracts and Claude start-intent proof are inputs to this contract; capability values remain false until the Rust host proves them. The website is a UI/contract preview and does not require a Node PTY implementation. Agent SDK and Channels are not H0 transports: neither is needed when Tauri owns the CLI process. H0 remains open until Tauri/Rust PTY behavior, identity mapping, K5 delivery, interrupt, resume, recovery, and security boundaries are tested. |
| 18 | **B1 — Operator-supplied inference credentials (BYOK)** | **CHECKPOINT TWO; NOT STARTED** | Checkpoint two per PRD §6.2, carrying the settled paid model. Scope is one operator-declared endpoint/model/credential-reference used verbatim — never provider or model discovery, ranking, routing, substitution, or failover, all of which stay deleted under P0. Purpose is to give K2 distillation and bounded small-worker decisions a semantic worker they do not have today; both currently fail closed as `unavailable` outside tests. **Blocked by two things, in order:** integrated local desktop acceptance (PRD §6.2), and the unresolved caller-of-record decision — a Nous worker process versus a host adapter that already owns process and credential custody — which determines which DoD B1 criteria bind and must be ratified before any code. No contract, schema, or gate exists. |
| 19 | **D1 — Tauri operator runtime** | **IMPLEMENT WITH H0 AFTER DOCS CHECKPOINT** | Build the desktop runtime and owned Rust PTY under the H0 contract, without a Node-host prerequisite. D0 UI progresses independently; desktop acceptance still requires native control, K5 delivery, recovery, security, and all required lifecycle gates. |
| 20 | **D2 — Harness detector** | **DETECTION CORE HARDENED; NO PRODUCTION CALLER** | Detect installed coding harnesses and bounded capabilities without inference or reading provider, account, credential, or model configuration. The core landed at `eff878f`; `733d668` now contains lookup to absolute supplied PATH entries, defeating Windows working-directory injection, PATHEXT widening outside PATH, prefix/traversal lookalikes, and relative PATH entries. `detectInstalledHarnesses` still has no non-test caller, so the lane remains unwired pending H0 contract freeze. |
| 21 | **P1 — Cross-harness portability** | **AFTER DETECTOR** | Prove one second adapter against the Nous lifecycle/continuity contract. Harness-specific runtime internals stay behind the adapter; the product contract remains vendor-neutral. |
| 22 | **R0 — Release closure** | **BLOCKED BY REQUIRED MVP SURFACES** | Run local-only acceptance, packaging, full static/runtime gates, secrets scan, independent review, and curated current documentation. |
| 23 | **O1 — Retired experiment cleanup / rebrand** | **`[x]` TRACKED-TREE DISPOSITION CLOSED** | The dormant runtime — adapter, shadow evaluation, CLI entrypoint, dedicated record validator/contract, and tests — is deleted and guarded by `legacy-experiment-runtime-removed.test.ts`; the signal extractor was renamed to domain-neutral `lib/tools/signal-lines.ts`. `legacy-experiment-evidence-and-reactivation.test.ts` closes the final two tracked-tree criteria: historical evidence remains untracked runtime history, and whole-tree scanning prevents settings/hooks/config/package/routes/migrations/build surfaces or compatibility emitters from reactivating the runtime or treating old verdicts as authority/PASS. Product, package name, and active project slug are `nous`; the Git remote remains a hosting-location detail. Deliberately retained: historical evidence, deprecated inbound `omni-rewind://` solely for fail-closed parsing, and the local checkout's historical `hermes` directory basename. Machine-global and untracked local settings remain outside repository authority. |

### 8.1 P0 executable capsule order

P0 is deletion-only and serial because the remaining gateway code shares server, route, type, test, config, and UI surfaces:

1. **P0-A — Audit and RED guards:** trace all remaining provider/model/API-key/discovery/routing/inference callers and add deletion guards. Preserve only lifecycle behavior already exercised by the native Claude Code reference flow.
2. **P0-B — Delete gateway runtime:** remove model discovery, provider/account/API-key/model config and status, aliases/lineups/routing/selection, direct inference callers, obsolete routes, UI, tests, and config. Delete rather than rename.
3. **P0-C — Prove LLM-free Nous boundary:** update current docs/governance, run residue scans, focused/full tests, typecheck, build, diff check, and independent review.
4. **P0-D — Unblock native lifecycle:** begin F1 immediately after P0-C; do not wait for Tauri, a CLI detector, or a second coding CLI.

P0 does not design an adapter framework or retain a replacement gateway. Cross-CLI portability is P1 after lifecycle acceptance, Tauri, and the CLI detector.

### 8.2 Ratified implementation lanes and acceptance DAG

The accepted G0/G1.5/G2/F1 foundations retain their bounded proof. The current implementation sequence is:

```text
Published lifecycle/context/cache baseline
  → documentation + H0 contract checkpoint
  ├─→ H0 + D1 Rust host, PTY, trusted bridge, native controls + K5 delivery
  ├─→ D0 collaborator-owned website UI preview/parity
  └─→ remaining authority/workspace, K4 corpus, K5 expansion acceptance
       ↓ converge
  integrated desktop UI/host + lifecycle acceptance
  → integrated desktop convergence and F2/R0 exact-SHA reviewed release checkpoint
  → later BYOK contract/caller decision and second-host portability work
```

The website is not a prerequisite host implementation. It previews UI and
contract behavior while H0/D1 is built directly in Tauri/Rust. H0/D1
implementation starts after the documentation/contract checkpoint. D0 preview
development proceeds independently. Native K5 delivery cannot be a prerequisite
for building the host that must deliver it. Desktop release still requires every
applicable authority, corpus, recovery, security and UI gate. Master-plan **D1**
means the Tauri milestone; DoD **D1** remains the separately numbered
contracts/public-boundary criterion. Neither identifier is renumbered.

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

One real reference-adapter path must compose the existing validated seams rather than introduce another agent runtime:

```text
Nous lifecycle-bound plan
  → bounded, host-verifiable task context
  → selected harness executes with its native runtime
  → generation/lease/dependency-fenced submit_result
  → immutable lifecycle event
  → one-shot projection/evidence/checkpoint/resume workers
  → bounded continuation delivery and current-state revalidation
```

The adapter hosts the selected harness and returns a bounded receipt; the harness retains its model loop, tools, permissions, and private session state. Nous validates/registers/fences results and projects durable lifecycle state. Claude Code proved this path first through Agent/Workflow and SessionStart, but those are adapter-specific mechanisms rather than the product contract. No lane may add a second Nous-owned model/tool loop.

This gate's disposition is already recorded: the former task-capsule builder and its deleted Graphify assembler had no production dispatch caller, so the G1-exit default removed them; no `task-capsule` module exists at `8117e23`. Do not restore either deleted builder or add an equivalent replacement. A future task-context contract may fold digest/scope/dependency checks into result admission only when a real host proof supplies a host-produced capsule identity that Nous can independently verify; Nous must never invent and self-validate that identity. The distinct `buildGraphifyCapsuleHints` projection remains live, structure-only, and guarded; it is not the deleted assembler.

Hook mapping/ingest may be tested, but `.claude/settings*.json` activation remains an explicit operator gate. Dormant ownership/executor/legacy memory hooks remain inactive or are removed if caller audit finds no justified role.

G1 acceptance climbs the full DoD ladder: Contract → RED → GREEN → regression/static gates → adversarial review → integrated production seams → fresh isolated persistence → one genuine host-produced receipt → recovery/replay → curated checkpoint. No provider/model selection belongs to Nous.

#### Integrated isolated PostgreSQL barrier

All migrations and integrated behavior run only through the guarded fresh local acceptance cluster and distinct acceptance URL; developer/worker/production databases are never reused. Projection rebuild must equal incremental state; retry, restart, stale generation, rollback, and unavailable dependencies fail closed. No GitHub Actions or Docker acceptance path is introduced. No post-G2 lifecycle/knowledge lane is accepted before G1.5, G2, and the required native-host gate are green.

#### Orphan disposition register

- Former `task-capsule.ts` builder and Graphify assembler: deleted after caller audit found no production admission path, and **still absent** — no `task-capsule` or capsule-builder module exists anywhere under `architecture/src`. A distinct pure `compileTaskContext` compiler now exists, but no production resolver/caller/delivery may restore or emulate the deleted self-minting builder. `buildGraphifyCapsuleHints` remains independently live and structure-only. Any future task-context contract requires a real host-produced identity and a new RED-first gate; Nous must never invent and self-validate that identity.
- dormant ownership projection: keep inactive pending caller audit.
- generic legacy `tasks` table: the control-room surface has already been removed/redesigned independently; caller audit and forward-only schema deletion remain a standalone pre-release cleanup lane.

#### Post-G2 evidence lanes (E1–E5)

1. **E1 — artifact identity, deduplication, repeat runs, supersession, correction, and retention:** checkpoint `eb0430d` adds distinct bounded correction lineage on top of the reviewed slices through `3f7349e`: raw-byte SHA-256 + exact-size identity, project-scoped event integrity, canonical-pointer version lineage, separate operation/run receipt identity, and reference-safe tombstone/retention closure via `2026-08-27_artifact_retention_closure.sql`. Guarded PostgreSQL verification at that checkpoint applied all 29 then-current migrations with schema readback and passed the correction suite 1/1; the earlier aggregate 9/9-suite proof predates later migrations, and the tree now carries 42 migrations, so that readback is itself historical. Parent E1 remains open until the current aggregate E1 PostgreSQL matrix is rerun against the current migration set and reviewed; no partial suite promotes the parent lane. Detail: [`docs/architecture/NOUS_EVIDENCE_SPEC.md`](../architecture/NOUS_EVIDENCE_SPEC.md).
2. **E2 — claim anchors and granular drift:** frozen CommonMark/JSON Pointer/JCS-when-valid/native-symbol selectors, context digest, fail-closed ambiguity, parser-version revalidation. Detail: [`docs/architecture/NOUS_EVIDENCE_SPEC.md`](../architecture/NOUS_EVIDENCE_SPEC.md).
3. **E3 — evidence authority:** producer/proposer/inspector/reviewer/promoter/evaluator separation and Tier A/B/C admission. The pure admission/closure gate is integrated at `08251ed` (`admitEvidence`, `closeCriterion`, frozen role/tier/verdict vocabularies) with focused tests. `admitEvidence` is no longer logic-only: `architecture/src/lib/persistence/artifact-evidence-binding.ts` calls it from production and `persistEvidenceAdmissionReceipt` durably writes `authority_tier`/`anchor_outcome` into `evidence_admission_receipts` (migration `2026-09-01_evidence_binding_admission.sql`). That path is **wired but unreachable**, because its only caller is `promoteVerifiedArtifact`, which still has no non-test caller. `closeCriterion` remains genuinely unwired with zero non-test importers. Parent E3 remains open for a reachable promoter caller, correction lineage, and idempotency proof through that caller. Detail: [`docs/architecture/NOUS_EVIDENCE_SPEC.md`](../architecture/NOUS_EVIDENCE_SPEC.md).
4. **E4 — confidentiality/disclosure:** checkpoint `6136f82` integrates four bounded ingestion behaviors (distinct from `artifactClass`), metadata bounds, allowlist destruction verdicts, and deterministic sanitizer-receipt derivation with focused tests. `admitIngestion` and `deriveSanitizerReceipt` are called from production in `artifact-evidence-binding.ts` and their verdicts persist to `evidence_admission_receipts`; like E3 that path is wired but unreachable until `promoteVerifiedArtifact` gains a non-test caller. Metadata-default access, execution of prohibited-body destruction, and digest-only stable-MVP browser evidence remain open. Detail: [`docs/architecture/NOUS_EVIDENCE_SPEC.md`](../architecture/NOUS_EVIDENCE_SPEC.md).
5. **E5 — dependency graph/blast radius:** checkpoint `aaf92f4` adds bounded numeric keyset continuation with validated cursors and explicit truncation to the reviewed slices through `a69547e` (traversal and quarantine landed at `ded2026`; the settled xid8 watermark extended to the milestone and lifecycle lanes at `a69547e`). Together they provide deterministic bounded traversal, poison-event quarantine, atomic dead-letter/cursor persistence, xid8 settled-watermark protection against out-of-commit-order `BIGSERIAL` visibility, resumable metadata-only dead-letter recall, and truthful degraded/halted CLI reporting. Restart-safe unknown-predecessor halt escalation is integrated at `0a0c0857`. The pure dependency-aggregate pre-image/digest core is reviewed and pushed at `f129da9f63d1f43e1c128b3dc347e64252de9689`: it sorts bounded validity edges, includes parser/selector/runner/inspector/sanitizer/contract versions, excludes inverse `referenced_by`, and fails closed on malformed/duplicate/sparse/uncloneable input. It has no persistence or reconciliation caller yet, and no non-test module imports it. Resumable `invalidation_pending` is implemented and proven at `9299bbcfef72b333416621f193063ed8760c48e9` over migration 43: guarded PostgreSQL shows a chain deeper than one pass budget converging instead of pinning the cursor, a single wide node never exceeding its declared budget, and an over-budget radius converging over the permissive dependent ids ingest admits. That checkpoint also closed a fail-stuck wedge in which a `decision`-kind dependent carrying a charset-permissive id was pushed into the frontier, violated the strict `decision_id` CHECK, rolled the pass back, and pinned the cursor with no dead letter and no halt escalation; expansion is now gated at the discovery site while the edge is still marked stale, and the strict CHECK is retained as the durable proof of that asymmetry. **Next actions:** wire the aggregate to bounded edge reconciliation; ratify and implement dead-letter retention; define reviewer-owned tool-defect publication and disposition mapping. Parent E5 stays `[~]` until those paths and current guarded acceptance are green. Detail: [`docs/architecture/NOUS_EVIDENCE_SPEC.md`](../architecture/NOUS_EVIDENCE_SPEC.md).

E1 establishes body/identity primitives before E2–E4 promotion. E3 requires E1/E2 inspection contracts. E5 consumes the stable identities from E1–E4 and the decision lane. Independent fixtures may be developed in parallel, but publication/invalidation acceptance follows those dependencies.

#### Post-G2 knowledge and decision lanes (K1–K4 & D)

- **K1 eligibility/jobs — integrated seam, upstream producer open:** deterministic accepted-source eligibility, stable project/evidence/digest/class job identity, source recheck, bounded cursor/lease, and settled quarantine landed through `bd224a0`. The `knowledge` lifecycle lane consumes eligible events emitted inside `promoteVerifiedArtifact`; that emission seam is integrated production code, but `promoteVerifiedArtifact` has no non-test caller, so every eligible event observed so far was produced by an acceptance suite. Parent K1 stays open until a genuine upstream promotion caller is wired and reviewed. Ineligible input creates no host dispatch.
- **K2 semantic capsule/review — production MCP bridge integrated, genuine current-session proof open:** the frozen capsule builder, result validator, and durable capsule identity (`2d6e40e`) now have a project-local production caller. `knowledge_dispatch.claim` derives the trusted project and MCP holder server-side, leases one eligible K1 job, and records the exact K2 capsule before returning a bounded handoff; `submit` restores only the exact persisted capsule/current lease fence and validates the bounded result inside one transaction. Guarded PostgreSQL fresh-applied all 44 migrations and passed 2/2 claim/submit plus stale/cross-project tests with zero skips. Exact startup grants are configured, but restart/discovery and one genuine Claude-owned source-read/Agent/submit receipt remain open. Nous still performs no inference or Agent/model/tool execution.
- **K3 canonical lifecycle/invalidation — accepted base plus durable producer-attention admission:** stable scoped identity, exact duplicate/alias/related/conflict/new classification, reviewed publication, exact current-version resolution, append-only lineage, database-enforced alias ambiguity refusal, durable four-facet freshness, and E5 propagation remain accepted at their recorded checkpoints. The new dispatch submit transaction derives context/key/label without accepting producer scope, admits unpublished immutable candidate versions, persists bounded classification and `discussion_required`/`review_required`/`approval_requested` attention receipts, and structurally fixes `authority_granted=false`. It completes K1 only after all writes and never publishes, ratifies, accepts an alias, or retires lineage; guarded PostgreSQL proves the candidate/receipt/zero-publication boundary. Rebuild equivalence remains proven at `1d11c7651e34cc5b1a73fdbbb8b80a55d2184382`. Genuine live-host production, E5 aggregate wiring, version invalidation, and the wall-clock publication-order ceiling remain open. Detail: [`docs/architecture/NOUS_KNOWLEDGE_AND_DECISIONS_SPEC.md`](../architecture/NOUS_KNOWLEDGE_AND_DECISIONS_SPEC.md).
- **K4 resolver/consumers — default-ON at `c067f8ba50edc93090526339c70602083d870e7b` and pilot-proven enabled:** `resolveCurrentKnowledge`, bounded truth/overview projection, monotone mission advisory, SessionStart aggregate delivery, production overview caller, and exact descriptive K4→P2 task composition are integrated. A scoped run used synthetic semantic fixtures through real production persistence/callers and enabled the overview, mission-advisory, and mandatory-task flags only in child processes against `127.0.0.1:55433/nous_acceptance`: all 42 migrations applied; overview 6/6 and mandatory-context authority 13/13 passed with zero skips. Descriptive exact knowledge entered P2 while four P0 witnesses remained; governed normative knowledge degraded; foreign-project knowledge was excluded; repeated reads were deterministic and read-only. The exact-HEAD Hermes pointer-metadata pilot at `7a99e0fd05a2ad30243153d2e92ac867cfe86c02` then considered 20 historical eligible pointers: 0/20 overlapped Git HEAD, all 20 degraded because they were runtime/untracked, real composition produced P0=4 and P2=0, invoked K4 without projecting an overview, and kept `activationEligible=false`; its 1,060-byte/character/token-ceiling digest was `b87ddf37d01b242b6d1435e90eb801a30871427359f2d58bf01b539eeb3130b7`, while cost remained unmeasured. These runs prove mechanics and honest absence, not learned Hermes semantics. The controls now default ON in code under PM direction for the live trial; that is not parent activation acceptance, which stays open. **Next actions:** run genuine production flow over the authorized read-only `my-monorepo`, `routersmartpos`, and `fraud-report-system` corpus; measure quality/provenance/recall/capsule-size/fallback/latency/cost; fix observed defects.
- **D — decision authority:** checkpoints `ffef3b4`, `276f983`, `649e759`, and `fbafcc8` integrate Tier/clearance eligibility, authority-transition planning, and premise-change invalidation as intent-producing logic. Durable append-only Tier A/B/C lineage, typed premise persistence, explicit conflict/supersession/revocation, the short atomic transaction, and E5 invalidation-root wiring remain open. Detail: [`docs/architecture/NOUS_KNOWLEDGE_AND_DECISIONS_SPEC.md`](../architecture/NOUS_KNOWLEDGE_AND_DECISIONS_SPEC.md).

K1 → K2 → K3 → K4 is serial at acceptance boundaries. E1–E4 supply trusted source/evidence contracts to K1/K2; D and E5 must be available before K3 current publication; K4 builds on the accepted K3 resolver. K3's committed ceiling is what K4 may consume — it does not license generic launch/input/resume/cancel claims, automatic alias or lineage ratification, or any representative-corpus/default-on assertion.

#### Workspace, compiler, and cache lanes (W, K5, CACHE)

- **W — lazy workspace/runtime:** checkpoint `5633c45` integrates bootstrap that creates only `README.md`/`INDEX.md`, removes eager empty scaffolding, and preserves existing canonical documents. `32c9d0d` bound the evidence publication/recovery workers into the lifecycle lanes and `c74412e` added digest-addressed durable staging so recovery can republish a crashed body from a stage it owns rather than only from caller-held bytes. `publishEvidenceBatch` still has no non-test producer, so the scheduled lanes finalize, defer, or reclaim rather than originate publications. Full W remains open for all lane-owned lazy paths, end-to-end prepare/admit/publish/finalize under a real producer, and two-project isolation. Detail: [`docs/architecture/NOUS_MULTI_PROJECT_CONTINUITY.md`](../architecture/NOUS_MULTI_PROJECT_CONTINUITY.md).
- **K5 — context compiler:** `0288fa97325924804aad4be546990b8ca130e716` accepts the orientation-only pure core. `9de8a10ce05f338a1ca5ac31f04f108cbce35d40` accepts the pure `knowledge_overview/v2` → `context_orientation_record_mapping/v2` mapper: it carries only exact descriptive P2 metadata, keeps governed normative input degraded/anonymous, and cannot satisfy mandatory P0. `f2769aa27e0d0764e6251d1f5a87e800bbf6a6d7` accepts the pure frozen `task` compiler (`compileTaskContext`), a synthetic contract-derived corpus evaluator that measures it, and the pure capped `expansion` compiler (`compileExpansionContext`). `bb575ab4d05ff22bf07f6d178c3ee4a921aa0beb` connects mandatory P0 and accepted descriptive P2 to the production composer and revalidated v2 start intent; checkpoint `c067f8ba50edc93090526339c70602083d870e7b` makes that path default-ON with explicit disable retained. Tauri has not yet consumed the intent, expansion remains unwired, and native/representative parent acceptance remains open. The authority-first v2 cache and bounded janitor are production-wired at `a27275f` and covered by guarded PostgreSQL proof. Detail: [`docs/architecture/NOUS_CONTEXT_AND_CACHE_SPEC.md`](../architecture/NOUS_CONTEXT_AND_CACHE_SPEC.md).
- **CACHE — compiled context:** `1c7223ce6323a0b4f677a5ea75f3f90675c65323` integrates bounded L1 process LRU/promise dedupe and L2 PostgreSQL content-addressed storage with idempotent insertion, corruption checks, generation/version misses, byte parity, and guarded acceptance. `3a527e7e2c9d13b94c297b9eb6c2dd71ae9deadc` adds a pure deterministic project-scoped retention planner; `6255622b040273b8ce680608e8011e32e665e9e4` adds the bounded parameterized PostgreSQL delete executor with real project-isolation and idempotent-retry proof. These library-only ceilings are superseded by `a27275f`: canonical submission identity feeds the task composer, cache-input derivation and candidate reading have production callers, and `COMPILED_CONTEXT_JANITOR_POLICY` supplies the bounded registered janitor. The v2 key covers capsule/dependency identity and the full candidate manifest before selection; authority is resolved before every hit. **Next actions:** consume those exact bytes through the Tauri host and complete representative parent acceptance, not rebuild the cache/janitor. No Redis/filesystem payload/model tokenizer. Detail: [`docs/architecture/NOUS_CONTEXT_AND_CACHE_SPEC.md`](../architecture/NOUS_CONTEXT_AND_CACHE_SPEC.md).
- **SEARCH — bounded defaults extracted; adaptivity not built.** `beee04a` lifted the retrieval, tokenization, morphology, snippet-sizing, and index-traversal constants out of `search.ts`, `code-index.ts`, and `md-index.ts` into frozen `search-config.ts` objects with named types. This is **foundation only**: the values are the same fixed defaults, now declared in one reviewable place instead of scattered as literals. Nothing adapts them at runtime, no profile or caller tunes them, and no measurement selects between them. Adaptive search remains unbuilt and unscheduled; the extraction does not license a claim that search is project-aware or self-tuning.

W publication acceptance depends on its real producer and recovery/isolation proof. Task composition/cache already resolve current authority before use; native Tauri delivery and expansion remain separate K5 work. The production cache and janitor do not wait for host construction, nor does host construction wait for native delivery proof. All paths converge at integrated desktop acceptance.

#### Future local/open-core and hosted boundary

This remains post-stability planning, not a current repository or license split:

- The local product remains fully useful without an account and owns lifecycle authority, local harness execution/adapters, deterministic context, evidence identity, and private project data.
- A future paid/hosted tier may add bounded derived synchronization, collaboration, fleet visibility, policy reporting, or management over pointers, hashes, receipts, and projections.
- Hosted services never become lifecycle authority, host-permission enforcement, a provider/model gateway, or the default recipient of raw source, prompts, transcripts, stdout/stderr, credentials, tokens, or secrets.
- Before any split, add a machine-checked one-way dependency/separability gate. Package/workspace layout, license text, CLA or DCO, trademark policy, and publication repository are separate explicit gates; no choice is ratified today.

#### Orchestration workspace, local harnesses, and explicit deferrals

The website is a UI/reference preview owned by the collaborator lane. Tauri/Rust is the first process-owning H0 implementation. Desktop IPC connects to Rust process transport; the existing TypeScript services own lifecycle admission/context and PostgreSQL remains sole authority. Hosting a CLI does not duplicate its model/tool loop. Raw PTY display/input is transient and separate from durable bounded lifecycle events. No Node PTY implementation is required.

`continue` means continue the work, not copy an entire previous session. While a process is live, the adapter may relay input over its active channel. After it stops, native harness resume is optional; otherwise Nous starts a new run from bounded current goals, decisions, task state, evidence pointers, checkpoint, and next action. Private in-memory state and full transcripts are neither required nor ingested.

Before wiring workspace controls, run an early task-surface authority gate:
- Lifecycle tasks come only from the trusted project-scoped lifecycle projection.
- `browser_tasks` is a separately labelled optional browser-adapter queue only if its live caller survives audit; it never appears eligible as lifecycle work.
- Every task, evidence, and activity read must validate trusted session binding and `project_id`.
- Process-global project switching authority is prohibited and replaced by trusted per-session binding.
- Failed lifecycle state is terminal.
- Stale browser rows require explicit retention/disposition and cannot resurrect after terminal state.
- The generic legacy `tasks` schema/table requires caller audit and deletion.
- Named project/domain data is allowed only in explicitly named fixtures/corpora, never generic UI/runtime defaults.

H0/Tauri is scheduled by the current desktop decision, not deferred behind a website host. The general CLI detector and second adapter follow their named integration gates. Optional judges, embeddings/vector stores, whole-artifact semantic deduplication, generic multi-tenant RBAC and distributed infrastructure remain deferred. The authorized corpus is read-only test material, never a runtime default; structural indexing does not close semantic measurement. Retired-experiment code remains deleted and cannot be reactivated.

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
- coding-CLI-produced knowledge candidates carry adapter/protocol/capsule/result-contract identities; provider, account, API-key, model, and prompt-routing identities are forbidden knowledge fields; confidence is metadata only;
- discovery input classes are `stated | assumed | inferred | unknown | proposed_decision` and deterministically map to `explicit_fact | inference | unknown`; `proposed_decision` maps to `unknown` + `decision_required`, never a ratified decision;
- at most 64 deltas per checkpoint, 1,000 UTF-8 bytes per normalized statement, 32 dependencies per delta, and 64 KiB for the complete validated checkpoint;
- forbidden durable knowledge fields/values include raw prompt, transcript, source body/quote, coding-CLI request/raw response, internal model/provider/account/API-key metadata, stdout, stderr, secret, credential, token, broad machine path, or current-PASS claim. The Claude `SessionStart` mapping stopped persisting optional `model` and raw `cwd` at `c296e20`, retaining source plus optional `permissionMode`; `cwd` remains a transient hook input used only to resolve and hash changed paths. Remaining H0 transport work must hold that boundary for every new durable field;
- no knowledge payload is stored in `memory_records`, `lifecycle_projection_state`, or dormant `decision_candidates`; K3 must use a separate bounded projection/history without generic raw `content` columns.

### 9.3 First-release source and inference boundaries

- K1 eligibility, outside this sprint, begins only with current project-bound canonical evidence classes for accepted discovery checkpoints, PRD/requirement, architecture, schema/API contract, and ratified decision records. Live source bodies and Graphify output are not free-form semantic evidence; Graphify remains a digest-bound structural hint. Each class needs an explicit event and source recheck before a coding-CLI capsule may be dispatched.
- K2 first reuses the accepted reference-adapter flow: one frozen bounded capsule goes through the selected harness's native execution mechanism, and one bounded structured result returns through `submit_result`. Nous defines no model/tool runner and no provider, account, API-key, model, alias, lineup, routing, refusal, or model-retry policy. Timeout, cancellation, capsule identity, result bounds, and deterministic validation remain adapter/lifecycle concerns.
- Semantic candidate production is host-owned work; review is rendered through justified authority/evidence boundaries and a lifecycle skill procedure. Publication mutation remains a trusted PM/host lifecycle transition — K3's reviewer-gated publication, lineage, and alias acceptance are exactly that transition and are correctly without an automatic caller. The current 13-contract MCP catalog is audited under [`NOUS_MULTI_PROJECT_CONTINUITY.md`](../architecture/NOUS_MULTI_PROJECT_CONTINUITY.md) §8 and may shrink; no knowledge work may preserve or add a **public facade** without a live caller and acceptance. That live-caller test governs public MCP contracts and modes; it is not a mandate to delete internal reviewer-gated persistence that no scheduled worker may lawfully invoke. A second coding-CLI adapter is deferred until after lifecycle acceptance, Tauri, and the CLI detector.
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
- zero new hooks/settings activation, schedulers, persistent services, retired-experiment reactivation, semantic routing, merge, force-push, deploy, Docker, or GitHub Actions occurs; reviewed green slices are committed and pushed only to the working integration branch under §10.1.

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

- Absence of K1–K4 code was expected post-MVP state at L0 ratification, not a stable-baseline regression. That premise is now superseded by delivery: K1, K2, and K3 have integrated slices through `4260cfd` and K4 is in progress. The rule it encoded still stands — a missing knowledge lane is never a regression against the stable baseline, and no knowledge lane may be counted toward stable-release acceptance.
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
- Coding-CLI output, memory, Graphify, retired-experiment verdicts, confidence, and old PASS evidence cannot close acceptance.
- Nous never spawns Agent/Workflow or owns a model loop. The host produces dispatch receipts; Nous validates, registers, fences, ingests, and projects them.
- Project/domain/provider identities never appear as generic runtime or UI defaults. Trusted registration supplies project scope; fixed security invariants remain explicit and tested rather than configurable caller input.
- No GitHub Actions or Docker acceptance path.
- Never run `omni init`.
- `.claude/settings*.json` is user-owned and requires explicit activation instruction.
- Reviewed green slices are committed and pushed only to the PM-authorized working branch and scope. The current documentation wave uses `docs/tauri-host-direction` from the published `main` baseline; no force push or implicit main merge. Exclude local settings, secrets, runtime data, scratch, and collaborator-owned changes.
- No merge to `main`, force-push, deploy, persistent service, scheduler activation, or high-risk automation without explicit authorization.
- Never copy or install `node_modules` in isolated worktrees.
- Stage commits by reviewed file/hunk; never `git add -A`.
- Apply kits, worktrees, raw probes, and intermediate reports do not enter Git.

### 10.1 Mandatory checkpoint-wave execution

**Fan-out base rule:** use the full pushed baseline SHA and the explicitly assigned working branch verified from Git; never infer them from historical branch names, prose, a dirty working tree, or a recovery ledger that may lag the branch head. Product source must not remain uncommitted between waves; reviewed green slices are committed and pushed promptly so independent lanes can consume them. Push to the working branch is a durability checkpoint, not merge, release, deployment, or acceptance.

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
- After compaction, read Git status/log, this plan, and current evidence before dispatching. Any `.superpowers/sdd/progress.md` ledger is untracked local recovery metadata — `.superpowers/` is gitignored and no ledger exists in this tree — so it is never project authority or PASS proof, and its absence blocks nothing.

#### Incremental verification receipts

An accepted checkpoint is the exact 40-character pushed SHA plus accepted evidence and explicit ceilings. Later work compares `acceptedBase..candidateHead`. Prior proof carries forward only when the delta does not intersect that proof's bounded coverage closure; unknown, dynamic, or unbounded impact fails closed to the broader gate.

Each accepted slice records `baseSha`, `headSha`, exact changed paths, verification tier, suites/counts, guarded PostgreSQL evidence when required, security audit when required, independent review verdict, ceiling, `coverageClosure`, and `invalidatedBy`. Migration counts, task labels, recovery ledgers, and agent prose are not checkpoint authority.

- Pure local implementation: focused tests plus directly affected importers.
- Exported/shared seam: transitive consumers plus typecheck.
- Shared DTO, route, event vocabulary, or central contract: full relevant tests plus typecheck/build.
- Migration, SQL authority, cursor/watermark, or PostgreSQL-client semantics: guarded disposable PostgreSQL with applied-schema verification; migration order/rename runs the full registered PostgreSQL set.
- Authority, security, redaction, retention, durable sink, hook, or project isolation: full suite, security audit, and adversarial review.
- Package lock, external tool pin, test harness/glob, tsconfig/compiler, or acceptance harness: no carry-forward; run convergence gates.

Parallel capsules run only their focused boundary closure against the accepted base and already-integrated deltas. Fan-in remains serial and semantic. Each wave runs one final convergence pass — full tests, guarded PostgreSQL when invalidated, security audit, typecheck, build, and diff check — instead of restarting every historical proof for every capsule. Every reviewed green integration is committed and pushed immediately to become the next immutable base.

#### Execution control and compact recovery

- Latest explicit user correction/ratification controls direction and authorization. This plan controls lane order, dependencies, frozen contracts, and declared ceilings. Live repository bytes, Git ancestry, current tests, and guarded runtime proof determine implementation truth. The recovery ledger records only the current execution position. Subagent messages, task UI state, memory, Graphify, and scratch cannot promote status.
- Status is one of `open`, `blocked-preparation`, `implemented`, `reviewed`, `integrated`, `accepted`, `operator-gated`, or `released`. Partial work is a named sub-slice; it never promotes its parent lane implicitly.
- Retain only evidence required by this plan or a frozen contract: commit and scope, exact verification summary, independent review verdict and ceiling, guarded PostgreSQL proof for persistence, genuine-host proof for host claims, and required digest/byte-size identity. Review diffs, duplicated reports, raw command output, raw prompts/transcripts, temporary databases, tree dumps, probes, and failed attempts are disposable after their bounded receipt is extracted.
- After compaction, read this plan, `git status --short`, `git log -1 --oneline` plus remote divergence, any untracked local `.superpowers/sdd/progress.md` if one exists, and only the evidence pointers it names. Before dispatch, downgrade any claim contradicted by Git or current evidence.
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
- [~] W/E1 reviewed workspace/artifact slices; bounded lifecycle workspace projection is integrated at `e9fcc0b`, distinct correction lineage at `eb0430d`, publication/recovery worker binding at `32c9d0d`, and durable staged recovery at `c74412e`, while an originating publication producer and current aggregate E1 PostgreSQL acceptance remain open
- [~] O0 bounded orientation delivery; full context compiler remains open
- [~] D0 orchestration workspace base and adaptive modes integrated at `381da04`, extended by the operator workspace/rail frontend chain (`f753b7c`, `3cf2233`, `15a2757`, `ec43381`) and trusted project-scoped lifecycle recent work at `1f7a8c2`; Work no longer treats the optional browser-task queue as lifecycle authority. The approved `docs/design/mockups/nous-product-workspace.html` parity target, local harness controls, CDP interaction, and website acceptance remain open
- [~] E5 traversal/quarantine/watermark plus keyset recall are integrated; pure dependency aggregate derivation is accepted at `f129da9f63d1f43e1c128b3dc347e64252de9689`. Next: persistence/caller integration, resumable `invalidation_pending`, ratified dead-letter retention, and reviewer-owned tool-defect invalidation
- [ ] E1 parent closure (current aggregate guarded PostgreSQL acceptance and review remain)
- [~] E2 claim-anchor implementation integrated; broader evidence-authority acceptance remains open under E3/E4
- [~] E3 admission/closure gate integrated at `08251ed` as logic only, with no production caller or acceptance registration; promoter transaction, persistence, correction-lineage handoff, and idempotency remain open
- [~] E4 ingestion admission and sanitizer derivation integrated at `6136f82` as logic only; production caller, persistence, metadata-default access, destruction execution, and digest-only browser evidence remain open
- [~] D tier/clearance eligibility, authority transitions, and premise-change invalidation integrated through `fbafcc8` as intent-producing logic only; durable lineage/premise persistence, atomic transaction, and E5 invalidation-root wiring remain open
- [ ] E5 parent closure (integrated traversal/quarantine/watermark slice does not close remaining criteria)
- [~] K1 eligibility/jobs integrated at `bd224a0` with the `knowledge` lane live in `lifecycle-worker` and the eligible-event seam wired inside `promoteVerifiedArtifact`; `accepted-checkpoint-producer.ts` calls that helper, but its runtime entrypoint has not been established by the current source audit; upstream reachability and parent acceptance remain open
- [~] K2 capsule core now has a production project-local `knowledge_dispatch` claim/submit caller with exact server-owned project/holder scope, durable capsule handoff, restore fencing, and one-transaction result validation. Guarded PostgreSQL fresh-applied 44 migrations and passed 2/2 with zero skips. Exact startup grants are configured; restart/discovery and one genuine Claude-owned source-read/Agent/submit receipt remain open, so parent K2 remains `[~]`
- [~] K3 canonical knowledge lifecycle remains accepted at `4260cfd`, with rebuild equivalence at `1d11c7651e34cc5b1a73fdbbb8b80a55d2184382`. The production dispatch transaction now persists unpublished candidates plus bounded classification and producer attention with database-enforced false authority, and guarded PostgreSQL proves zero publication. Remaining: genuine live-host production, E5 aggregate wiring, parser/runner/inspector/sanitizer version invalidation, and the declared wall-clock ordering ceiling
- [~] K4 resolver/consumers — checkpoint `c067f8ba50edc93090526339c70602083d870e7b` makes overview, mission advisory, mandatory task, and mandatory orientation default-ON with explicit disable retained. Historical synthetic and exact-HEAD Hermes pilots retain their recorded ceilings; `activationEligible=false` is historical evaluator output, not current runtime state. Next: run the authorized read-only `my-monorepo`, `routersmartpos`, and `fraud-report-system` corpus through genuine K1/K2/K3 production paths, measure quality/provenance/recall/capsule-size/fallback/latency/cost, fix observed defects, and deliver the resulting K4 context to the active host
- [~] K5 deterministic context compiler — pure orientation/task/expansion cores and descriptive P2 mapper are integrated. Canonical host resolution preserves validated task-context identity; server-owned default-ON composition combines mandatory P0 with accepted exact descriptive P2 and reaches a revalidated metadata-only v2 start intent, while malformed/cross-project authority refuses. Genuine Tauri host delivery, expansion consumption and representative acceptance remain open; the authority-first production cache and bounded janitor are wired at `a27275f`. Do not restore the deleted builder or let a caller mint authority
- [~] CACHE compiled-context cache — bounded exact-key L1/L2 library, migration, byte parity/invalidation/corruption proof, and guarded PostgreSQL acceptance are integrated at `1c7223ce6323a0b4f677a5ea75f3f90675c65323`; pure retention planning is accepted at `3a527e7e2c9d13b94c297b9eb6c2dd71ae9deadc` and bounded project-scoped deletion at `6255622b040273b8ce680608e8011e32e665e9e4`. the pure bounded candidate reader and cache-input derivation are added at `8f9d5c8bbd524f5a7a6f28a1ad2915154becffed` with zero non-test importers. Next: authoritative binding generation and limits/compiler/renderer profile, a production caller for that reader, authority-first production cache resolution, and measured janitor policy/registration
- [~] D8 Graphify acceptance closure. Exact `@sentropic/graphify@0.17.1` pin (`beaf891`), deterministic pre-truncation communities, bounded truthful membership metadata/drill-down, render-stable relation-carrying breadcrumbs, and notes crash/count/link fixes (`b04f9e5`) are integrated and independently accepted. Graphify remains non-authoritative; capsule hint consumption and native/integrated acceptance remain open
- [ ] D0 collaborator-owned UI preview/parity, followed by integration acceptance in Tauri; not a Node-host prerequisite
- [~] H0 prerequisites integrated at `c296e20` (strict supplied-`runId` validation; `SessionStart` payload free of raw `cwd`/`model`), extended by the bounded Claude adapter proof `f4313a2` and bounded inbound host-event persistence `3536fe9`; the adapter declares only `start` and no adapter is bound in `server.ts`, so generic launch/input/resume/cancel transport, parent-child run persistence, and bounded activity remain open
- [ ] D1 Tauri/Rust first process-owning host implementation with H0; docs checkpoint precedes code and desktop release follows native/UI acceptance
- [~] D2 harness capability detector core integrated at `eff878f` and PATH containment hardened at `733d668`; `detectInstalledHarnesses` has no production caller, so the lane is unwired
- [ ] P1 second harness adapter
- [ ] R0 release closure

`[x]` means the named lane/ceiling is accepted, `[~]` means an integrated partial slice with explicit remaining work, and `[ ]` means open. A slice that was independently reviewed and accepted at its own recorded ceiling still carries `[~]` while its parent lane has any unchecked Definition-of-Done criterion: independent acceptance of a bounded slice is not parent closure. K3 is the accepted-ceiling example. K4 is an integrated `[~]` lane through historical consumer checkpoints, guarded disposable-PostgreSQL proof, exact descriptive P2 task consumption, and default-ON activation at `c067f8ba50edc93090526339c70602083d870e7b`; genuine host delivery, authorized multi-project corpus measurement, and remaining parent criteria still prevent closure. Wave detail, when a wave is running, lives in the untracked local `.superpowers/sdd/` tree (`waves/<full-base-sha>/wave.md` for capsule paths, RED/GREEN/integration checks, review state, commit, evidence pointer, and next action; `progress.md` as the compact snapshot). That tree is gitignored and currently absent, so this tracked checklist is the authority and nothing depends on the ledger existing. The orchestration workspace may project these statuses but never define them.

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
