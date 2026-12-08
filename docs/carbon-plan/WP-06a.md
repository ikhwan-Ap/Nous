owner=Gemini
branch=gemini/agy-harness
base_branch=integration/nous-desktop
depends_on=WP-05

# WP-06a — Harness-Neutral Dynamic `configOptions` Switching (`commands/options.rs`) & K5 `start-context` Bridge (`context_bridge.rs`)

- **Phase:** 1B (Harness-Neutral Control & K5 Context Pickup — split from `WP-06` so `WP-09`..`WP-12` and `WP-14`..`WP-17` proceed independently of `agy.rs`)
- **Status:** **DONE** — published `0b1b181` on `origin/gemini/agy-harness` (local `815a30a`).
- **Single-Run Goal:** Implement the harness-neutral ACP control features in shared runtime/commands/bridge layers: live mid-session `session/set_config_option` + `session/set_mode` + `config_option_update` handling (`commands/options.rs`, `acp/mod.rs`), and real Nous **K5 compiled task context** pickup from `NATIVE_START_CONTEXT_PATH` (`/api/host-control/start-context`) delivered cleanly on a thread's first prompt (`context_bridge.rs`, `bridge.rs`, `endpoint.rs`) without exposing K5 context in `thread.messages` or spawning any `agy` process.

---

## 1. Mandatory Pre-Read & Karpathy Rules

Read `AGENTS.md`, `SUBAGENTS.md`, [`PLAN.md`](./PLAN.md) (§4, §5, §7.2), `src-tauri/src/acp/mod.rs`, `src-tauri/src/acp/commands/mod.rs`, `src-tauri/src/bridge.rs`, `src-tauri/src/endpoint.rs`, `architecture/src/routes/native-admission-routes.ts` (`NATIVE_START_CONTEXT_PATH`, `routeNativeStartContext`), and `src/lib/__fixtures__/acp-wire/cursor-init-new.jsonl`. Note `t3code@734ca3f:packages/provider-acp/src/server/sessionConfig.ts` for `configOptions` parsing.

**FIFO & Authority Non-Negotiables:**
- **Harness-neutral only:** Do NOT edit `harnesses/agy.rs` (`WP-06b` owns it after `WP-12`), `harnesses/cursor.rs` (`WP-07`), or `harnesses/grok.rs` (`WP-05`). Never spawn any live `agy` process!
- **Use drop-in `src-tauri/src/acp/commands/options.rs`** (`acp_set_option`, `acp_context_status`)—do NOT edit `nous-host.rs`, `build.rs`, or `capabilities/operator.json`.
- **Fail closed on K5 absence:** Never invent fallback K5 context when `routeNativeStartContext` refuses (`refused` / `context_incomplete` / `authority_unavailable`).

---

## 2. Ownership & Scope Boundaries

- **Owned Paths (Write Scope):**
  - `src-tauri/src/acp/context_bridge.rs` (new bounded helper calling local admission start-context endpoint and formatting capped 8 KiB K5 block)
  - `src-tauri/src/acp/commands/options.rs` (new drop-in commands for setting options and inspecting context status)
  - `src-tauri/src/acp/mod.rs` (wire context bridge module, option setting, config options state, K5 attachment metadata, and first-prompt K5 context attachment)
  - `src-tauri/src/bridge.rs` (add bounded HTTP read for native start-context endpoint)
  - `src-tauri/src/endpoint.rs` (expose local admission authority wrapper for start-context reads)
  - `architecture/src/routes/__tests__/native-start-context-acp.test.ts` (Node test verifying schemaVersion 2 start-context envelope triggers delivery telemetry)
- **Forbidden Paths / Actions:**
  - Do NOT edit `src-tauri/src/acp/harnesses/*.rs`, `nous-host.rs`, `build.rs`, `capabilities/operator.json`, or `src/components/*`.
  - Do NOT spawn live `agy`, `cursor-agent`, or `grok` processes or run any `login` command.

---

## 3. Technical Implementation Steps

1. **Harness-Neutral Mid-Session Option & Mode Switching (`acp/mod.rs`, `commands/options.rs`):**
   - Implement `AcpRuntime::set_option(&Arc<Self>, execution_id: &str, config_id: &str, value: &str) -> AcpReply`:
     - Validate `usable_id(config_id)` and bounded `config_option_value_ok(value)` (allowing bracketed model slugs up to 120 chars like `composer-2.5[fast=true]`, rejecting whitespace/newlines/control chars and leading `--` flags).
     - Validate against `thread.config_options` when populated; reject disallowed selections (`model_rejected`).
     - Dispatch `session/set_mode` (when `config_id == "mode"` and session uses modes) or `session/set_config_option` (`{ sessionId, configId, value }`), update `thread.config_options`, and emit `{ executionId, kind: "config_options", configOptions, status }`.
   - Handle `session/update` `"config_option_update"` inside `AcpRuntime::apply_update` so mid-session updates from any harness keep `thread.config_options` and UI synchronized.
   - Expose `#[tauri::command] pub async fn acp_set_option(...)` and `#[tauri::command] pub async fn acp_context_status(...)` via `src-tauri/src/acp/commands/options.rs` using `operator_window(&window)`.
2. **K5 Start-Context Bridge (`bridge.rs`, `endpoint.rs`, `context_bridge.rs`):**
   - Add `HttpAdmissionAuthority::read_start_context(&self, execution_id: &str, session: &str)` calling `GET /api/host-control/start-context?executionId={execution_id}` (`NATIVE_START_CONTEXT_PATH` in `native-admission-routes.ts`, reading `intent` when `status == "admitted"` and `schemaVersion == "2"`).
   - Expose `LocalAdmissionAuthority::read_start_context`.
   - In `context_bridge.rs`, on a thread's **first** `session/prompt`:
     - Call `LocalAdmissionAuthority::default().read_start_context(&execution_id, &session_token)` (`<= 2s` timeout). If unavailable or refused, fail closed cleanly (`k5_attached = false`, emit `kind: "context_status"` with `k5Attached: false`, do not hang prompt turn).
     - When admitted, build one bounded text block (`<= 8 KiB`, carrying `capsuleId`, `capsuleDigest`, and compiled K5 task records—zero secrets) prepended to `session/prompt.params.prompt` without adding it to `thread.messages`, and emit `{ executionId, kind: "context_status", k5Attached: true, capsuleId }`.

---

## 4. UI/UX Requirements

- Emits `config_options` and `context_status` payloads matching `src/lib/acp-types.ts` for consumption in `WP-14` and `WP-17`.
- Refusals (`model_rejected`, `unknown_thread`, `invalid_input`) keep exact closed tokens.

---

## 5. Acceptance Criteria & Required Proof

1. `cargo test --manifest-path src-tauri/Cargo.toml` passes **100%**, including new Rust unit + mock-ACP stdio tests proving:
   - `acp_set_option` dispatches `session/set_config_option` / `session/set_mode` to an open mock session, updates `ThreadSnapshot.config_options`, and handles `config_option_update`;
   - `bridge.rs::read_start_context` calls `GET /api/host-control/start-context?executionId=...`, triggers `onStartContextDelivered`, prepends K5 block to first `session/prompt` ONLY, leaves `thread.messages` clean, and emits `context_status`;
   - Refused/unavailable `start-context` fails closed (`k5Attached: false`) without stalling prompt delivery.
2. `cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings` clean.
3. `npx tsx --test architecture/src/routes/__tests__/native-start-context-acp.test.ts` and `npm run typecheck` pass cleanly.
4. `git diff --check` clean; confirm `0` live CLI child processes spawned.
5. **Incremental Merge:** Merge `gemini/agy-harness` into `integration/nous-desktop` before starting `WP-09`, `WP-11`, `WP-14`, or `WP-17`.

---

## 6. Authority Ceiling & Return Contract

- Antigravity-specific `AgyDriver` parsing, auth preference, and `claude-*` policy gating land in `WP-06b` after `WP-12`; Cursor driver lives in `WP-07`.
- Return using `SUBAGENTS.md` §10 template.
