# Nous Desktop & ACP Control Plane — Carbon Master Implementation Plan (v2)

- **Plan Version:** `v2.0` (`2026-12-07`, Asia/Jakarta WIB)
- **Author:** Gemini / Carbon (`agy` Orchestrator — Lead Architect)
- **Verified Codebase Base:** Local commit `63d332509441c70ee41f7f115eb3cd2819deac67` (`63d3325`) on branch `gemini/agy-harness` (`WP-01` DONE; `origin/cursor/tauri-host-run-8247` sits at `044d98d51a78a8723e00e628c059f3614e258531`)
- **Shared Integration Branch:** `integration/nous-desktop` (created at `63d3325` during Sync Gate A; every reviewed-green WP merges here incrementally)
- **Active Implementation Branches:** `gemini/agy-harness` (`Gemini` code WPs) and `cursor/tauri-host-run-8247` (`Cursor` harness/UI WPs), each fast-forwarded from `integration/nous-desktop` before starting a WP
- **Pinned External T3 Reference:** `github.com/pingdotgg/t3code` at commit `734ca3feeb356a3525439d52c8890bd5cee7f3b7` (cited strictly as `t3code@734ca3f:<path>`)
- **Companion Deliverables:**
  - [`SCHEDULE.md`](./SCHEDULE.md) — Strict single-`agy` FIFO queue, Sync Gate A push/FF protocol, incremental merge cadence, and owner escalation rules
  - [`REPORT-TEMPLATE.md`](./REPORT-TEMPLATE.md) — Live 18-node Mermaid work-graph report, review ledger, and subscription/calibration meter
  - [`WP-01.md`](./WP-01.md)–[`WP-18.md`](./WP-18.md) — Ordered single-run Work Packages with strict ownership headers and verifiable gates

---

## v2 Changelog (vs Plan v1 at `45a751a`)

| What Changed in v2 | Randomx Review Item / Owner Decision Addressed |
|---|---|
| Added early single-commit `WP-02` amending DoD `2.3`, PRD `2.2`, `README.md`, `AGENTS.md`, `NOUS_TAURI_HOST_ADAPTER_V1.md`, `acp-activity.ts`, and confinement guard tests *before* any dependent code WP (`WP-03`..`WP-18`). | Randomx `#1` (CRITICAL), `#2` (HIGH), `#7` (MED); Decisions `A`, `B`, `C`, `1`–`9`; Owner Req `1` |
| Re-based all source citations onto `WP-01` DONE @ `63d3325`, replaced all line-number references with symbol citations (`fn`/`struct`/`const`/`type`/`test`), and pinned external T3 references to `t3code@734ca3f:<path>` with vendored design notes. | Randomx `#3` (HIGH), `#6` (MED); Owner Req `0` |
| Replaced end-of-program big-bang merge with incremental per-WP merges onto `integration/nous-desktop`; Sync Gate A now requires pushing local `63d3325` to GitHub (`owner` / cloud agent) and fast-forwarding `cursor/tauri-host-run-8247` before any downstream dispatch. | Owner Req `2`, `10` |
| Enforced strict **`agy` FIFO (`MAX_AGY_PROCESSES = 1`, ever)**: serialized all Gemini WPs (`WP-02` → `WP-03` → `WP-04` → `WP-05` → `WP-06` → `WP-09` → `WP-10` → `WP-11` → `WP-12` → `WP-18`), removed parallel review chat spawning, placed Cursor reviews into the same FIFO queue behind the active Gemini turn, banned `agy login`, and halted immediately on `auth_required`. | Randomx `#4` (HIGH); Owner Req `3` |
| Eliminated file-ownership collisions using the new `src-tauri/src/acp/commands/<feature>.rs` drop-in hook (`build.rs` `discover_acp_command_modules`), extracted provider child env logic to `src-tauri/src/acp/provider_env.rs` (keeping `harnesses/*.rs` untouched in `WP-12`), chained `WP-12` after `WP-11`, and gave `k2-adapter-config.ts` a single owner (`WP-11`). | Randomx `#5` (MED); Owner Req `5` |
| Fixed DAG dependency gaps (`WP-17` depends on `WP-06`+`WP-07`; `WP-11` depends on `WP-05`+`WP-06`+`WP-07`+`WP-10`), added `scripts/evals` to `package.json` `"test"` globs (`WP-11`), documented `candidate-receipt-persistence.test.ts` frozen-column update (`WP-10`) and 4-kind `k2-adapter-config.test.ts` update (`WP-11`), removed the leftover aborted mid-sentence self-correction prose from the pilot WP, and replaced line-numbered README citations with section symbols. | Randomx `#6` (MED); Owner Req `6` |
| Added new WPs: `WP-03` (`AcpRuntime` vs `HostControlAdapter` decision & separation guard), `WP-05` (Grok `_x.ai/*` extensions, `xai.api_key` vs `cached_token`, drop `--always-approve`, ACP v2 `messageId`), `WP-08` (Cursor real-turn Tauri ACP smoke on cheapest advertised model before UI WPs), `WP-09` (non-breaking rebrand aliasing `nous://`, `nous_events`, `NOUS_*`, `X-Nous-Session`), `WP-12` (Rust OS keychain + T3 settings backend + visible/recorded fallback), and `WP-16` (T3-style Settings UI). | Randomx `#7` (MED), `#8` (LOW); Decisions `A`, `B`, `1`–`8`, `10`; Owner Req `4`, `7`, `9` |
| Fixed `path_in_workspace` & `permission_result` (`WP-04`): canonicalize workspace/targets, block symlinks/junctions/`..`/UNC/cross-drive escapes, allow valid Windows drive-letter paths inside `cwd`, prompt the user interactively for pathless commands, and drop Grok `--always-approve` (`WP-05`). | Randomx `#2` (HIGH); Decisions `B`, `5`, `6`; Owner Req `8` |

---

## 1. Owner Intent, Ratified Decisions & 4-Actor Operating Model

### 1.1 Verbatim Owner Messages & Decoded Intent (Adit)

> **Adit message 1:** "Dah gw approved lu kexnya butuh schedule deh jalanin deh schedule buat ngerjain ini sampe beres beneran thinking jalan itu tauri bener bener gw pengin jalan semua dimana lu tanya gke carbon aja kalau ini gimana bagusnyabbuat plannya gmna pengerjaannya gimana apa perlu audit dulu nggak dan pengerjaan rapinya gimana dari sisi skill gimana skrng superpower apa udah harus gari karphatiy aja biar bagus dan rapi ini tanya intinya gw btuh plannya carbon nentuin arahnya buat k3 atau k2 yang d bilang gak bisa silahkan bisa d uji coba pake model masing masing gpakenmodel terkecil biar jadi probabilitas aja dulu jangan maksa pake subscribtion uji coba malah nanti ke blockir intinya uji coba pake acp dulu aja isitu tapi siapin konfigurasi buat byoknya lalu gw btuh juga jelas thinkingnya ngapain buka apa aja diffnya apaa itu kan ada smua ada shanya juga disitu ini tasknya panjang kasih carbon langsung aja tapi cek dulu dia gawe nggak kalau dia kerja ya BKIN kex chat baru sambil mantap dan schedule harus ada konsepnya gini lu tuh aggregator gak usah kerja fokus lu cuman 1. Fokus ngsh tau ke si carbon buat nyelesein ini bkin plan implementasi sama dia kerjain pake orchestration di pimpin carbon 2.lu juga cuman nyuruh cursor ngerjain plannya yang dari carbon di pecah satu implementasi cursor doang dan ui ux di terapin 3.plan utama aplikasi cuman boleh sama carbon orchestration agy aja dia model kuat 4.gw mantau dan mutusin hasil yang Lu kerjain lu report bagus nggaknya 5.schedular harus ada buat mantau ini gw akan istirahat besok gw cek ..."

> **Adit message 2:** "Baca lagi bro cursor implementasi cursor agy ttp di pegang Gemini. Plan utama Gemini. Cursor selesain cursor doang. Agy sama Gemini bngerjain juga code review dari cursor juga Gemini plan hasil cursor pengecekan Gemini agy Gemini carbon juga dengan orchestration ngerjainnya lalu report hasil grafik kerjaan apa aja harus terarah apa aja dan harus pake schedule bahkan prompt gw ini banyak lu gak Nerima semua kan dua prompt ini mending lu kasih agy deh dua ini biar di pecah dan makd gw apaan jadi lu tau"

| Owner Intent Clause | Plan v2 Implementation |
|---|---|
| *End-to-end working Tauri desktop + visible thinking + opened files + diffs + commit SHAs* | Unified `WorkPage` + T3 sidebar (`WP-13`), live thinking timer + grouped reads + 5-state tool/plan cards (`WP-14`), transient Git Diff Drawer + `baseSha`/`headSha` tracker (`WP-15`), `Recorded in Nous` deep links (`WP-17`), and live windowed Tauri E2E smoke (`WP-18`). |
| *Karpathy coding discipline over heavy in-WP ceremony* | Macro coordination follows `SUBAGENTS.md`; micro WP execution follows the **Karpathy-for-Nous 10-Rule Execution Card** (§5). |
| *Empirical K2/K3 test with smallest models as calibrated probabilities + BYOK ready* | `WP-10` adds deterministic prefilter, labeled calibration set, `CalibratedProbability` 3-band triage, and candidate receipt schema; `WP-11` tests `fake-ACP`, `cursor-agent`, `grok`, and FIFO-guarded `agy` `gemini-4-hydrogen`; `WP-12`/`WP-16` add OS keychain BYOK + T3 settings toggles. |
| *Strict FIFO coordination for `agy` (updated per Randomx `#4` + Owner Req `3`)* | Supersedes v1's concurrent `agy` review chat: **only ONE `agy` process may ever run at a time**. The Aggregator queues Cursor reviews and Gemini implementation turns in one FIFO queue (`SCHEDULE.md`). |

### 1.2 Ratified Owner Decisions (`A`–`C`, `1`–`10` — Final, Not Re-Decided)

All owner answers in `.carbon-inputs/adit-decisions.md` are **applied unconditionally** across `WP-02`–`WP-18` (any non-binding architectural risk notes appear solely in `## Carbon dissent (non-binding)` at the end of this document):

- **Decision A (BYOK & Model Choice):** Nous is caller of record for its own K2/Jev semantic lane (`B1`), may store provider keys in the **OS keychain** (never plaintext keyfiles; UI/APIs expose only a `configured` boolean + source indicator), and may choose models from declared/advertised lists through one confined module (`k2-model-selection.ts`). Amend DoD `D10`/`B1`, PRD `R15`, and add confinement guards in `WP-02`.
- **Decision B (Host-Owned Workspace Permissions):** Auto-allow inside the canonicalized workspace folder (when workspace auto-allow toggle is enabled), deny outside/escapes; the Rust/Tauri ACP client decides (never Nous core, MCP, or TypeScript services). Never store raw permission requests (paths, commands, titles, `rawInput`, `optionId`) in `nous_events`—record bounded facts (`permission_decided`) only (`WP-02`, `WP-04`).
- **Decision C (`Jev` / K2 Architecture):** `Jev` is an LLM lane in the K2/K3 slot behind `K2SemanticAdapter` paired with a **deterministic prefilter** and a **versioned metadata-only labeled calibration set** (`WP-10`).
- **Decision 1 (Visible/Recorded Provider Fallback):** Automatic fallback between declared providers **IS allowed** and controlled by a visible toggle (default explicit/off until enabled; visible + recorded via `provider_fallback` bounded event and receipt metadata—never silent failover; `WP-02`, `WP-12`, `WP-16`, `WP-17`).
- **Decision 2 (Precedence):** Process **environment variable wins over OS keychain** (`WP-12`, `WP-16`).
- **Decision 3 (Headless Linux):** When no OS keyring / Secret Service D-Bus session is available, **env only—no plaintext keyfile fallback** (`WP-12`).
- **Decision 4 (Keychain Owner):** **Rust (Tauri host) owns OS keychain access** via native OS backends (no `providers.secrets.json` plaintext file); Node/TS workers read secrets via env override or confined host-mediated `CredentialReader` seam without writing secret files (`WP-12`).
- **Decision 5 (Pathless Shell Commands):** Commands/requests without a resolvable workspace path **ask the user** via non-blocking interactive permission prompt (`permission_pending`, `WP-04`, `WP-15`).
- **Decision 6 (Grok Approval Parity):** Remove `--always-approve` from `GrokDriver` (`WP-05`) and `k2-grok-stand-in.ts` (`WP-11`); Grok follows the exact same permission policy (`WP-04`).
- **Decision 7 (Model Catalog):** Model lists come strictly from what each harness advertises (`session/new` / `session/load` `configOptions` and `availableModels`)—zero live network discovery (`WP-06`, `WP-07`, `WP-14`, `WP-16`).
- **Decision 8 (Optional Harness Keys + Native CLI Login Parity):** Harness keys (`XAI_API_KEY`, `CURSOR_API_KEY`, `GEMINI_API_KEY`) may optionally live in the OS keychain while existing CLI logins (`grok login`, `cursor-agent login`, `agy acp`) continue working uninterrupted (`WP-05`, `WP-06`, `WP-07`, `WP-12`, `WP-16`).
- **Decision 9 (DoD Restructuring):** Add `H0-ACP` section and `B1`/`H0-ACP` status rows to `NOUS_DEFINITION_OF_DONE.md` and fix chronological DoD changelog ordering while keeping all `acceptance-harness-guard.test.ts` required strings intact (`WP-02`).
- **Decision 10 (T3-Style Settings & Toggles):** Expose every owner-decided toggle (provider `enabled`, `binaryPath`, `launchArgs`, `apiKey` literal vs env-ref with value source `env` / `keychain` / `cli_login` and env-wins badge, advertised models, workspace auto-allow + ask-for-pathless switches, auto-fallback toggle, global vs project scope inheritance, and diagnostics) modeled on `t3code@734ca3f` (`WP-12` Rust backend, `WP-16` Cursor UI).

### 1.3 Strict 4-Actor Role Split

| Actor | Owns | Explicitly Forbidden |
|---|---|---|
| **1. Adit (Owner / PM Authority)** | Pushes Sync Gate A (`63d3325`) when needed (if local box lacks GitHub auth), monitors `REPORT-TEMPLATE.md` digests, handles expired CLI logins (`auth_required`), approves final PR #17 merge from `integration/nous-desktop`. | Day-to-day WP orchestration. |
| **2. Outer Aggregator / Scheduler** | Enforces the **single-`agy` FIFO queue** (`MAX_AGY_PROCESSES = 1`), dispatches Cursor WPs and Gemini WPs in DAG order, merges each passed WP into `integration/nous-desktop`, compiles `REPORT-TEMPLATE.md`, escalates `auth_required` / `429` immediately. | Writing application code directly, launching concurrent `agy` processes, skipping Gemini review of Cursor WPs. |
| **3. Gemini / Carbon (`agy` Orchestrator)** | Sole author of `docs/carbon-plan/*`; implements all Rust core, docs/guards, Grok, `agy`, rebrand aliasing, K2/K3, and Keychain/Settings backend WPs (`WP-01`..`WP-06`, `WP-09`..`WP-12`, `WP-18`) on `gemini/agy-harness` / `integration/nous-desktop`; code-reviews every Cursor WP (`WP-07`, `WP-08`, `WP-13`..`WP-17`) serially in the same single `agy` queue. | Launching parallel `agy` chats/probes, letting Cursor edit Rust core/`agy.rs`/`grok.rs`/K2 core, invoking `agy login`. |
| **4. Cursor Coding Agent** | Implements ONLY `cursor-agent` driver/smoke (`WP-07`, `WP-08`) and React UI/diff/settings UX packages (`WP-13`..`WP-17`) on `cursor/tauri-host-run-8247` using Karpathy rules. | Editing `harnesses/agy.rs`, `harnesses/grok.rs`, `keychain.rs`, `provider_env.rs`, `architecture/src/lib/knowledge/*`, or merging/pushing independently. |

---

## 2. Grounded Codebase Audit at `63d332509441c70ee41f7f115eb3cd2819deac67`

### 2.1 Closed by `WP-01` (`63d3325`)

`WP-01` completed the foundational ACP split and stabilization at local commit `63d3325` (`gemini/agy-harness`):
- **Modular ACP Runtime & Drop-in Command Hook:** Replaced monolithic `acp.rs` with `src-tauri/src/acp/mod.rs` (`AcpRuntime`, `ThreadSnapshot`, `HarnessCard`, `ModelState`, `ConfigOptionDto`, `reap_child`, `AcpRuntime::shutdown`), `src-tauri/src/acp/protocol.rs` (`normalize_workspace_path`, `relative_location`, `classify_tool_category`, `tool_diff`, `tool_sha`), `src-tauri/src/acp/stderr_ring.rs` (`StderrRing`, `sanitize_stderr_excerpt`, `MAX_STDERR_BYTES`), `src-tauri/src/acp/harnesses/{mod,agy,cursor,grok}.rs` (`HarnessDriver`, `ALL_HARNESSES`, `driver_named`), and the zero-conflict `src-tauri/src/acp/commands/mod.rs` + `src-tauri/build.rs` (`discover_acp_command_modules`, `write_generated_commands`, `inject_capability_permissions`) drop-in registration mechanism.
- **Process Reap & Types:** `main` (`src-tauri/src/bin/nous-host.rs`) now invokes `acp.shutdown(remaining)` on `tauri::RunEvent::Exit`; `src/lib/acp-types.ts` defines `AgentThreadSnapshotV2`, `AcpConfigOption`, `AcpPermissionPendingPayload`, and `AcpUpdatePayload`; `src/lib/__fixtures__/acp-wire/` stores sanitized `agy-init-new.jsonl`, `cursor-init-new.jsonl`, and placeholder `grok-init-new.jsonl` (noting `grok` binary was absent on this host at capture time).

### 2.2 Remaining Symbol-Level Gaps Addressed in v2 (`WP-02`–`WP-18`)

1. **Doc/Guard Divergence (`WP-02`):** `NOUS_DEFINITION_OF_DONE.md` (`D10`/`B1`) and `NOUS_LIVING_PRD.md` (`R15`) still state provider URLs/keys and direct inference are absent even though `createJevK2Adapter` (`architecture/src/lib/knowledge/k2-jev-adapter.ts`) already executes `fetch(endpoint, ...)` with a Bearer token from `createConfiguredK2Adapter` (`architecture/src/lib/knowledge/k2-adapter-config.ts`). Meanwhile `ACP_HARNESSES` (`architecture/src/lib/integrations/acp-activity.ts`) allows only `['grok-build', 'cursor-agent']` (omitting `'agy'`) and `ACP_ACTIVITIES` / `KEYS` lack `permission_decided` and `provider_fallback` bounded facts.
2. **Unclarified `HostControlAdapter` vs `AcpRuntime` Seam (`WP-03`):** `createHostControlService` (`architecture/src/lib/integrations/host-control-adapter.ts`) in `architecture/src/server.ts` intentionally omits an outbound `adapter` (`connected: false`, verified by `host-control-registration.test.ts` and `native-admission-registration.test.ts`), while `AcpRuntime` (`src-tauri/src/acp/mod.rs`) runs a Tauri-owned pull model via `LocalAdmissionAuthority` (`src-tauri/src/endpoint.rs`, `src-tauri/src/bridge.rs`). This relationship needs a binding ADR and separation guard before UI unification (`WP-13`).
3. **Lexical-Only Permission Containment & Auto-Allow Bug (`WP-04`):** In `src-tauri/src/acp/protocol.rs`, `permission_result` calls `permission_path(params).map(|path| path_in_workspace(&path, cwd)).unwrap_or(true)`—auto-allowing pathless commands inside the stdout reader loop—and `path_in_workspace` performs no canonicalization (allowing symlink escape) and rejects Windows drive paths (`raw.as_bytes().get(1) == Some(&b':')`) even inside `cwd`.
4. **Incomplete Grok Driver & ACP v2 `messageId` Support (`WP-05`):** `GrokDriver::spawn_args` (`src-tauri/src/acp/harnesses/grok.rs`) hardcodes `["agent", "--always-approve", "stdio"]`, bypassing host permission controls (violating Decision 6), and `protocol.rs` `on_line` discards `_x.ai/*` notifications (`_x.ai/session/prompt_complete`, `_x.ai/sessions/changed`, `_x.ai/queue/changed`), `state_update`, and ACP v2 `messageId` stream/echo correlation.
5. **Minimal `AgyDriver` & `CursorDriver` Parity + Unproven Live Cursor Turn (`WP-06`, `WP-07`, `WP-08`):** `AgyDriver` (`src-tauri/src/acp/harnesses/agy.rs`) is still minimal (no `configOptions` filtering of `claude-*`, no `gemini-api-key` preference when configured, no `read_start_context` K5 pickup against `NATIVE_START_CONTEXT_PATH` = `/api/host-control/start-context` in `architecture/src/routes/native-admission-routes.ts`). `CursorDriver` (`src-tauri/src/acp/harnesses/cursor.rs`) lacks `check_signed_in`, `modes` (`agent`/`plan`/`ask`), and `session/load` replay-idle deduplication; no real `cursor-agent` turn has been verified end-to-end through `AcpRuntime`.
6. **Non-Uniform Rebrand Aliases (`WP-09`):** `nous://`, `nous_events`, `NOUS_*`, and `X-Nous-Session` are verified as active Nous tokens, yet `brand` metadata, HTTP header aliases, pointer/migration compatibility views, and keychain service identifiers need a centralized, non-breaking alias layer without breaking existing `cors-session-header.test.ts` or `acceptance-harness-guard.test.ts` assertions.
7. **K2/K3 Calibration & Eval Test Glob Gaps (`WP-10`, `WP-11`):** `validateSemanticResult` (`architecture/src/lib/knowledge/result-validation.ts`) rejects probability/calibration metadata; `classifyKnowledgeAdmission` (`architecture/src/lib/knowledge/admission-classification.ts`) lacks calibrated 3-band triage; `KNOWLEDGE_CANDIDATE_RECEIPT_COLUMNS` (`architecture/src/lib/knowledge/candidate-receipt-persistence.ts`) and its frozen test (`candidate-receipt-persistence.test.ts`) have no calibration columns; no deterministic prefilter or labeled calibration fixture exists; `k2-grok-stand-in.ts` uses `--always-approve`; and `package.json` `"test"` script skips `scripts/evals/**/__tests__/*.test.ts`.
8. **Missing Rust Keychain, `provider_env.rs`, Visible Auto-Fallback & Split-Brain UI (`WP-12`–`WP-17`):** No OS keychain store, `provider_env.rs`, or T3-style settings schema/panels exist yet; `WorkPage` (`src/pages/WorkPage.tsx`) still mounts `<AgentDesk />` above a second `Work composer` and `<HostSessionPane />`; `AgentDesk` (`src/components/workspace/AgentDesk.tsx`) still carries `max-h-64` and `replaceThreads` (`src/lib/acp-desk.ts`) resets `permissions` to `[]` on refresh.

---

## 3. Two-Channel Data Law, Incremental Integration & Dependency Graph

### 3.1 The Two-Channel Data Law (Including Decisions B, 1, 5, 10)

| Property | Channel 1: Transient Operator Window (`nous://acp` + IPC) | Channel 2: Durable Nous Ledger (`nous_events` in PostgreSQL) |
|---|---|---|
| **Carries** | Streamed user/agent/thought chunks (`messageId`), elapsed thinking ms, opened vs edited file targets, non-blocking `permission_pending` banners (command/target preview), on-demand Git diff hunks (`acp_file_diff`), `git log` SHAs, settings view-model (`configured` booleans, source badges, env-ref names as written — never literal secrets). | Bounded `acp_activity/v1` events: `executionId`, `observationId`, `harness`, `activity` (`session_started`, `session_resumed`, `tool_completed`, `file_changed`, `plan_updated`, `turn_completed`, `turn_cancelled`, `permission_decided`, `provider_fallback`), closed `toolName`, `toolCategory`, workspace-relative `path`, `baseSha`/`headSha` (40-hex), `filesChangedCount`, `stepCount`, `byteCount`, `decision` (`allowed`\|`denied`), closed `reasonCode`, `toolKind`, `fromHarness`, `toHarness`, `sha256` `digest`. |
| **Storage & Lifetime** | **RAM / OS Keychain only** (`AcpRuntime` + React state; literal API keys live solely in OS credential store or env). Never written to `localStorage`, PostgreSQL, plaintext files, logs, or Git. | **Immutable PostgreSQL ledger** (`nous_events`) + deterministic projections; `containsBareSecret` scanned; unknown keys rejected fail-closed (`mapAcpActivity`); capped at 10 KiB. |
| **Forbidden Content** | Secret files (`.env*`, `*.pem`, `*.key`, `*secret*`, `*credentials*`) refused by `git_inspector`; raw literal keys never returned to WebView. | **Zero** raw prompts, transcripts, thinking prose, `diff`/`patch` hunks, source bodies, `stdout`/`stderr`, raw permission requests (paths, commands, titles, `rawInput`, `optionId`), or literal credentials. |

### 3.2 Incremental Branch Topology (`integration/nous-desktop`)

- **No big-bang merge.** `integration/nous-desktop` is the single advancing convergence branch starting at `63d3325` (Sync Gate A).
- Whenever Gemini completes a WP on `gemini/agy-harness` (green checks) OR Cursor receives an explicit Gemini `PASS` review on `cursor/tauri-host-run-8247`, the Aggregator/Coordinator immediately merges that WP into `integration/nous-desktop` (`--no-ff` or fast-forward) and updates `gemini/agy-harness` and `cursor/tauri-host-run-8247` from `integration/nous-desktop` before starting the next WP.

### 3.3 Canonical Mermaid Dependency Graph (`WP-01`–`WP-18`)

```mermaid
flowchart LR
    WP01["WP-01 [Gemini DONE]<br/>Split ACP + Hooks + Reap"] --> WP02["WP-02 [Gemini]<br/>Early Docs + Guards"]
    WP02 --> WP03["WP-03 [Gemini]<br/>ACP vs HostControl ADR"]
    WP02 --> WP07["WP-07 [Cursor]<br/>Cursor Driver + Replay"]
    WP03 --> WP04["WP-04 [Gemini]<br/>Canonical Perms + Symlinks"]
    WP03 --> WP13["WP-13 [Cursor]<br/>WorkPage + Sidebar"]
    WP04 --> WP05["WP-05 [Gemini]<br/>Grok Extensions + Auth"]
    WP04 --> WP08["WP-08 [Cursor]<br/>Cursor Real-Turn Smoke"]
    WP04 --> WP15["WP-15 [Cursor]<br/>Diff Drawer + Perm Bar"]
    WP05 --> WP06["WP-06 [Gemini]<br/>agy Driver + K5 Bridge"]
    WP05 --> WP11["WP-11 [Gemini]<br/>Multi-ACP K2 Pilot"]
    WP06 --> WP09["WP-09 [Gemini]<br/>Rebrand Aliasing"]
    WP06 --> WP11
    WP06 --> WP14["WP-14 [Cursor]<br/>Thinking + Tools + Plan"]
    WP06 --> WP17["WP-17 [Cursor]<br/>Desk Settings + Evidence"]
    WP07 --> WP08
    WP07 --> WP11
    WP07 --> WP17
    WP08 --> WP13
    WP09 --> WP10["WP-10 [Gemini]<br/>Jev LLM + Calibration"]
    WP09 --> WP18["WP-18 [Gemini]<br/>PG + E2E + Final Docs"]
    WP10 --> WP11
    WP11 --> WP12["WP-12 [Gemini]<br/>Keychain + Settings Backend"]
    WP11 --> WP18
    WP12 --> WP16["WP-16 [Cursor]<br/>T3 Settings UI"]
    WP12 --> WP18
    WP13 --> WP14
    WP14 --> WP15
    WP15 --> WP16
    WP15 --> WP17
    WP16 --> WP17
    WP17 --> WP18
```

### 3.4 Ordered 18-WP Specification Table

| ID | Title | Owner | Branch | Base Branch | `depends_on` | Primary Owned Paths |
|---|---|---|---|---|---|---|
| [`WP-01`](./WP-01.md) | ACP Runtime Modularization, Drop-in Command Hook, Path Normalization, Process Reap & V2 Snapshot Contract (**DONE @ `63d3325`**) | `Gemini` | `gemini/agy-harness` | `cursor/tauri-host-run-8247` | `none` | `src-tauri/src/acp/*`, `src-tauri/build.rs`, `src-tauri/src/bin/nous-host.rs`, `src/lib/acp-types.ts`, `src/lib/__fixtures__/acp-wire/` |
| [`WP-02`](./WP-02.md) | Early Governance & Product Doc Revisions (DoD `2.3` / PRD `2.2` / README / AGENTS / Tauri Contract) + Confinement Guard Suite | `Gemini` | `gemini/agy-harness` | `integration/nous-desktop` | `WP-01` | `docs/product/{NOUS_DEFINITION_OF_DONE,NOUS_LIVING_PRD}.md`, `README.md`, `AGENTS.md`, `docs/plans/contracts/NOUS_TAURI_HOST_ADAPTER_V1.md`, `architecture/src/__tests__/guards/{provider-egress-confined,credential-confinement,permission-policy-host-only,model-selection-confined}.test.ts`, `architecture/src/lib/integrations/acp-activity.ts` |
| [`WP-03`](./WP-03.md) | ACP Desk vs `HostControlAdapter` Decision Record, Surface Selector & Separation Guard | `Gemini` | `gemini/agy-harness` | `integration/nous-desktop` | `WP-02` | `docs/plans/contracts/NOUS_ACP_DESK_VS_HOST_CONTROL.md`, `src/lib/host-control-surface.ts`, `src/lib/host-control-surface.test.ts`, `architecture/src/__tests__/guards/acp-host-control-separation.test.ts` |
| [`WP-04`](./WP-04.md) | Canonicalized `path_in_workspace` (Symlinks & Windows Drives) and Non-Blocking Host Permission Policy | `Gemini` | `gemini/agy-harness` | `integration/nous-desktop` | `WP-03` | `src-tauri/src/acp/permissions.rs`, `src-tauri/src/acp/commands/permissions.rs`, `src-tauri/src/acp/protocol.rs`, `src-tauri/src/acp/mod.rs`, `architecture/src/lib/integrations/__tests__/acp-activity.test.ts` |
| [`WP-05`](./WP-05.md) | Grok Harness Completeness (`_x.ai/*` Extensions, `xai.api_key` vs `cached_token`, Drop `--always-approve`, ACP v2 `messageId`) | `Gemini` | `gemini/agy-harness` | `integration/nous-desktop` | `WP-04` | `src-tauri/src/acp/harnesses/grok.rs`, `src-tauri/src/acp/protocol.rs`, `src-tauri/src/acp/mod.rs`, `src/lib/acp-types.ts` |
| [`WP-06`](./WP-06.md) | Antigravity (`agy acp`) Full Harness Driver, Dynamic `configOptions` Switching & K5 `start-context` Bridge | `Gemini` | `gemini/agy-harness` | `integration/nous-desktop` | `WP-05` | `src-tauri/src/acp/harnesses/agy.rs`, `src-tauri/src/acp/context_bridge.rs`, `src-tauri/src/acp/commands/options.rs`, `src-tauri/src/acp/mod.rs`, `src-tauri/src/{bridge,endpoint}.rs`, `architecture/src/routes/__tests__/native-start-context-acp.test.ts` |
| [`WP-07`](./WP-07.md) | Cursor CLI (`cursor-agent acp`) Full Harness Driver, Auth Readiness, Advertised `configOptions`/Modes & Replay-Safe Resume | `Cursor` | `cursor/tauri-host-run-8247` | `integration/nous-desktop` | `WP-02` | `src-tauri/src/acp/harnesses/cursor.rs`, `src-tauri/src/acp/harnesses/mod.rs`, `src/lib/acp-cursor-options.ts`, `src/lib/acp-cursor-options.test.ts` |
| [`WP-08`](./WP-08.md) | Cursor Real-Turn Tauri ACP Smoke Test (Cheapest Advertised Model) | `Cursor` | `cursor/tauri-host-run-8247` | `integration/nous-desktop` | `WP-04, WP-07` | `scripts/acceptance/cursor-acp-real-turn-smoke.ts`, `scripts/acceptance/__tests__/cursor-acp-real-turn-smoke.test.ts` |
| [`WP-09`](./WP-09.md) | Non-Breaking Rebrand Aliasing Seam (`nous://`, `nous_events`, `NOUS_*`, `X-Nous-Session` & Keychain Service) | `Gemini` | `gemini/agy-harness` | `integration/nous-desktop` | `WP-06` | `architecture/src/lib/brand/brand-identity.ts`, `src/lib/brand-identity.ts`, `src-tauri/src/brand.rs`, `architecture/src/lib/http/cors.ts`, `architecture/src/server.ts`, `architecture/src/routes/governance-routes.ts`, `architecture/src/lib/lifecycle/contracts.ts`, `architecture/src/lib/persistence/evidence-inspect.ts`, `src/lib/api.ts`, Migration 48 (`2026-12-07_01_nous_events_alias_view.sql`) |
| [`WP-10`](./WP-10.md) | K2/K3 `Jev` LLM Lane: Deterministic Prefilter, Versioned Calibration Set, `CalibratedProbability` 3-Band Triage & Candidate Receipt Migration | `Gemini` | `gemini/agy-harness` | `integration/nous-desktop` | `WP-09` | `architecture/src/lib/knowledge/{k2-prefilter,k2-model-selection,calibration-metrics}.ts`, `k2-jev-adapter.ts`, `result-validation.ts`, `admission-classification.ts`, `knowledge-dispatch-service.ts`, `publication-bridge.ts`, `candidate-receipt-persistence.ts`, `fixtures/k2-calibration-set.v1.json`, `scripts/acceptance/applied-schema.ts`, Migration 49 (`2026-12-07_02_knowledge_candidate_calibration.sql`) |
| [`WP-11`](./WP-11.md) | Multi-Harness Small-Model ACP K2 Adapter, `package.json` Eval Glob & Subscription-Safe Pilot (`fake-ACP`, `cursor-agent`, `grok`, Guardrailed `agy` Hydrogen) | `Gemini` | `gemini/agy-harness` | `integration/nous-desktop` | `WP-05, WP-06, WP-07, WP-10` | `architecture/src/lib/knowledge/{k2-acp-adapter,k2-grok-stand-in,k2-adapter-config}.ts`, `architecture/src/lib/knowledge/__tests__/{k2-acp-adapter,k2-adapter-config}.test.ts`, `scripts/evals/k2-acp-prob-pilot.ts`, `scripts/evals/__tests__/k2-acp-prob-pilot.test.ts`, `package.json` |
| [`WP-12`](./WP-12.md) | Rust OS Keychain, T3-Style Settings Backend, `provider_env.rs` Per-Child Env Isolation & Visible/Recorded Auto-Fallback | `Gemini` | `gemini/agy-harness` | `integration/nous-desktop` | `WP-11` | `src-tauri/src/{keychain,settings_store}.rs`, `src-tauri/src/acp/provider_env.rs`, `src-tauri/src/acp/commands/settings.rs`, `src-tauri/src/{lib.rs,acp/mod.rs}`, `src-tauri/Cargo.{toml,lock}`, `src/lib/settings-types.ts`, `architecture/src/lib/security/credential-store.ts`, `architecture/src/lib/knowledge/knowledge-dispatch-runtime.ts`, `architecture/src/routes/__tests__/credential-redaction.test.ts`, `.env.example` |
| [`WP-13`](./WP-13.md) | Unified `WorkPage` Stage, T3-Style Thread Sidebar & Restart-Resilient Thread Index | `Cursor` | `cursor/tauri-host-run-8247` | `integration/nous-desktop` | `WP-03, WP-08` | `src/pages/WorkPage.tsx`, `src/pages/WorkPage.acp.test.ts`, `src/components/workspace/AgentDesk.tsx`, `src/components/workspace/AgentThreadSidebar.tsx`, `src/lib/acp-desk.ts`, `src/lib/acp-desk.test.ts` |
| [`WP-14`](./WP-14.md) | Live Thinking Stream & Timer, Grouped Opened-Files, 5-State Tool Cards, Plan Card & Dynamic `configOptions` Picker | `Cursor` | `cursor/tauri-host-run-8247` | `integration/nous-desktop` | `WP-06, WP-13` | `src/components/workspace/{AgentTimeline,AgentThinkingCard,AgentToolCard,AgentPlanCard,AgentDesk}.tsx`, `src/lib/acp-desk.ts`, `src/lib/acp-replay.ts`, `src/lib/acp-replay.test.ts` |
| [`WP-15`](./WP-15.md) | Transient Git Diff Drawer (`commands/git_inspector.rs`), Commit SHA Tracker & Interactive Permission Action Bar | `Cursor` | `cursor/tauri-host-run-8247` | `integration/nous-desktop` | `WP-04, WP-14` | `src-tauri/src/acp/commands/git_inspector.rs`, `src/components/workspace/{AgentDiffDrawer,AgentPermissionBar,AgentDesk,AgentToolCard}.tsx`, `src/lib/acp-desk.ts` |
| [`WP-16`](./WP-16.md) | T3-Style Settings UI (`ProviderSettingsPanel`, `SecretSourceInput`, `SessionPermissions`, `LoadBalancing`, `ScopedSwitch`, `Diagnostics`) | `Cursor` | `cursor/tauri-host-run-8247` | `integration/nous-desktop` | `WP-12, WP-15` | `src/components/settings/*`, `src/lib/settings-logic.ts`, `src/lib/settings-logic.test.ts` |
| [`WP-17`](./WP-17.md) | Agent Desk Integration of Settings & Visible Fallback Banner, Upgraded `Recorded in Nous` Evidence Panel & Dark/Light Browser Acceptance Matrix | `Cursor` | `cursor/tauri-host-run-8247` | `integration/nous-desktop` | `WP-06, WP-07, WP-15, WP-16` | `src/components/workspace/{AgentRecordedPanel,AgentDesk}.tsx`, `src/lib/acp-desk.ts`, `src/lib/acp-desk.browser.test.ts` |
| [`WP-18`](./WP-18.md) | Final Verification on `integration/nous-desktop`: 49-Migration Guarded PostgreSQL Acceptance, Live Windowed Tauri E2E Smoke & Living Docs Reconciliation | `Gemini` | `integration/nous-desktop` | `integration/nous-desktop` | `WP-09, WP-11, WP-12, WP-17` | `scripts/acceptance/desktop-acp-e2e-smoke.ts`, `docs/t3-comparison.md`, `docs/plans/NOUS_MASTER_PLAN.md`, `docs/architecture/NOUS_LIVING_ARCHITECTURE.md`, `README.md`, `AGENTS.md`, `docs/product/{NOUS_DEFINITION_OF_DONE,NOUS_LIVING_PRD}.md` |

---

## 4. Vendored Design Reference (`t3code@734ca3f`)

Because workers must not rely on an untracked reference directory, this section pins the exact design patterns extracted from `github.com/pingdotgg/t3code` @ `734ca3feeb356a3525439d52c8890bd5cee7f3b7` (`t3code@734ca3f`):

1. **Per-Provider Settings Schema (`t3code@734ca3f:packages/contracts/src/settings.ts` — `makeProviderSettingsSchema`):**
   - Each provider (`grok-build`, `cursor-agent`, `agy`, `jev`) declares a uniform schema shape with `enabled` (boolean toggle, default `true` for active ACP harnesses), `binaryPath` (trimmed string with fallback binary name), `launchArgs` (string CLI args parsed into allowlisted token array—never arbitrary shell string), `apiKey` (typed as `SettingsSecretValue`), and optional `endpoint` / `selectedModel` (selected from harness-advertised `configOptions`, never network-discovered).
2. **Literal vs Env-Ref Secret Model (`t3code@734ca3f:packages/contracts/src/settingsSecretValue.ts` & `secretReference.ts` — `SettingsSecretValue`, `SecretReference`, `SettingsSecretUnresolvedError`):**
   - A credential setting accepts either a **literal secret** (sent once over IPC to Rust `keychain.rs`, stored in the OS credential store, never echoed back; API returns `{ kind: 'keychain', configured: boolean }` only) OR an **env-var reference** (`{ kind: 'env_ref', envVarName: 'XAI_API_KEY' }` — stored and displayed as written, never resolved into WebView state).
   - **Precedence (`Decision 2`):** Process env overrides keychain! When an env var is present in process env (or referenced via `env_ref`), diagnostics show active source = `'env'` (or `'cli_login'` when CLI cached auth is active and no key is configured). Missing/locked keyring in headless Linux degrades to `'env'`-only with zero file fallback (`Decision 3`).
3. **Settings UI Panels (`t3code@734ca3f:apps/web/src/components/settings/`):**
   - `ProviderSettingsPanel.tsx` + `ProviderInstanceCard.tsx`: instance cards with `enabled` switch, health/auth status dot, active source pill (`env` / `keychain` / `cli_login` / `unconfigured`), `binaryPath`, `launchArgs`, and an explicit amber override badge when env shadows keychain.
   - `ProviderModelsSection.tsx`: renders models advertised by `session/new` `configOptions` / `availableModels` (filtering `claude-*` on `agy`), default/small-model choice, zero network discovery.
   - `SecretSourceInput.tsx` + `SecretInput.tsx` + `RedactedSensitiveText.tsx`: switches between `Literal (Keychain)` and `Env Reference`; `SecretInput` uses `type="text"` with CSS `-webkit-text-security: disc` (`data-1p-ignore`, `autoComplete="off"`) so browsers never offer password-manager saves, clears input draft immediately after saving to Rust keychain, and shows `"Stored in OS keychain (redacted)"` when `configured === true`.
   - `SessionPermissions.tsx`: explicit switches for **Auto-allow inside workspace** (`Decision B`, default ON) and **Ask for shell/pathless commands** (`Decision 5`, default ON) + **Never suppress harness prompts** notice (`Decision 6`).
   - `LoadBalancingSettings.tsx`: **Automatic provider fallback** toggle (`Decision 1`, default explicit/off until toggled) with ordered fallback list + visible/recorded notice (`provider_fallback`).
   - `ScopedSwitch.tsx` + `SettingInheritance.tsx`: Global vs Project override switch with an inheritance popover showing which layer (`Project` → `Global` → `Env override` → `Default`) supplies the effective value.
   - `DiagnosticsSettings.tsx`: live effective source per provider (`env` / `keychain` / `cli_login`), keyring backend availability (`Secret Service` / `Keychain` / `Credential Manager` / `Headless Env-Only`), child-process status, and redacted stderr tail.
4. **Grok `_x.ai/*` & ACP v2 `messageId` (`t3code@734ca3f:packages/effect-acp/src/client.test.ts` & `packages/provider-acp/src/server/runtimeModel.ts`):**
   - Grok ACP streams custom notifications `_x.ai/queue/changed`, `_x.ai/session/prompt_complete`, and `_x.ai/sessions/changed` alongside `session/update` `state_update`; handling these prevents false timeouts/dropped idle transitions (`WP-05`).
   - ACP v2 `ContentDelta` / `ThoughtDelta` carry optional `messageId` and prompt-echo correlation; coalescing by `messageId` prevents interleaved/duplicated bubbles (`WP-05`, `WP-14`).

---

## 5. Hybrid Engineering Discipline & Compiler/Build Invariants

1. **Macro Governance (`SUBAGENTS.md` + `AGENTS.md`):** Disjoint `owned_paths`, exact 40-char base SHAs, serial fan-in to `integration/nous-desktop`, zero unowned edits, zero raw data in PostgreSQL/Git, zero commits by subagents.
2. **Micro WP Execution (Karpathy-for-Nous 10-Rule Card):**
   1. Read exact symbols (`fn`/`struct`/`type`/`test`) before editing.
   2. Stop with `NEEDS_CONTEXT`/`BLOCKED` on ambiguity; never invent policy defaults.
   3. Simplicity first; zero speculative abstractions or wrapper factories.
   4. Surgical diffs strictly inside `owned_paths`.
   5. Match local idioms: bounded Rust (`src-tauri/`), frozen plain objects (`architecture/src/`), Tailwind/Lucide/Radix + `erasableSyntaxOnly` + `verbatimModuleSyntax` (`tsconfig.app.json`) in `src/`.
   6. Goal-driven RED → GREEN: write the failing test/fixture first, observe failure, implement minimal fix, turn green.
   7. Preserve the Two-Channel Data Fence (`AGENTS.md` Rule 7).
   8. Fail closed honestly on missing binaries, locked keychains, or `auth_required` (never auto-launch login).
   9. No dependency/lockfile edits except `WP-12` (Rust OS keyring crate in `src-tauri/Cargo.{toml,lock}`, strictly gated by `cargo test` + `security:audit`).
   10. Verify, capture proof, run `git diff --check`, and stop.
3. **Zero-Collision Tauri Command Hook (`src-tauri/src/acp/commands/mod.rs` + `src-tauri/build.rs`):**
   - Every WP adding Tauri IPC commands (`WP-04`, `WP-06`, `WP-12`, `WP-15`) places **only** a new file `src-tauri/src/acp/commands/<feature>.rs` with `#[tauri::command]` functions prefixed `acp_*` calling `crate::acp::commands::operator_window(&window)`.
   - `build.rs` (`discover_acp_command_modules`) automatically generates `$OUT_DIR/acp_commands_gen.rs` and capability permissions in `$OUT_DIR/capabilities/operator.json` — eliminating edits to `nous-host.rs`, `build.rs`, `capabilities/operator.json`, and `commands/mod.rs`.
4. **Build Order Invariant:** `custom-protocol` in `src-tauri/Cargo.toml` embeds `dist/` at compile time. Always run `npm run build` *before* `cargo build --manifest-path src-tauri/Cargo.toml`.

---

## 6. K2/K3 Direction: `Jev` LLM Lane, Calibration, Safe ACP Pilot & OS Keychain

### 6.1 `Jev` LLM Lane + Prefilter + Calibration (`WP-10`)
- Behind `K2SemanticAdapter` (`k2-transport.ts`):
  1. **Deterministic Prefilter (`k2-prefilter.ts`):** Runs before any model call or HTTP egress; settles ineligible, duplicate-digest, or low-signal capsules with a stable noop receipt and `0` model calls.
  2. **Confined Model Selector (`k2-model-selection.ts`):** Selects model strictly from operator-declared ids or checked-in static list (zero network discovery; records `choiceReasonCode`).
  3. **Outbound Client (`k2-jev-adapter.ts`):** Single outbound HTTP module in `architecture/src/lib/knowledge/` taking an injected `CredentialReader` (never a raw token string on constructor options), `AbortSignal.timeout(15_000)`, `jev_classify_request/v1`, and optional bounded `neighborhoodKeys` (<= 16).
  4. **Labeled Calibration Set + Metrics (`fixtures/k2-calibration-set.v1.json`, `calibration-metrics.ts`):** Metadata-only calibration suite scoring Brier Score, 5-bin ECE, and Band-1 abstention accuracy against prefilter baseline; lane refuses (`calibration_below_threshold`) unless passing operator minimum.
  5. **3-Band K3 Triage (`result-validation.ts`, `admission-classification.ts`, `publication-bridge.ts`, `candidate-receipt-persistence.ts`):** Validates `CalibratedProbability` (`pCalibrated`, `uncertainty`, `classDistribution`, `calibrationProfileId`), ensures deterministic `exact_duplicate` and `conflict_or_ambiguous` always beat `pCalibrated`, keeps `authorityGranted === false`, and adds Migration 49 (`p_calibrated`, `uncertainty`, `calibration_profile_id`, `choice_reason_code` on `knowledge_candidate_receipts`, updating `KNOWLEDGE_CANDIDATE_RECEIPT_COLUMNS` and `candidate-receipt-persistence.test.ts`).

### 6.2 Multi-Harness Small-Model ACP Pilot (`WP-11`)
- Generalizes `k2-grok-stand-in.ts` into `k2-acp-adapter.ts` (`'grok-build' | 'cursor-agent' | 'agy'`) and updates `createConfiguredK2Adapter` (`k2-adapter-config.ts`, solely owned by `WP-11`) + `k2-adapter-config.test.ts` + `package.json` `"test"` glob (`scripts/evals/**/__tests__/*.test.ts`).
- **Pilot Coverage:**
  - Always runs `fake-ACP` deterministic suite in `npm test` (testing H1–H4, `session/request_permission` → `cancelled`, `>= 12_000ms` pacing, `CONCURRENCY = 1`, `429` 1-strike abort).
  - Live opt-in `--confirm-low-volume-pilot` runs sequentially on `cursor-agent` (cheapest advertised fast model), `grok-build` (no `--always-approve`), and **strictly FIFO-guarded `agy`** (`gemini-4-hydrogen` only when `pgrep -x agy` confirms 0 other `agy` sessions running, `<= 10` capsules, `<= 2_048` prompt bytes, 1-strike circuit breaker on `429`/`quota`/`auth_required`).

---

## 7. File-Ownership Consistency & Intentionally Shared Serialized Files

### 7.1 Zero Unserialized Overlap Guarantee
- **Cross-Actor (`Gemini` vs `Cursor`):** **Zero shared files** across parallel lanes.
- **Unserialized Same-Actor Overlap:** **Zero** (`Gemini` lane is strictly serialized `WP-02` → `WP-03` → `WP-04` → `WP-05` → `WP-06` → `WP-09` → `WP-10` → `WP-11` → `WP-12` → `WP-18`; `Cursor` lane is serialized `WP-07` → `WP-08` → `WP-13` → `WP-14` → `WP-15` → `WP-16` → `WP-17`, and every cross-lane dependency in `WP-08`/`WP-11`/`WP-14`/`WP-15`/`WP-16`/`WP-17` waits for explicit `depends_on` + incremental merge to `integration/nous-desktop`).

### 7.2 Intentionally Shared Files (Strictly Serialized by `depends_on`)

| Shared File | Serialized Writers (Exact Chain) | How Serialized |
|---|---|---|
| `src-tauri/src/acp/mod.rs` | `WP-01` → `WP-04` → `WP-05` → `WP-06` → `WP-12` | Strictly linear `Gemini` chain (`WP-01 -> WP-02 -> WP-03 -> WP-04 -> WP-05 -> WP-06 -> WP-09 -> WP-10 -> WP-11 -> WP-12`); each merges into `integration/nous-desktop` before next starts. |
| `src-tauri/src/acp/protocol.rs` | `WP-01` → `WP-04` → `WP-05` | Linear `Gemini` chain `WP-01 -> ... -> WP-04 -> WP-05`. |
| `src-tauri/src/acp/harnesses/grok.rs` | `WP-01` → `WP-05` | `WP-01` created driver scaffold; `WP-05` completes `_x.ai/*` & drops `--always-approve` (`WP-01 -> ... -> WP-05`). |
| `src-tauri/src/acp/harnesses/agy.rs` | `WP-01` → `WP-06` | `WP-01` created driver scaffold; `WP-06` wires full driver + K5 bridge (`WP-01 -> ... -> WP-06`). |
| `src-tauri/src/acp/harnesses/cursor.rs` & `src-tauri/src/acp/harnesses/mod.rs` | `WP-01` → `WP-07` | `WP-01` created driver + trait; `WP-07` completes auth readiness, advertised `configOptions`/modes & replay (`WP-01 -> WP-02 -> WP-07`). |
| `src-tauri/src/lib.rs` | `WP-09` → `WP-12` | Linear `Gemini` chain `WP-09 -> WP-10 -> WP-11 -> WP-12` (`WP-09` exposes `pub mod brand;`; `WP-12` adds `pub mod keychain; pub mod settings_store;`). |
| `src/lib/acp-types.ts` | `WP-01` → `WP-05` | `WP-05` extends DTOs after `WP-01`; downstream Cursor UI (`WP-13`+) reads frozen types only. |
| `src/lib/acp-desk.ts` | `WP-13` → `WP-14` → `WP-15` → `WP-17` | Strictly linear `Cursor` chain `WP-13 -> WP-14 -> WP-15 -> WP-16 -> WP-17`, each gated by Gemini review + merge to `integration/nous-desktop`. |
| `src/components/workspace/AgentDesk.tsx` | `WP-13` → `WP-14` → `WP-15` → `WP-17` | Strictly linear `Cursor` chain `WP-13 -> WP-14 -> WP-15 -> WP-17`. |
| `src/components/workspace/AgentToolCard.tsx` | `WP-14` → `WP-15` | `WP-14` implements 5 tool states & file pills; `WP-15` binds edited-file click handler to open `AgentDiffDrawer` (`WP-14 -> WP-15`). |
| `architecture/src/lib/integrations/__tests__/acp-activity.test.ts` | `WP-02` → `WP-04` | `WP-02` lands `acp-activity.ts` (`provider_fallback` & `permission_decided` schemas) + TS contract tests; `WP-04` adds Rust emission compatibility assertions (`WP-02 -> WP-03 -> WP-04`). |
| `architecture/src/__tests__/guards/permission-policy-host-only.test.ts` | `WP-02` → `WP-04` | `WP-02` creates guard permitting transitional `protocol.rs`; `WP-04` extracts policy to `permissions.rs` and tightens guard to `permissions.rs` only. |
| `AGENTS.md`, `README.md`, `docs/product/NOUS_DEFINITION_OF_DONE.md`, `docs/product/NOUS_LIVING_PRD.md` | `WP-02` → `WP-09` (48 mig) → `WP-10` (49 mig) → `WP-18` (final reconcile) | Strictly linear `Gemini` chain `WP-02 -> ... -> WP-09 -> WP-10 -> ... -> WP-18`; `acceptance-harness-guard.test.ts` dynamically counts migrations and verifies all 6 `migrationCountSurfaces` stay synced. |
| `docs/plans/NOUS_MASTER_PLAN.md`, `docs/architecture/NOUS_LIVING_ARCHITECTURE.md` | `WP-09` (48 mig) → `WP-10` (49 mig) → `WP-18` (final reconcile) | Linear `Gemini` chain `WP-09 -> WP-10 -> ... -> WP-18`. |

*(Notice: `k2-adapter-config.ts` is owned EXCLUSIVELY by `WP-11`; `src-tauri/src/acp/provider_env.rs` is owned EXCLUSIVELY by `WP-12`; `src-tauri/build.rs`, `src-tauri/capabilities/operator.json`, and `src-tauri/src/bin/nous-host.rs` are NOT touched after `WP-01` thanks to `src-tauri/src/acp/commands/<feature>.rs`.)*

---

## 8. Risk Register & Gemini 18-Point Code Review Procedure

### 8.1 Key Risks & Plan v2 Mitigations

| ID | Risk | Mitigation |
|---|---|---|
| **R1** | Two `agy` processes colliding or violating subscription quota | `SCHEDULE.md` hard-enforces single-`agy` FIFO (`MAX_AGY_PROCESSES = 1`); `WP-11` checks `pgrep -x agy` before live `gemini-4-hydrogen` pilot, enforces 12s+ jitter, `<= 10` capsules, and 1-strike circuit breaker. |
| **R2** | Stale branch divergence between Gemini and Cursor | Sync Gate A pushes `63d3325` and aligns both branches onto `integration/nous-desktop`; every passed WP merges incrementally before dependent dispatch. |
| **R3** | Secret leakage from OS keychain or env vars into WebView/PostgreSQL/logs | `CredentialReader` / `keychain.rs` expose only `configured` bool + source enum; custom `Debug` prints `<redacted>`; `G3` + `G4` guards scan all responses, files, logs, and `nous_events` for `SENTINEL`. |
| **R4** | Symlink/junction or Windows drive escape in `path_in_workspace` | `WP-04` canonicalizes workspace root and deepest existing ancestor, blocks `..`/UNC/cross-drive/symlinks, permits valid `C:\...` inside `cwd`, and prompts user on pathless shell commands (`WP-04` + `WP-15`). |
| **R5** | Blocking `acp` stdout reader while waiting on user permission | `WP-04` routes `session/request_permission` off the reader loop onto an async/thread pending map (`60s` safe timeout → `cancelled`). |
| **R6** | `acceptance-harness-guard.test.ts` or `legacy-branding-docs-removed.test.ts` failing on doc/migration updates | `WP-02`, `WP-09`, `WP-10`, `WP-18` preserve all mandatory receipt strings and update `<N> migrations` atomically across all 6 `migrationCountSurfaces`. |
| **R7** | Stale `dist/` embedded inside Tauri binary | Every desktop build/test step runs `npm run build` strictly before `cargo build`. |

### 8.2 Gemini's Mandatory Per-WP Code Review Procedure (Cursor WPs)

Queued into the single `agy` FIFO queue after each Cursor WP (`WP-07`, `WP-08`, `WP-13`, `WP-14`, `WP-15`, `WP-16`, `WP-17`):
1. **Scope & Surgicality (`A1`–`A4`):** `git status -sb`, `git diff --stat`, `git diff --check`; every changed path strictly in `owned_paths`; zero unrequested dependencies or speculative wrappers; TypeScript `erasableSyntaxOnly` + `verbatimModuleSyntax` intact.
2. **Authority & Data/Secret Safety (`B1`–`B4`):** Zero prompts, transcripts, thinking text, diff hunks, file bodies, raw permission requests, or secrets in `acp-activity.ts`, `nous_events`, `localStorage`, error messages, or logs; `npm run security:audit` clean; fail closed on missing CLI / `auth_required` / outage.
3. **Rust / Tauri v2 / ACP Correctness (`C1`–`C4`):** Non-blocking permission pending map off stdout reader; canonicalized path containment + secret-file block; new IPC commands live cleanly in `src-tauri/src/acp/commands/<feature>.rs` (matching `build.rs` `discover_acp_command_modules`); child reap + bounded redacted stderr preserved.
4. **UI/UX & T3 Parity (`D1`–`D4`):** Unified `WorkPage` in Tauri; full T3 Settings parity (toggles, secret literal vs env-ref, env-wins override indicator, permission switches, auto-fallback toggle, global/project scope, diagnostics); dark/light themes + keyboard/ARIA intact; all 6 rail pages working.
5. **Proof Sufficiency (`E1`–`E2`):** Post-edit tests/typecheck/build/clippy/screenshots pass with 0 skips and exact observed counts; return `PASS`, `REWORK_REQUIRED` (<= 2 attempts before `BLOCKED`), or `FOLLOW_UP_WP`.

---

## Carbon dissent (non-binding)

Per owner instructions, Decisions **A–C** and **1–10** are applied verbatim throughout this plan (`WP-02`–`WP-18`). The following two architectural notes are recorded non-bindingly for future consideration without altering any WP scope or owner decision:

1. **Non-Binding Note on Decision 2 (`Env wins over keychain`):**
   - *Plan Status:* Implemented unconditionally in `WP-12` and `WP-16` (`process.env` overrides OS keychain).
   - *Concern:* On developer workstations, an inherited shell export (e.g. a forgotten `XAI_API_KEY` or `GEMINI_API_KEY` in `.zshrc`) silently shadows a key the operator explicitly saved into the OS keychain via Settings UI, and remains readable via `/proc/<pid>/environ`.
   - *Built-In Mitigation:* `WP-12` exposes `activeSource: 'env' | 'keychain' | 'cli_login' | 'none'` and `envShadowingKeychain: boolean`, and `WP-16` displays an explicit amber `"Overridden by env var (<VAR>)"` indicator on the provider card so the override is always unmistakable.

2. **Non-Binding Note on Decision 1 (`Automatic provider fallback IS allowed`):**
   - *Plan Status:* Implemented unconditionally as a visible, toggleable, and receipt-recorded policy in `WP-02`, `WP-12`, `WP-16`, and `WP-17`.
   - *Concern:* Under Decision C (`CalibratedProbability`), Brier Score / ECE thresholds in `WP-10` and `WP-11` are calibrated against a specific `(model, calibrationProfileId)` pair. Automatically switching to a fallback provider mid-pipeline mixes uncalibrated probability outputs into K3's 3-band thresholds (`< 0.50` / `0.50..0.85` / `>= 0.85`), risking over-confident Band 3 routing if the secondary model has different confidence bias.
   - *Built-In Mitigation:* `WP-10` and `WP-12` bind each fallback event to the target provider's own `calibrationProfileId` and require K3 (`classifyKnowledgeAdmission`) to force Band 1 `discussion_required` (`awaiting_review`) whenever a fallback target has no passing calibration receipt on the active corpus.
