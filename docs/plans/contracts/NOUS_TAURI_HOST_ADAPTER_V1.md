# Nous Tauri Host Adapter Contract V1

- **Contract:** `nous_local_host/v1`
- **Status:** Implementation baseline approved in direction on 2026-09-09; runtime and native acceptance are NOT implemented by this document.
- **Owner:** H0 Tauri/Rust local host adapter.
- **Consumers:** Desktop IPC commands, Rust PTY manager, contract fixtures, and the existing TypeScript lifecycle/context boundary. Website fixtures preview the same operations without launching a process.
- **Plan:** [NOUS_MASTER_PLAN.md](../NOUS_MASTER_PLAN.md), active desktop-host sequence.
- **Reuse decision:** migrate the existing canonical host-control identity/admission into a process-owning adapter; retain the TypeScript compiler, PostgreSQL authority, and frozen Claude hook/event V1. Do not build a Node PTY host or rewrite lifecycle policy in Rust.
- **Lifetime/retirement:** transport handles and buffers live only for an owned desktop process; remove them after exit/cleanup. Retain only admitted metadata receipts. A successor protocol must pass parity/migration tests before replacing this one.

## 1. Product and authority boundary

The website is the collaborator-owned UI/reference preview. The first production
host implementation is Tauri/Rust. Tauri presents the React interface and Rust
owns the installed coding CLI child process and PTY. Claude Code is the first
adapter, not a mandatory dependency of the host-neutral lifecycle core.

```text
Desktop React UI
  -> window-scoped Tauri IPC
  -> Rust host adapter (ownership, PTY, control transport)
  -> installed Claude Code CLI (model/tool loop, permissions, private sessions)

Rust host adapter
  <-> authenticated local TypeScript lifecycle/context bridge
  <-> existing PostgreSQL authority (accessed by TypeScript only)

CLI hooks / trusted result adapter
  -> existing bounded Nous event/result admission
  -> lifecycle projections, evidence, context and continuity
```

The TypeScript bridge integration is H0 work, not an existing exported launch
API. Reuse `HostControlIdentity`, canonical execution resolution,
`composeMandatoryTaskProjection`, and start-intent validation rather than
inventing authoritative Rust-side task records. Existing HTTP routes remain
fail-closed until an explicitly implemented bridge is verified. This decision
does not remove the TypeScript services or require a Rust database migration.

Owning the CLI process does not authorize a second Agent/Workflow loop, provider
API calls, credential discovery, permission bypass, or automatic acceptance. This
contract's PTY path (`claude-code`) never answers permission prompts for the user.
The separate ACP desk (`grok-build`, `cursor-agent`, `agy`) is the one place the
host decides `session/request_permission` under the fixed policy in §7b
(canonicalized workspace auto-allow, outside deny, in-workspace sensitive files
never auto-allowed, pathless commands ask the user, in one Rust module controlled
exclusively by operator-window IPC); that is a bounded host policy, not a bypass.
Rust (Tauri host) owns OS credential-store custody for declared K2 Jev and optional
harness keys (injecting secrets only into child process env for Tauri-spawned K2/ACP
runs; standalone `architecture/src/mcp-server.ts` remains `process.env`-only).
Hooks remain bounded sensors/delivery points, not launchers. Do not scrape
session registries, transcripts, or private messaging sockets to take control
of unrelated CLI sessions.

## 2. Two data channels; never merge their sinks

1. **Interactive transport:** user input and PTY bytes may exist transiently in
   bounded Rust/renderer memory for the user's local interaction. They can
   contain private data and are not lifecycle evidence. Never persist them to
   PostgreSQL, Nous memory, logs, analytics, crash reports, canonical evidence,
   browser storage, or Git. Clear owned buffers when a session is disposed.
   Do not parse terminal escape sequences into lifecycle authority or render
   output as trusted HTML. The CLI keeps its own private session storage;
   neither perpetual retention nor completeness after compaction is assumed.
2. **Lifecycle channel:** only existing validated metadata, canonical identity,
   digests, source pointers, event types and bounded outcomes enter Nous.
   Successful process launch, input write, terminal output, or exit code 0 does
   not prove context consumption, task completion, or achievement.

Tauri IPC is local app transport, not automatically safe. The host accepts
commands only from the authorized local window capability and owns mappings at
host scope; a window label is checked before epoch/identity. Constrain
capabilities to the intended local window/webview, deny remote-content command
access, and validate every message. Do not expose an unauthenticated PTY
HTTP/WebSocket listener or broad shell plugin. Any retained local TypeScript
service keeps its existing token, origin, project, and request validation.

## 3. Identity and framing

All requests use this envelope; operation bodies have closed fields:

```text
{
  contractVersion: "nous_local_host/v1",
  requestId: UUID,
  hostEpoch: UUID,
  operation: "start" | "input" | "interrupt" | "resume" | "resize" | "close",
  identity: { projectId, sessionId, executionId },
  body: <operation body below>
}
```

- `identity` is the existing `HostControlIdentity`, using its existing grammar.
  It is a lookup request, never authority by itself. Canonical task/run/plan,
  generation, capsule/dependency identity, root and admission come from the
  trusted TypeScript resolver, not from renderer fields.
- `hostEpoch` is a fresh random UUID per desktop-host lifetime, returned only to
  the authorized window during initialization. It is a stale-handle fence,
  not a credential or substitute for IPC/window authorization.
- `requestId` is unique within an epoch. Repeating an exact request returns its
  recorded outcome without replaying input or spawning again. Same ID with a
  different in-memory request digest returns `request_conflict`. On ledger
  capacity exhaustion, refuse new commands rather than evict dedupe history
  silently. Restart changes epoch, invalidating old requests.
- Raw PID, executable, argv, cwd, environment, endpoint, credential, model, native
  session ID and PTY handle are not accepted from the renderer.
- Native session UUID is learned through a correlated host-owned startup event
  for this admitted execution. PID plus process start identity and host epoch
  are in-memory ownership checks; knowing a PID or transcript filename alone is
  not ownership. A new process receives a new local mapping even when native
  resume reuses a CLI session UUID. Persist a native handle only through an
  explicitly versioned, admitted metadata contract; do not add it to existing
  event payloads informally.

Closed result envelope:

```text
{
  contractVersion: "nous_local_host/v1",
  requestId, hostEpoch, identity,
  status: "accepted" | "already_active" | "already_closed" | "rejected",
  phase: "launch_requested" | "input_written" | "interrupt_requested"
       | "resume_requested" | "resized" | "close_requested" | "none",
  reason?: <closed refusal below>
}
```

`accepted` acknowledges only the named phase. It never means the model read the
input, a tool stopped, K5 arrived, or the task succeeded. Existing TypeScript
`StopResult.status: stopped` is NOT an alias for `interrupt_requested`; preserve
the legacy result law until a versioned bridge explicitly maps confirmed facts.

Asynchronous observations use a separate closed envelope:

```text
{
  contractVersion: "nous_local_host/v1",
  hostEpoch,
  identity,
  incarnation: UUID,
  event: "startup_ready" | "startup_timeout" | "interrupt_observed"
       | "interrupt_unconfirmed" | "exited" | "output_overflow"
       | "transport_failed",
  sequence?: integer,
  detail?: "turn_stopped" | "process_exit" | "buffer_limit"
         | "deadline_expired" | "transport_error"
}
```

The event envelope is host-generated, never renderer-supplied. `sequence` is
required for output-related observations and `detail` is present only where the
event vocabulary permits it. These events are metadata-only; raw terminal bytes,
private stderr, commands, and credentials never appear in `detail`. A startup,
exit, interrupt, overflow, or transport observation without a valid owned
mapping is discarded or reported only as a bounded `transport_failed` event with
no private identity fields.

Request refusal precedence is fixed: contract version → authorized Tauri window
capability → envelope shape → host epoch → operation → identity → operation
body. Envelope violations return `invalid_request`; frame violations return
`invalid_input`; a valid operation that is unavailable returns its closed
operation-specific refusal. Do not echo unparseable identity fields.

## 4. Operations

### Operation and transport-state matrix

The matrix is normative; an owned process slot remains occupied until its process
is observed reaped.

| State | `start` | `input` | `interrupt` | `resume` | `resize` | `close` |
|---|---|---|---|---|---|---|
| `starting` | `already_active` | `not_running` | `accepted` if owned, otherwise `not_owned` | `already_active` | `not_running` | `accepted` (`close_requested`) |
| `ready` | `already_active` | `accepted` | `accepted` | `already_active` | `accepted` | `accepted` (`close_requested`) |
| `closing` | `already_active` | `not_running` | `already_active` | `already_active` | `not_running` | `already_active` |
| `exited` | new `start` if admission succeeds | `already_closed` | `already_closed` | `already_closed` unless a new admitted run is created | `already_closed` | `already_closed` |
| `failed` | new `start` if admission succeeds | `rejected` (`transport_failed`) | `already_closed` | `rejected` (`transport_failed`) | `rejected` (`transport_failed`) | `already_closed` |

`already_active` and `already_closed` are idempotent outcomes for the existing
owned mapping. A new start after `exited` or `failed` still requires fresh
canonical admission; it never reuses an arbitrary process or session.

The `exited` and `failed` rows apply only to a mapping whose process has
already been observed reaped (section 5a: a slot is released only after an
observed reap). `failed` is the reserved terminal-failure row and currently has
no producer: a reap always records `exited`, so nothing today reaches `failed`,
and fixture authors must not go looking for that transition.

An observation failure on a **live** owned process is not a state in this
matrix. It is a `transport_failed` flag overlaid on the still-occupied mapping
(`starting`, `ready`, or `closing`): while the flag is set, `input` and
`resize` — and only those two operations — answer `rejected`
(`transport_failed`) ahead of the matrix row, including over `starting`'s
`not_running`. `start`, `resume`, `interrupt`, and `close` deliberately fall
through to the occupied row unchanged, because a broken reader must never
disable the user's local interrupt/close or hand the slot to a replacement
before the reap is observed. Shared TS/Rust fixtures therefore key on
`(state, transport_failed, operation)`, not `(state, operation)` alone.

## 5. Operation behavior

| Operation | Closed body | Behavior |
|---|---|---|
| `start` | `{}` | Resolve canonical admission and current K5 context; select the installed executable/root from the trusted local binding; create one owned PTY/CLI process; wait for correlated startup readiness separately. |
| `input` | `{ text: string }` | Write bounded UTF-8 input to the exact live owned PTY, preserving bytes. No implicit newline or auto-answering permission prompts (PTY path; ACP permission policy is §7b). Input while busy follows CLI behavior and may queue; do not claim immediate model consumption. |
| `interrupt` | `{}` | Request interruption of the current turn through the version/OS-tested CLI transport. Keep the CLI session alive where the host supports it. Return requested, then report observed outcome separately. |
| `resume` | `{}` | Revalidate authority and resolve a previously verified project-scoped native session mapping. Construct fixed `--resume <native-id>` argv. Never select the latest arbitrary session or revive a terminal lifecycle execution; a new admitted run may continue old work. |
| `resize` | `{ cols: integer, rows: integer }` | Resize only the matching live owned PTY within bounds. |
| `close` | `{}` | Explicitly end the owned CLI process and clean up its PTY/buffers. This is separate from interrupt. Report process exit only after observing it. |

`interrupt` is not equivalent to process kill, and Escape, Ctrl-C, and SIGINT are
not assumed interchangeable. Native Windows ConPTY behavior must be tested;
plain Node pipes, a successful stdin write, or PTY allocation are insufficient
proof. Do not silently escalate a timed-out interrupt into termination. If
unconfirmed, report `interrupt_unconfirmed` and retain ownership for explicit
close or further user action. Already-completed side effects are not undone.

Fresh start and continuation are equally valid. Missing native history returns
`resume_unavailable`; it never silently launches a different task. The user may
explicitly choose fresh continuation from current Nous context instead.

## 5a. Initial resource profile

These are conservative V1 resource ceilings to test, not measured throughput or
semantic quality claims. Code and shared fixtures must pin the same values.
Changing them requires reviewed contract/profile versioning.

| Resource | Ceiling |
|---|---:|
| Simultaneous owned CLI processes | 4 per desktop host |
| Input frame | 16,384 UTF-8 bytes, non-empty, no NUL |
| Output chunk | 16,384 bytes, streaming UTF-8 decoder across reads |
| Pending output per process | 1,048,576 bytes |
| Request ledger | 4,096 entries per host epoch; reserve one idempotent control slot per owned process for `interrupt`/`close` |
| Terminal columns / rows | 20–400 / 5–200 |
| Startup handshake deadline | 30 seconds |
| Interrupt confirmation deadline | 5 seconds; expiry is not success |
| Close/reap deadline | 10 seconds after `close_requested`; then report `transport_failed` and retain ownership until observed reap |
| K5 task envelope | Existing task compiler bounds; do not reduce or truncate mandatory context for transport |

Output frames carry `{hostEpoch, identity, incarnation, sequence, text}` with
strictly increasing sequence per owned process incarnation. A slot counts
`starting`, `ready`, and `closing` processes and is released only after observed
reap; `exited`/`failed` mappings no longer consume a slot. The reserved control
slot keeps `interrupt` and `close` available even when the ordinary request
ledger is full. Apply backpressure when the renderer cannot
keep up. If loss cannot be prevented within the buffer cap, stop delivery with
`output_overflow` and an explicit sequence gap; never silently drop bytes and
report an intact terminal. No replay of discarded bytes is promised on reconnect.

### Renderer obligation: terminal queries

Measured on Windows/ConPTY at `c24fa0e`: the CLI opens by emitting a
cursor-position query (`ESC [ 6 n`) and writes nothing further — not even its
banner — until the terminal answers. An unanswered query leaves a permanently
blank pane that is indistinguishable from a hung launch.

Answering is the renderer's obligation, not the host's. The host does not parse
escape sequences (section 2), so it cannot answer without becoming a terminal
emulator. A renderer that does not reply to device-status queries is incomplete,
and "no output" must not be read as "no process".

### Terminal reply side channel — `nous_terminal_reply/v1`

`host_terminal_reply` is a separate operator-window IPC command, not a new
`nous_local_host/v1` operation. It receives exactly `{contractVersion,
hostEpoch, identity, incarnation, sequence, cursorPositionReplies}`. The count
is an integer 1–8; the host constructs only `ESC[1;1R` repeated that many times.
No text, command, cursor coordinate, executable or lifecycle assertion is accepted.

The renderer counts queries only in frames accepted by its existing identity,
epoch, incarnation, sequence and byte checks. Query carry is cleared across
binding changes or output gaps. One batch is issued per accepted output frame.
Rust checks local window capability, epoch, canonical identity grammar, exact
owned incarnation and an already allocated output sequence. Only `starting`
and `ready` may receive replies, never broken/overflowed/closing/reaped processes.
One last sequence/count/result per process provides bounded monotonic dedupe;
identical retries return the last result, older/conflicting retries refuse.
A lifetime ceiling of 64 replies per owned process bounds the total: the
per-frame cap alone is none, because ordinary output containing query bytes
arrives across many frames and each would otherwise refresh the budget.
Past the ceiling the host answers `request_capacity` and writes nothing.
A write error is retained before retry, since partially written bytes must not
be sent again. The slot disappears with its process mapping.

Success is Tauri `null` (`Result<(), Refusal>`); failure is a closed refusal.
Neither changes readiness or lifecycle state. User `input` remains refused
while `starting`. Query parsing remains renderer-owned: Rust validates the
bounded reply claim, not the semantic contents of terminal output. The fixed
1;1 cursor answer is a temporary display limitation, not a full terminal model.

## 6. State, refusal, and recovery

Transport states are `starting`, `ready`, `closing`, `exited`, `failed`.
Turn-busy/interrupt status is separate from process existence. Hook observations
must be correlated to the exact owned mapping; terminal text such as "done"
cannot drive lifecycle status.

Closed request-time refusals:
`invalid_request`, `unsupported_version`, `unauthorized_window`, `stale_host`,
`request_conflict`, `request_capacity`, `unknown_execution`, `identity_mismatch`,
`not_admitted`, `authority_unavailable`, `context_incomplete`, `context_overflow`,
`host_unavailable`, `unsupported_operation`, `not_owned`, `not_running`,
`process_limit`, `invalid_input`, `invalid_size`, `resume_unavailable`.

Errors carry no command, environment, private path, raw stderr, or credentials.

- Authority failure blocks new start/resume and executable context delivery.
  It must not prevent the user's local interrupt/close of an already owned
  process. Record lifecycle unavailability separately; do not guess task state.
- On normal application exit, close owned CLI processes/PTYS and observe/reap
  exit. On crash/restart, invalidate old epoch and never attach to a PID by
  guess. Orphan-containment behavior (including Windows process-tree cleanup)
  needs native recovery proof before shipping; it is not solved by registry
  files. Other terminals/sessions must remain untouched.
- A disconnected renderer neither proves CLI exit nor task completion. Restore
  only authorized mappings from the current host's memory; disclose lost output.
- Optional runtime controls remain unsupported until verified on the selected
  executable/version/platform. Installation or `--version` only proves discovery.

### Which execution a pane may address

A pane never invents the identity it controls. The lifecycle projection carries
the canonical execution a row describes — taken from the event's own
`host_execution` subject, under the same identifier grammar admission enforces,
and absent on rows that describe something else. The renderer then asks the
server, over `GET /api/host-control/admission-status?executionId=<id>`, whether
that one execution is admitted. Project and session in the answer are the
server's own resolved scope, never the caller's; an unresolved execution is
answered `admitted: false` with NO identity, because echoing the requested id
back would let a pane offer controls over work no authority vouched for.

That read belongs to the pane, not to the work canvas. The canvas is a read-only
lifecycle projection and owns no host route at all, so only one surface holds a
path to an owned process. A guard asserts the canvas contains no
`/api/host-control` reference.

Binding requires all of: an admitted answer, an identity in that answer, and a
host epoch reported to this window. A restarted host reports a new epoch and the
old pane binds nothing under it.

## 7. K5 handoff and compatibility

Rust does not recompile context, mint capsule authority, or copy raw source into
prompts. The trusted TypeScript boundary resolves the active submission/task,
compiles or retrieves exact cache v2 bytes authority-first, and returns a
validated start intent. Rust transports that bounded result to its own CLI
session via a correlated startup delivery mechanism.

The concrete bridge must prove admission -> current authority -> compiled digest
-> exact bytes consumed by the intended CLI session. `spawn` success and writing
bytes to a PTY are not delivery proof. The existing native acceptance exercises
V1 start identity through a temporary hook launcher; it does not prove full K5
V2 delivery or a shipped Tauri adapter. Preserve frozen hook/event V1 and the
TypeScript contracts; add versioned translation and shared fixtures rather than
silently widening existing enums, payloads, or opaque dependency attestations.

Expansion still needs its own trusted resolver/caller/delivery, independent of
this initial task handoff. Representative K4/K5 quality/invalidation measurement
and automatic-achievement criteria are not closed by the desktop implementation.

## 7a. Local desktop development and shell proof

The shell can serve the existing React build without a web development server.
This is a window/IPC checkpoint, not admitted CLI execution or K5 delivery.
At `6db95bd`, `LocalAdmissionAuthority` reads the rotating user-directory
handoff and calls the authenticated TypeScript native-admission routes. Only
V1 admission is wired; V2 context refuses `context_incomplete`, resume refuses
`resume_unavailable`, and the pane identity binder remains open. The socket
fixture uses a stub resolver, not production PostgreSQL.

Later on `main` (through `1e5e610`): the pane binds the server-admitted execution
(see "Which execution a pane may address" above), and a `schemaVersion` `2` start
is admitted on `/api/host-control/admission/start` when the active project root is
resolved, with the CLI's `SessionStart` hook collecting the task context from
`GET /api/host-control/start-context`. The Rust host polls start readiness and
promotes the launch with `startup_ready`. Still open on the PTY path: resume
(`/admission/resume` returns `resume_unavailable`), live Claude CLI PTY
consumed-byte proof, process-tree crash-recovery proof, and expansion delivery.

On Windows with installed rustup/Cargo and WebView2, run from the primary checkout:

```powershell
# Optional only for a nonstandard installed toolchain/linker:
# $env:NOUS_RUST_TOOLCHAIN = 'stable-x86_64-pc-windows-gnullvm'
# $env:NOUS_LLVM_BIN = '<installed LLVM-MinGW bin directory>'
# $env:CARGO_HOME = '<explicitly shared Cargo home>'
. ./scripts/rust-env.ps1
npm run build
& $env:NOUS_CARGO "+$env:NOUS_RUST_TOOLCHAIN" build --manifest-path src-tauri/Cargo.toml --bin nous-host
node scripts/acceptance/tauri-window.mjs
```

The helper installs nothing, guesses no sibling project, changes no persistent
settings, and uses the primary checkout's shared target/cache directories. A
nonstandard Cargo home must be explicitly supplied; normal rustup installations
use their standard home/PATH. gnullvm requires its LLVM-MinGW `libunwind.dll` on
PATH at runtime as well as its linker at build time. The helper sets that PATH
for this shell. This is not a standalone installer/distributable claim.

`custom-protocol` is the default Cargo feature so direct builds embed `dist/`.
To use the configured UI-only dev server instead, explicitly build/run with
`--no-default-features`; that server must already be running. Do not run the
combined `npm run dev` against an unapproved developer database.

The real-WebView smoke uses a new disposable profile below the project test
workspace and a loopback CDP port scoped to the child it launched; it retains no
page content, screenshots, CLI output, or private profile. It asserts visible
React DOM, real epoch/control IPC with a refused unadmitted start, and blocked
external navigation, then terminates only its owned test process tree and
removes its profile. This proves neither normal CLI cleanup nor model delivery.

`freezePrototype` is now `true` in `src-tauri/tauri.conf.json` (hardened in `US-05p` / `SEC-09`, superseding the earlier Cytoscape `false` workaround once verified cleanly against the packaged bundle and Playwright shell tests). CSP, generated command ACL, local-only operator-webview capability, origin checks, and external-navigation denial stay enabled.

## 7b. ACP desk permission policy

Applies only to the ACP client (`grok-build`, `cursor-agent`, `agy`); `claude-code` is refused by this desk. The Rust host decides every `session/request_permission` in one module (`src-tauri/src/acp/permissions.rs`). Agent harnesses, untrusted repository content, and the website preview cannot change, widen, or bypass this policy; only authenticated Tauri operator-window IPC may update operator-visible switches (`Decision 10`), and every switch change emits a bounded `permission_policy_changed` fact to `nous_events`. Note: path checks are application-layer canonicalization (`canonicalize` fails closed to `None` on existing entries per `US-05p` `SEC-07`), not an OS kernel sandbox (non-sandbox TOCTOU ceiling documented).

| Input | Decision |
|---|---|
| Target resolves, after canonicalization (workspace & ancestors), inside the project workspace root | allow (when `workspaceAutoAllow` is enabled; excluding in-workspace sensitive files below) |
| Target outside the root (including any outside-workspace sensitive file), a `..` escape, a symlink/junction leaving the root, a UNC/other-drive path, or a Windows short-name alias escaping the root | deny (permanently non-overridable `outside_workspace` / `path_escape`) |
| In-workspace sensitive files (`.env*`, `*.pem`, `*.key`, `*secret*`, `*credentials*`, `.git/hooks/*`, `.git/config`, `.npmrc`, `.pypirc`, `.netrc`, `id_rsa*`, `id_ed25519*`, `id_ecdsa*`, `*.p12`, `*.pfx`, `*.jks`, `*.keystore`) | never auto-allowed (`OQ-3` final + `US-05p` `SEC-07`: interactive `AskUser` with `60s` timeout -> `cancelled`; outside-workspace sensitive files remain permanently `Denied`) |
| Target cannot be resolved to a path (for example an opaque/pathless shell command such as `cat .env`) | ask the user via non-blocking interactive `permission_pending` (`Decision 5`; `60s` timeout -> `cancelled`) |
| Harness flag or mode that suppresses permission requests (such as `--always-approve`) | forbidden (`Decision 6`); policy is not in force if suppressed (`grok-build` / `WP-05` was acceptance held until Adit's 2026-12-08 waiver — **`mock-proven only`**, live approval parity **`UNPROVEN`** — with bounded `20s` tool-turn watchdog `"grok_not_honoring_permissions"` while `grok` 1.0.104 is unsigned and deferred; per `OQ-7`, `docs/carbon-plan/inputs/adit-grok-deferral.md` was a deferral and not a waiver) Update 2026-12-08: OQ-7 waived by Adit (mock-only proof accepted; live grok smoke deferred), see [`docs/carbon-plan/inputs/adit-oq7-waiver.md`](../../carbon-plan/inputs/adit-oq7-waiver.md). |

Durable output is a bounded fact only: harness, closed `toolKind`, `decision` (`allowed`\|`denied`), closed `reasonCode` (`inside_workspace`, `outside_workspace`, `path_escape`, `unresolved_target`, `sensitive_file`, `thread_allow_granted`/`used`/`expired`, `permission_timeout`, `workspace_auto_allow_changed`), optional `activeSource` kind enum (`env`\|`keychain`\|`cli_login`\|`none`) on session/fallback facts, and an `observationId` carried by `acp_activity/v1`. Paths, commands, tool titles, `rawInput`, `optionId`, message text, and secret values stay in the local operator window and are never persisted to PostgreSQL.

## 8. Acceptance and activation

1. Shared TS/Rust fixtures: versions, identities, every operation/result, limits,
   request dedupe/conflict, malformed/cross-project/stale input, and capability
   refusal. No generic shell or arbitrary argv.
2. Rust tests: PTY ownership/lifetime, process identity, input/output ordering,
   backpressure, resize, exit cleanup, interrupt versus close, duplicate requests,
   missing executable/session, and authority outage containment.
3. Tauri IPC tests: only approved local webview may control its owned process;
   remote navigation/content cannot invoke privileged commands.
4. Explicitly authorized native CLI tests on Windows: genuine interactive start,
   input while idle/busy, interrupt without killing the session, permission
   prompt preservation, resume, and cleanup/restart with no collateral session.
   Uses the user's configured CLI usage; no provider/credential inspection.
5. Real K5 V2 consumed-byte proof plus stale/foreign/overflow refusal and no raw
   data in durable sinks. Database proofs use only the disposable guarded cluster.
6. Build/typecheck, Rust fmt/clippy/tests, security/diff checks, review, and final
   integrated desktop/UI acceptance. No capability activates merely from this
   document or a stub test. No installer release, new persistent service, or
   settings activation is implied by the documentation checkpoint.

Retain source, fixtures and bounded proof receipts; remove owned temporary
launchers/output and do not copy private CLI session contents into Nous evidence.
