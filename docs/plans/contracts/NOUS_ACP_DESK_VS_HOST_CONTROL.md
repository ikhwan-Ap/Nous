# ADR — ACP Desk (`AcpRuntime`) vs `HostControlAdapter` (`nous_local_host/v1`)

- **Status:** Accepted architectural decision (`WP-03` gate)
- **Contract / Seam Scope:** Normative boundary between TypeScript's push-oriented `HostControlAdapter` (`nous_local_host/v1` in [`NOUS_TAURI_HOST_ADAPTER_V1.md`](./NOUS_TAURI_HOST_ADAPTER_V1.md)) and the Tauri/Rust desktop-native ACP stdio client `AcpRuntime` (`src-tauri/src/acp/{mod,session_lifecycle,child_transport,permission_broker,update_stream}.rs` and `src-tauri/src/acp/integrations/*`)
- **Shared Authority:** `orchestration_executions` (`registerActiveSubmission` / `createCanonicalExecutionResolver`) + `composeMandatoryTaskProjection` (`start-context`) + `acp_activity/v1` (`nous_events`)

---

## 1. Context

Nous exposes two host-execution tracks built for different runtime shapes:

1. **`HostControlAdapter` (`architecture/src/lib/integrations/host-control-adapter.ts`, `architecture/src/lib/integrations/claude/host-control-adapter.ts`):**
   - Models the `nous_local_host/v1` push-oriented control seam for PTY / Claude Code host sessions (`start`, `stop`, `sendLiveInput`, `resume`, plus bounded `ingestEvent`).
   - In `architecture/src/server.ts` (wired via `architecture/src/lib/server/{http-app,route-handlers}.ts`), `createHostControlService({ resolveCanonicalExecution, composeTaskContext })` intentionally omits `adapter`, so web/dev `GET /api/host-control/capabilities` truthfully advertises:
     `{ connected: false, controls: { start: false, stop: false, liveInput: false, nativeResume: false }, reason: 'host_unavailable' }`.
   - `CLAUDE_HOST_CONTROL_CONTROLS` stays frozen (`Object.freeze({ start: true, stop: false, liveInput: false, nativeResume: false })`), and web/dev never fakes PTY process control.

2. **`AcpRuntime` (`src-tauri/src/acp/mod.rs`, `src-tauri/src/acp/session_lifecycle.rs`, `src-tauri/src/acp/integrations/{cursor,antigravity,claude,grok}/`, `src-tauri/src/bridge.rs`):**
   - Runs directly inside the Tauri/Rust desktop host process, managing local ACP stdio child sessions for **`cursor-agent`** and **`agy`** (with **`claude-code`** via `claude-agent-acp` and **`grok-build`** implemented as ACP desk drivers held from auto-fallback via `HELD_FALLBACK_HARNESSES` and hidden by default in the UI; the official `claude` CLI PTY lane under `HostControlAdapter` stays separate), including host-side workspace permission decisions (`src-tauri/src/acp/protocol.rs` / `permissions.rs` / `permission_broker.rs` per [`NOUS_TAURI_HOST_ADAPTER_V1.md`](./NOUS_TAURI_HOST_ADAPTER_V1.md) §7b).

Without an explicit separation contract, connecting both to the desktop `WorkPage` produces two defects: (a) tempting contributors to wire a Node-to-Tauri callback/webhook adapter into `server.ts`, or (b) leaving the Tauri UI mounting both `AgentDesk` and the legacy `HostSessionPane` / `Work composer` (`HOST_NOT_CONNECTED` / `NOT_ADMITTED` clutter).

---

## 2. Decision: Explicit Separation Over Shared Identity

**We keep `HostControlAdapter` and `AcpRuntime` explicitly separated as distinct runtime transports synchronized solely over shared canonical lifecycle identity (`orchestration_executions`) and compiled K5 task context (`composeMandatoryTaskProjection`).**

### 2.1 Unbound Node Web Control Seam (`HostControlAdapter`)
- `createHostControlService` in `architecture/src/server.ts` (`architecture/src/lib/server/route-handlers.ts`) MUST stay unbound (`adapter` omitted → `connected: false`, all 4 `controls` `false`) in web/dev preview.
- `HostControlAdapter` and `CLAUDE_HOST_CONTROL_CONTROLS` remain the typed TypeScript contract for PTY / `ClaudeStartIntent` host control (`NOUS_TAURI_HOST_ADAPTER_V1.md`); neither `host-control-adapter.ts` nor `claude/host-control-adapter.ts` imports `acp-activity` or assumes `AcpRuntime`.

### 2.2 Tauri Pull/Push Loop Without Server Callbacks (`AcpRuntime`)
`AcpRuntime` does **not** implement `HostControlAdapter` HTTP callbacks from Node and does **not** open any inbound HTTP/WebSocket server listener for Node to dial. It is **not** a second admission authority. Instead, every ACP desk thread synchronizes with Nous's single server authority using three bounded seams already mounted under `/api/host-control` in `architecture/src/server.ts` (`architecture/src/lib/server/{http-app,route-handlers}.ts`):

1. **Canonical Execution Identity (Host-Initiated Registration):**
   - `AcpRuntime::open` (`src-tauri/src/acp/session_lifecycle.rs`) mutes no local surrogate IDs; it obtains canonical `executionId` exclusively by calling `LocalAdmissionAuthority::default().start_session(session)`, which `POST`s a bounded host dispatch receipt to `routeDesktopSessionStart` (`POST /api/host-control/session/start`).
   - `routeDesktopSessionStart` validates the receipt against the fixed `nous.desktop.session.*` operator-session plan and writes the `orchestration_executions` row via `registerActiveSubmission` under server-owned `activeProjectId` and `activeSessionId`.
2. **Compiled K5 Task Context (Pull — `WP-06a`):**
   - When pulling K5 mandatory task context for an admitted ACP session, Rust uses the single shared `nativeContext` (`routeNativeAdmission` + `routeNativeStartContext`, `NATIVE_START_CONTEXT_PATH` = `GET /api/host-control/start-context?executionId=<id>`), reading from the same `composeMandatoryTaskProjection` + `taskContextCache` instance that web/native admission share.
3. **Bounded Activity Ledger (Push):**
   - Runtime observations (`session_started`, `session_resumed`, `tool_completed`, `file_changed`, `plan_updated`, `turn_completed`, `turn_cancelled`, `permission_decided`, `permission_policy_changed`, `provider_fallback`) are emitted via `LocalAdmissionAuthority::post_acp_activity` (`POST /api/host-control/acp-activity`) → `routeAcpActivity` → `mapAcpActivity` (`acp_activity/v1`) → `appendNousEvent`.

```text
Tauri Desktop Window (WebView)
  ├─ primarySurface = 'acp_desk' (Tauri chat) ──▶ window-scoped Tauri IPC ──▶ Rust AcpRuntime (cursor-agent / agy stdio; claude-code & grok-build held)
  └─ Web Preview / optional PTY Diagnostics ──▶ read-only capabilities/recent-work (connected: false)

Rust AcpRuntime ──[outbound loopback + local handoff token, Origin absent]──▶ Node /api/host-control/*:
  1. POST /api/host-control/session/start  (routeDesktopSessionStart -> orchestration_executions)
  2. GET  /api/host-control/start-context  (routeNativeStartContext / NATIVE_START_CONTEXT_PATH -> composeMandatoryTaskProjection)
  3. POST /api/host-control/acp-activity   (routeAcpActivity -> acp_activity/v1 -> nous_events)
```

---

## 3. Why a Merged Node-to-Tauri Webhook Is Rejected

Combining `HostControlAdapter` and `AcpRuntime` by making Node `server.ts` push HTTP/WebSocket control callbacks into Tauri violates two core invariants enforced by tracked guard suites:

1. **`architecture/src/__tests__/guards/host-control-registration.test.ts`:**
   - Asserts that the `/api/host-control` registration block (`server.ts` + `lib/server/{http-app,route-handlers}.ts`) NEVER contains `port`, `wsUrl`, `websocket`, `command`, `executable`, `cwd`, `worktree`, `model`, `apiKey`, `credential`, or `approval`, and asserts `ClaudeStartIntent` carries zero host-owned execution fields (`prompt`, `model`, `provider`, `command`, `executable`, `cwd`, `worktree`, `apiKey`, `credential`, `permission`). Passing a Tauri callback URL/port/auth-secret into `createHostControlService` would fail this guard directly and hand Nous control over where and how a host executes.
2. **`architecture/src/__tests__/guards/native-admission-registration.test.ts`:**
   - Asserts that `nativeContext` in `server.ts` / `lib/server/route-handlers.ts` NEVER contains `endpoint`, `port`, `apiKey`, `credential`, `password`, or `Bearer`, and pins a single shared `nativeContext` between `routeNativeAdmission` and `routeNativeStartContext`.
3. **Auth & Attack-Surface Asymmetry:**
   - `server.ts` (`lib/server/http-app.ts`) accepts native requests strictly via the rotating user-directory handoff token when `req.headers.origin === undefined`. Inverting control via a Node-to-Tauri webhook would force Tauri to expose an unrequested localhost listener and weaken capability/origin separation.

---

## 4. UI Surface Selection Contract (`src/lib/host-control-surface.ts`)

To prevent split-brain composers in Tauri while keeping web/browser preview unchanged (`WP-13`), [`resolveWorkSurfaceMode`](../../../src/lib/host-control-surface.ts) defines a pure selector over `(isTauri, canvas, showDiagnostics?)`:

| `isTauri` | `canvas` | `showDiagnostics` | `primarySurface` | `mountDiagnosticsPane` | `hideLegacyComposer` |
|---|---|---|---|---|---|
| `true` | `'chat'` | `false` / omitted | `'acp_desk'` | `false` | `true` |
| `true` | `'chat'` | `true` | `'acp_desk'` | `true` | `true` |
| `true` | `'browser'` | `false` / `true` | `'acp_desk'` | `false` | `true` |
| `false` | `'chat'` | any | `'host_control_preview'` | `false` | `false` |
| `false` | `'browser'` | any | `'host_control_preview'` | `false` | `true` |

Downstream `WP-13` (`src/pages/WorkPage.tsx`) consumes `resolveWorkSurfaceMode` so Tauri chat suppresses the legacy floating `Work composer` and collapses `HostSessionPane` behind an explicit `PTY Diagnostics` toggle (removing idle `HOST_NOT_CONNECTED` / `NOT_ADMITTED` banners), while web preview continues rendering the unchanged reference composer surface.
