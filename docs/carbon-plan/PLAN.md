# Nous Desktop & ACP Control Plane — Carbon Master Implementation Plan (v2.1)

- **Plan Version:** `v2.1` (`2026-12-07`, Asia/Jakarta WIB)
- **Author:** Gemini / Carbon (`agy` Orchestrator — Lead Architect)
- **Verified Codebase Base:** **WP-01 (published `2dc0d1a`; tree `4ae17a4`)** on GitHub PR #18 (`origin/gemini/agy-harness`; full tree `4ae17a42f6b77a4218aa4554a62f1af51910fbb5`; Plan v1 published `c9a7c9b`; Plan v2 published `e4848b5`, tree `077d9620da8a330e2ae2e56ab9b60f29dd94334c`).
- **PR #17 Base & Remote Posture:** `origin/cursor/tauri-host-run-8247` sits at `044d98d51a78a8723e00e628c059f3614e258531` with PR #17 targeting **`docs/tauri-host-direction`** (~41 commits ahead of `main`, NOT `main`). `integration/nous-desktop` does **not** exist on `origin` yet and is created at Sync Gate A; final landing from `integration/nous-desktop` / PR #17 to `main` is tracked as Open Owner Question `OQ-6`.
- **Shared Integration Branch:** `integration/nous-desktop` (created at Sync Gate A; every reviewed-green WP merges here incrementally)
- **Active Implementation Branches:** `gemini/agy-harness` (`Gemini` code WPs) and `cursor/tauri-host-run-8247` (`Cursor` harness/UI WPs), aligned via tree identity (`git rev-parse <ref>^{tree}`) and incremental merges from `integration/nous-desktop`
- **Pinned External T3 Reference:** `github.com/pingdotgg/t3code` at commit `734ca3feeb356a3525439d52c8890bd5cee7f3b7` (cited strictly as `t3code@734ca3f:<path>`)
- **Tracked Review & Decision Inputs:** [`./inputs/adit-decisions.md`](./inputs/adit-decisions.md), [`./inputs/randomx-review.md`](./inputs/randomx-review.md), [`./inputs/randomx-review-v2.md`](./inputs/randomx-review-v2.md), [`./inputs/doc-revisions.md`](./inputs/doc-revisions.md)
- **Companion Deliverables:**
  - [`SCHEDULE.md`](./SCHEDULE.md) — Strict single-`agy` FIFO queue, tree-identity Sync Gate A, rework merge-integration + delta re-review, and clean-worktree hourly checks
  - [`REPORT-TEMPLATE.md`](./REPORT-TEMPLATE.md) — Live 19-node Mermaid work-graph report, review ledger, and subscription/calibration meter
  - [`WP-01.md`](./WP-01.md)–[`WP-18.md`](./WP-18.md) (with [`WP-06a.md`](./WP-06a.md) & [`WP-06b.md`](./WP-06b.md)) — Ordered single-run Work Packages with strict ownership headers and verifiable gates

---

## v2.1 Changelog (vs Plan v2 published `e4848b5`; tree `077d962`)

| Item | Accept / Dissent | Where Applied (WP / Section) | Reason (if Dissent) |
|---|---|---|---|
| **Item 1 (HIGH)** — K2 keychain seam (Tauri resolves secret + settings and injects into K2 child spawn env; injectable `createConfiguredK2Adapter(env, { credentialReader, settings })`; `jev` card `adapter`/`endpoint`/`selectedModel` fields) | `ACCEPT` | `PLAN.md` §4, §6.1, §7.2; `WP-02`, `WP-10`, `WP-11`, `WP-12`, `WP-16` | — |
| **Item 2 (HIGH)** — Rust headless smoke entry (`src-tauri/tests/acp_real_turn.rs`) owned by `WP-08` and serialized `[dev-dependencies]` edits in `src-tauri/Cargo.toml` (`WP-04` → `WP-08` → `WP-12`) | `ACCEPT` | `PLAN.md` §3.4, §5 Rule 9, §7.2; `WP-04`, `WP-08`, `WP-12` | — |
| **Item 3 (HIGH)** — Replace stale local-only wording & dead commit SHA pins with tree identity (`git rev-parse <ref>^{tree}`) + published `WP-01 (published 2dc0d1a; tree 4ae17a4)` on PR #18; document PR #17 base `docs/tauri-host-direction` and open landing path `OQ-6` | `ACCEPT` | `PLAN.md` Header, §1.3, §2.1, §3.2, `Open owner questions` (`OQ-6`); `SCHEDULE.md` §1, §5; `REPORT-TEMPLATE.md`; `WP-01`, `WP-18` | — |
| **Item 4 (HIGH)** — No live `agy` pilot inside FIFO (`deferred = PASS`, manual post-FIFO on Adit's go); drop `agy` from `NOUS_K2_ADAPTER` & K2 pilots; kill stalled `agy` process before single retry; run Loop-2 `cargo check` only on clean `integration/nous-desktop` worktree; remove stale login tmux note | `ACCEPT` | `PLAN.md` §1.1, §2.2, §6.2, §8.1; `SCHEDULE.md` §2, §4, §5, §6; `REPORT-TEMPLATE.md` §2, §5; `WP-06b`, `WP-11`, `WP-18` | — |
| **Item 5 (MED)** — Reconcile DoD/WP-04 policy authority (operator-window IPC only, `permission_policy_changed` fact); hydrate `permissions.rs` from `settings_store.rs` at startup; add 30m / 25-use expiry + bounded facts to `'Always allow in thread'` | `ACCEPT` | `PLAN.md` §3.1; `WP-02`, `WP-04`, `WP-12`, `WP-15`, `WP-16` | — |
| **Item 6 (MED)** — Hardened `git` flags (`-c core.fsmonitor=false -c core.hooksPath=/dev/null -c protocol.allow=never`, `--no-ext-diff --no-textconv`, `GIT_CONFIG_NOSYSTEM=1`, `--`), leading-dash refusal, and malicious-`.git/config` unit test | `ACCEPT` | `PLAN.md` §3.1, §8.1, §8.2; `WP-15` | — |
| **Item 7 (MED)** — Move all 5 undeclared design choices (`autoFallbackEnabled` default, `claude-*` stripping on `agy`, `.env*`/`*.pem` deny vs ask, cross-vendor desk prompt replay, env-only `NOUS_KEYCHAIN_DISABLE`/`NOUS_AGY_AUTH_MODE`) plus `PR #17` landing path (`OQ-6`) to `## Open owner questions` and mark dependent WP steps `blocked-on-owner (default off/safe until answered)` | `ACCEPT` | `PLAN.md` `Open owner questions` (`OQ-1`–`OQ-6`); `WP-02`, `WP-04`, `WP-06b`, `WP-12`, `WP-14`, `WP-16`, `WP-17`, `WP-18` | — |
| **Item 8 (MED)** — Pin per-OS `keyring` v3 target features; test real cross-process `set` → new process `get` on Linux Secret Service; mark Windows/macOS keychains unproven on native hardware in DoD | `ACCEPT` | `PLAN.md` §4, §8.1; `WP-02`, `WP-12`, `WP-18` | — |
| **Item 9 (LOW)** — Remove aborted prose in `WP-10`; record sample count `n`, enforce `n >= n_min` (`100`, `>= 10`/bin for ECE) + 95% CIs, keep calibrated triage default-off | `ACCEPT` | `PLAN.md` §6.1; `WP-10` | — |
| **Item 10 (LOW)** — Create tracked exact copies under `docs/carbon-plan/inputs/` and cite them there instead of untracked local inputs | `ACCEPT` | `docs/carbon-plan/inputs/*`; `PLAN.md` Header, §1.2; `WP-02` | — |
| **Item 11 (LOW)** — Specify merge-`integration/nous-desktop` + delta re-review for Cursor rework; guard that zero spawn args contain `"login"` | `ACCEPT` | `PLAN.md` §3.2, §5, §8.2; `SCHEDULE.md` §2, §3, §5; `WP-02`, `WP-05`, `WP-06b`, `WP-07`, `WP-11`, `WP-12`, `WP-13` | — |
| **Sequencing** — Split `WP-06` into `WP-06a` (harness-neutral `configOptions` + K5 bridge after `WP-05`) and `WP-06b` (`agy` driver after `WP-12` before `WP-18`); let `WP-13` start on wire fixtures after `WP-03`+`WP-07` and merge only after `WP-08` `PASS`; use `WP-16 → 17 → 18` `agy`-idle tail for queued reviews | `ACCEPT` | `PLAN.md` §3.3, §3.4, §7; `SCHEDULE.md` §4, §6; `REPORT-TEMPLATE.md` §1, §2; `WP-06a`, `WP-06b`, `WP-08`, `WP-09`, `WP-11`, `WP-12`, `WP-13`, `WP-14`, `WP-17`, `WP-18` | — |
| **Dissent mitigations** — Add closed `activeSource` enum to K2 receipts, session-start facts & Diagnostics; empty env never shadows; auto-fallback requires passing calibration receipt for K2 target (fail closed), max 1 hop, 5m cooldown, no ping-pong, and per-project consent for cross-vendor desk replay | `ACCEPT` | `PLAN.md` §3.1, §4, §6, `Carbon dissent`; `WP-02`, `WP-05`, `WP-06b`, `WP-07`, `WP-09`, `WP-10`, `WP-11`, `WP-12`, `WP-16`, `WP-17` | — |

---

## v2 Changelog (Historical — vs Plan v1 published `c9a7c9b`)

| What Changed in v2 | Randomx Review Item / Owner Decision Addressed |
|---|---|
| Added early single-commit `WP-02` amending DoD `2.3`, PRD `2.2`, `README.md`, `AGENTS.md`, `NOUS_TAURI_HOST_ADAPTER_V1.md`, `acp-activity.ts`, and confinement guard tests *before* any dependent code WP (`WP-03`..`WP-18`). | Randomx `#1` (CRITICAL), `#2` (HIGH), `#7` (MED); Decisions `A`, `B`, `C`, `1`–`9` |
| Re-based all source citations onto **WP-01 (published `2dc0d1a`; tree `4ae17a4`)**, replaced line-number references with symbol citations, and pinned external T3 references to `t3code@734ca3f:<path>`. | Randomx `#3` (HIGH), `#6` (MED) |
| Replaced end-of-program big-bang merge with incremental per-WP merges onto `integration/nous-desktop`; Sync Gate A aligns `integration/nous-desktop`, `gemini/agy-harness`, and `cursor/tauri-host-run-8247`. | Randomx v1 incremental integration & branch hygiene |
| Enforced strict `agy` FIFO (`MAX_AGY_PROCESSES = 1`), serialized Gemini WPs and Cursor reviews into one queue, banned `agy login`, and halted immediately on `auth_required`. | Randomx `#4` (HIGH) |
| Eliminated file-ownership collisions using `src-tauri/src/acp/commands/<feature>.rs` drop-in hook (`build.rs` `discover_acp_command_modules`), `src-tauri/src/acp/provider_env.rs`, and single owner `WP-11` for `k2-adapter-config.ts`. | Randomx `#5` (MED) |
| Added new WPs: `WP-03` (`AcpRuntime` vs `HostControlAdapter` ADR), `WP-05` (Grok `_x.ai/*` & ACP v2 `messageId`), `WP-08` (Cursor real-turn smoke), `WP-09` (non-breaking rebrand aliasing), `WP-12` (Rust OS keychain + settings backend), and `WP-16` (T3 Settings UI). | Randomx `#7` (MED), `#8` (LOW); Decisions `A`, `B`, `1`–`10` |
| Fixed `path_in_workspace` & `permission_result` (`WP-04`): canonicalize workspace/targets, block symlinks/junctions/`..`/UNC/cross-drive escapes, allow valid Windows drive paths inside `cwd`, prompt interactively for pathless commands, and drop Grok `--always-approve` (`WP-05`). | Randomx `#2` (HIGH); Decisions `B`, `5`, `6` |

---

## Open owner questions

The following six policy/routing questions are **not** settled in [`./inputs/adit-decisions.md`](./inputs/adit-decisions.md). Gemini/Carbon does **not** decide them; every dependent WP step is explicitly marked **`blocked-on-owner (default off/safe until answered)`** and builds behind the safe default below until Adit responds:

| ID | Question | Recommended Default | One-Line Tradeoff | Dependent WPs (`blocked-on-owner`) |
|---|---|---|---|---|
| **OQ-1** | Should `fallback.autoFallbackEnabled` ship `false` (explicit opt-in) or `true` on fresh installs (`WP-12` / `WP-16`)? | `false` (`off`) | Shipping `false` prevents unexpected vendor/cost switches on first failure, at the cost of requiring one Settings toggle before auto-fallback activates. | `WP-02` (DoD wording), `WP-12`, `WP-16` |
| **OQ-2** | Should `AgyDriver` and `ProviderModelsSection` strip/hide `claude-*` choices from `agy`'s advertised `configOptions`, or show every model `agy` advertises verbatim under Decision `7`? | `hideThirdPartyAgyModels = true` (hide `claude-*` on `agy`) | Hiding `claude-*` keeps `agy` sessions on Gemini/Orchestrator quotas cleanly, whereas Decision `7` verbatim listing preserves cross-provider access through `agy` when desired. | `WP-06b`, `WP-14`, `WP-16` |
| **OQ-3** | For in-workspace sensitive files (`.env*`, `*.pem`, `*.key`, `*secret*`, `*credentials*`), after excluding them from workspace auto-allow, should `WP-04` **hard-deny** (`Denied`) or **ask the user** (`AskUser` with 60s cancel timeout)? | `AskUser` (never auto-allow; 60s timeout → `cancelled`) | Interactive prompt lets an operator explicitly read `.env.example` or verify config when needed without silent exfiltration, whereas hard-deny eliminates accidental click-through exposure. | `WP-02` (§7b), `WP-04`, `WP-12`, `WP-16` |
| **OQ-4** | May ACP desk automatic fallback replay the user's unsent/active prompt and local workspace context to a **different vendor** (e.g. `grok-build` → `cursor-agent`), or only after explicit per-project consent (`crossVendorFallbackConsent`)? | `crossVendorFallbackConsent = false` per project (block cross-vendor desk replay without opt-in) | Requiring per-project consent stops unapproved prompt/code egress to a second vendor, while true auto-replay reduces manual retry clicks after a mid-turn outage. | `WP-12`, `WP-16`, `WP-17` |
| **OQ-5** | Under Decision `10` ("every behavior gets a visible toggle; nothing env-only and invisible"), should `NOUS_KEYCHAIN_DISABLE` and `NOUS_AGY_AUTH_MODE` become visible UI settings (`useOsKeychain`, `authMode`) with env acting solely as a badged override? | Visible toggles (`useOsKeychain = true`, `authMode = 'cli_login'`) + badged env override only | Visible toggles honor Decision `10` open-source transparency and prevent hidden CI/debug drift, at the expense of two extra controls in Settings. | `WP-06b`, `WP-12`, `WP-16` |
| **OQ-6** | Since PR #17 (`origin/cursor/tauri-host-run-8247`) has base **`docs/tauri-host-direction`** (~41 commits ahead of `main`) rather than `main`, what is the final post-`WP-18` landing path from `integration/nous-desktop` → `main` (merge via PR #17 into `docs/tauri-host-direction` then a single consolidation PR to `main`, or target `main` directly)? | Converge at `integration/nous-desktop` → merge PR #17 to `docs/tauri-host-direction` → one owner-approved PR to `main` | Consolidating on `docs/tauri-host-direction` first avoids re-resolving ~41 intermediate commits on `main`, whereas a direct `main` PR bypasses that intermediate branch if ready to ship immediately. | `WP-18` (and `SCHEDULE.md` post-`WP-18` sign-off) |

---

## 1. Owner Intent, Ratified Decisions & 4-Actor Operating Model

### 1.1 Verbatim Owner Messages & Decoded Intent (Adit)

> **Adit message 1:** "Dah gw approved lu kexnya butuh schedule deh jalanin deh schedule buat ngerjain ini sampe beres beneran thinking jalan itu tauri bener bener gw pengin jalan semua dimana lu tanya gke carbon aja kalau ini gimana bagusnyabbuat plannya gmna pengerjaannya gimana apa perlu audit dulu nggak dan pengerjaan rapinya gimana dari sisi skill gimana skrng superpower apa udah harus gari karphatiy aja biar bagus dan rapi ini tanya intinya gw btuh plannya carbon nentuin arahnya buat k3 atau k2 yang d bilang gak bisa silahkan bisa d uji coba pake model masing masing gpakenmodel terkecil biar jadi probabilitas aja dulu jangan maksa pake subscribtion uji coba malah nanti ke blockir intinya uji coba pake acp dulu aja isitu tapi siapin konfigurasi buat byoknya lalu gw btuh juga jelas thinkingnya ngapain buka apa aja diffnya apaa itu kan ada smua ada shanya juga disitu ini tasknya panjang kasih carbon langsung aja tapi cek dulu dia gawe nggak kalau dia kerja ya BKIN kex chat baru sambil mantap dan schedule harus ada konsepnya gini lu tuh aggregator gak usah kerja fokus lu cuman 1. Fokus ngsh tau ke si carbon buat nyelesein ini bkin plan implementasi sama dia kerjain pake orchestration di pimpin carbon 2.lu juga cuman nyuruh cursor ngerjain plannya yang dari carbon di pecah satu implementasi cursor doang dan ui ux di terapin 3.plan utama aplikasi cuman boleh sama carbon orchestration agy aja dia model kuat 4.gw mantau dan mutusin hasil yang Lu kerjain lu report bagus nggaknya 5.schedular harus ada buat mantau ini gw akan istirahat besok gw cek ..."

> **Adit message 2:** "Baca lagi bro cursor implementasi cursor agy ttp di pegang Gemini. Plan utama Gemini. Cursor selesain cursor doang. Agy sama Gemini bngerjain juga code review dari cursor juga Gemini plan hasil cursor pengecekan Gemini agy Gemini carbon juga dengan orchestration ngerjainnya lalu report hasil grafik kerjaan apa aja harus terarah apa aja dan harus pake schedule bahkan prompt gw ini banyak lu gak Nerima semua kan dua prompt ini mending lu kasih agy deh dua ini biar di pecah dan makd gw apaan jadi lu tau"

| Owner Intent Clause | Plan v2.1 Implementation |
|---|---|
| *End-to-end working Tauri desktop + visible thinking + opened files + diffs + commit SHAs* | Unified `WorkPage` + T3 sidebar (`WP-13`), live thinking timer + grouped reads + 5-state tool/plan cards (`WP-14`), transient Git Diff Drawer (hardened against `.git/config` RCE) + `baseSha`/`headSha` tracker (`WP-15`), `Recorded in Nous` deep links (`WP-17`), and windowed Tauri E2E smoke (`WP-18`). |
| *Karpathy coding discipline over heavy in-WP ceremony* | Macro coordination follows `SUBAGENTS.md`; micro WP execution follows the **Karpathy-for-Nous 10-Rule Execution Card** (§5). |
| *Empirical K2/K3 test with smallest models as calibrated probabilities + BYOK ready* | `WP-10` adds deterministic prefilter, labeled calibration set (`n`, `n_min`, 95% CI, default-off), `CalibratedProbability` 3-band triage, and `activeSource` receipt column; `WP-11` tests `fake-ACP`, `cursor-agent`, and `grok-build` (**no `agy` batch K2 pilot inside FIFO**); `WP-12`/`WP-16` add OS keychain BYOK + T3 settings toggles. |
| *Strict FIFO coordination & `agy` subscription protection* | **Only ONE `agy` process may ever run at a time** (`MAX_AGY_PROCESSES = 1`), zero live `agy` pilot runs execute inside FIFO (`deferred = PASS`; manual post-FIFO on Adit's go), and queued Cursor reviews use the `WP-16 → WP-17 → WP-18` `agy`-idle tail (`SCHEDULE.md`). |

### 1.2 Ratified Owner Decisions (`A`–`C`, `1`–`10` — Final, Not Re-Decided)

All owner answers in [`./inputs/adit-decisions.md`](./inputs/adit-decisions.md) are **applied unconditionally** across `WP-02`–`WP-18` (undeclared policy choices stay in `## Open owner questions`, and architectural risk notes + mitigations appear in `## Carbon dissent (non-binding)`):

- **Decision A (BYOK & Model Choice):** Nous is caller of record for its own K2/Jev semantic lane (`B1`), may store provider keys in the **OS keychain** (never plaintext keyfiles; UI/APIs expose only a `configured` boolean + `activeSource` indicator), and may choose models from declared/advertised lists through one confined module (`k2-model-selection.ts`). Amend DoD `D10`/`B1`, PRD `R15`, and add confinement guards in `WP-02`.
- **Decision B (Host-Owned Workspace Permissions):** Auto-allow inside the canonicalized workspace folder (when workspace auto-allow toggle is enabled), deny outside/escapes; the Rust/Tauri ACP client decides (never Nous core, MCP, or TypeScript services; operator-window IPC only). Never store raw permission requests (paths, commands, titles, `rawInput`, `optionId`) in `nous_events`—record bounded facts (`permission_decided`, `permission_policy_changed`) only (`WP-02`, `WP-04`).
- **Decision C (`Jev` / K2 Architecture):** `Jev` is an LLM lane in the K2/K3 slot behind `K2SemanticAdapter` paired with a **deterministic prefilter** and a **versioned metadata-only labeled calibration set** (`WP-10`).
- **Decision 1 (Visible/Recorded Provider Fallback):** Automatic fallback between declared providers **IS allowed** when **visible, toggleable, bounded, and recorded** (`provider_fallback` event + receipt metadata; default `autoFallbackEnabled = false` per `OQ-1`, passing K2 calibration target gate, 1-hop limit, 5-min cooldown, no ping-pong, and per-project `crossVendorFallbackConsent` per `OQ-4`).
- **Decision 2 (Precedence):** **Non-empty trimmed** process **environment variable wins over OS keychain**; empty/whitespace env vars never shadow (`WP-05`, `WP-06b`, `WP-07`, `WP-09`, `WP-11`, `WP-12`, `WP-16`).
- **Decision 3 (Headless Linux):** When no OS keyring / Secret Service D-Bus session is available, **env only—no plaintext keyfile fallback** (`WP-12`).
- **Decision 4 (Keychain Owner):** **Rust (Tauri host) owns OS keychain access** via per-OS native `keyring` v3 backends (`providers.secrets.json` forbidden). For the Node K2 worker, Tauri resolves the Jev secret + settings and injects them strictly into the spawned one-shot child `Command` env (`WP-12`), while `WP-11` makes `createConfiguredK2Adapter(env, { credentialReader, settings })` injectable.
- **Decision 5 (Pathless Shell Commands):** Commands/requests without a resolvable workspace path **ask the user** via non-blocking interactive permission prompt (`permission_pending`, `WP-04`, `WP-15`).
- **Decision 6 (Grok Approval Parity):** Remove `--always-approve` from `GrokDriver` (`WP-05`) and `k2-grok-stand-in.ts` (`WP-11`); Grok follows the exact same permission policy (`WP-04`).
- **Decision 7 (Model Catalog):** Model lists come strictly from what each harness advertises (`session/new` / `session/load` `configOptions` and `availableModels`)—zero live network discovery (`WP-06a`, `WP-06b`, `WP-07`, `WP-14`, `WP-16`).
- **Decision 8 (Optional Harness Keys + Native CLI Login Parity):** Harness keys (`XAI_API_KEY`, `CURSOR_API_KEY`, `GEMINI_API_KEY`) may optionally live in the OS keychain while existing CLI logins (`grok login`, `cursor-agent login`, `agy acp`) continue working uninterrupted (`WP-05`, `WP-06b`, `WP-07`, `WP-12`, `WP-16`).
- **Decision 9 (DoD Restructuring):** Add `H0-ACP` section and `B1`/`H0-ACP` status rows to `NOUS_DEFINITION_OF_DONE.md` and fix chronological DoD changelog ordering while keeping all `acceptance-harness-guard.test.ts` required strings intact (`WP-02`).
- **Decision 10 (T3-Style Settings & Toggles):** Expose every owner-decided toggle (provider `enabled`, `binaryPath`, `launchArgs`, `authMode`, `useOsKeychain`, `apiKey` literal vs env-ref with `activeSource` badge and env-wins warning, `jev` `adapter`/`endpoint`/`selectedModel`, advertised models, workspace auto-allow + ask-for-pathless switches, auto-fallback + per-project consent toggles, global vs project scope inheritance, and diagnostics) modeled on `t3code@734ca3f` (`WP-12` Rust backend, `WP-16` Cursor UI).

### 1.3 Strict 4-Actor Role Split

| Actor | Owns | Explicitly Forbidden |
|---|---|---|
| **1. Adit (Owner / PM Authority)** | Approves Sync Gate A (`origin/integration/nous-desktop` alignment via `^{tree}`), answers `OQ-1`–`OQ-6`, monitors `REPORT-TEMPLATE.md` digests, handles expired CLI logins (`auth_required`), optionally authorizes manual post-FIFO live `agy` check, approves final PR #17 / `main` landing (`OQ-6`). | Day-to-day WP orchestration. |
| **2. Outer Aggregator / Scheduler** | Enforces **single-`agy` FIFO (`MAX_AGY_PROCESSES = 1`)**, kills any stalled `agy` process before retry, runs hourly `cargo check` ONLY on clean `integration/nous-desktop` worktree, dispatches WPs in DAG order, merges passed WPs into `integration/nous-desktop`, compiles `REPORT-TEMPLATE.md`, escalates `auth_required` / `429` immediately. | Writing application code directly, launching concurrent `agy` processes, running live `agy` inside FIFO, skipping Gemini review of Cursor WPs. |
| **3. Gemini / Carbon (`agy` Orchestrator)** | Sole author of `docs/carbon-plan/*`; implements all Rust core, docs/guards, Grok, neutral ACP options/K5 bridge, rebrand aliasing, K2/K3, Keychain/Settings backend, `agy` driver (`WP-06b` mock-only), and final integration (`WP-01`–`WP-06a`, `WP-09`–`WP-12`, `WP-06b`, `WP-18`); code-reviews every Cursor WP (`WP-07`, `WP-08`, `WP-13`–`WP-17`) serially in the same single `agy` queue (using delta re-review after rework). | Launching parallel `agy` chats/probes, letting Cursor edit Rust core/`agy.rs`/`grok.rs`/K2 core, invoking `agy login`, running live `agy` inside FIFO. |
| **4. Cursor Coding Agent** | Implements ONLY `cursor-agent` driver/headless smoke (`WP-07`, `WP-08`) and React UI/diff/settings UX packages (`WP-13`–`WP-17`) on `cursor/tauri-host-run-8247` using Karpathy rules (including merge-integration of `integration/nous-desktop` on rework). | Editing `src-tauri/src/{acp/mod.rs,permissions.rs,keychain.rs,settings_store.rs,provider_env.rs}`, `harnesses/{agy,grok}.rs`, `architecture/src/lib/knowledge/*`, or merging/pushing independently. |

---

## 2. Grounded Codebase Audit at `WP-01` (published `2dc0d1a`; tree `4ae17a4`)

### 2.1 Closed by `WP-01` (published `2dc0d1a`; tree `4ae17a4`)

`WP-01` is **DONE** and published on GitHub PR #18 (`origin/gemini/agy-harness` commit `2dc0d1a`, full tree `4ae17a42f6b77a4218aa4554a62f1af51910fbb5`):
- **Modular ACP Runtime & Drop-in Command Hook:** Replaced monolithic `acp.rs` with `src-tauri/src/acp/mod.rs` (`AcpRuntime`, `ThreadSnapshot`, `HarnessCard`, `ModelState`, `ConfigOptionDto`, `reap_child`, `AcpRuntime::shutdown`), `src-tauri/src/acp/protocol.rs` (`normalize_workspace_path`, `relative_location`, `classify_tool_category`, `tool_diff`, `tool_sha`), `src-tauri/src/acp/stderr_ring.rs` (`StderrRing`, `sanitize_stderr_excerpt`, `MAX_STDERR_BYTES`), `src-tauri/src/acp/harnesses/{mod,agy,cursor,grok}.rs` (`HarnessDriver`, `ALL_HARNESSES`, `driver_named`), and the zero-conflict `src-tauri/src/acp/commands/mod.rs` + `src-tauri/build.rs` (`discover_acp_command_modules`, `write_generated_commands`, `inject_capability_permissions`) drop-in registration mechanism.
- **Process Reap & Types:** `main` (`src-tauri/src/bin/nous-host.rs`) now invokes `acp.shutdown(remaining)` on `tauri::RunEvent::Exit`; `src/lib/acp-types.ts` defines `AgentThreadSnapshotV2`, `AcpConfigOption`, `AcpPermissionPendingPayload`, and `AcpUpdatePayload`; `src/lib/__fixtures__/acp-wire/` stores sanitized `agy-init-new.jsonl`, `cursor-init-new.jsonl`, and placeholder `grok-init-new.jsonl`.

### 2.2 Remaining Symbol-Level Gaps Addressed in v2.1 (`WP-02`–`WP-18`)

1. **Doc/Guard Divergence (`WP-02`):** `NOUS_DEFINITION_OF_DONE.md` (`D10`/`B1`) and `NOUS_LIVING_PRD.md` (`R15`) still state provider URLs/keys and direct inference are absent even though `createJevK2Adapter` (`architecture/src/lib/knowledge/k2-jev-adapter.ts`) already executes `fetch(endpoint, ...)` with a Bearer token from `createConfiguredK2Adapter` (`architecture/src/lib/knowledge/k2-adapter-config.ts`). Meanwhile `ACP_HARNESSES` (`architecture/src/lib/integrations/acp-activity.ts`) omits `'agy'`, and `ACP_ACTIVITIES` / `KEYS` lack `permission_decided`, `permission_policy_changed`, `provider_fallback`, and `activeSource`.
2. **Unclarified `HostControlAdapter` vs `AcpRuntime` Seam (`WP-03`):** `createHostControlService` (`architecture/src/lib/integrations/host-control-adapter.ts`) in `architecture/src/server.ts` intentionally omits an outbound `adapter` (`connected: false`), while `AcpRuntime` (`src-tauri/src/acp/mod.rs`) runs a Tauri-owned pull model via `LocalAdmissionAuthority` (`src-tauri/src/endpoint.rs`, `src-tauri/src/bridge.rs`).
3. **Lexical-Only Permission Containment & Auto-Allow Bug (`WP-04`):** In `src-tauri/src/acp/protocol.rs`, `permission_result` calls `permission_path(params).map(|path| path_in_workspace(&path, cwd)).unwrap_or(true)`—auto-allowing pathless commands inside the stdout reader loop—and `path_in_workspace` performs no canonicalization, rejects Windows drive paths even inside `cwd`, lacks `settings_store` startup loading, and has no expiry on thread-scoped approvals.
4. **Incomplete Grok Driver & ACP v2 `messageId` Support (`WP-05`):** `GrokDriver::spawn_args` (`src-tauri/src/acp/harnesses/grok.rs`) hardcodes `["agent", "--always-approve", "stdio"]`, bypassing host permission controls (Decision `6`), and `protocol.rs` `on_line` discards `_x.ai/*` notifications, `state_update`, and ACP v2 `messageId` stream correlation.
5. **Harness-Neutral Options/K5 Bridge vs Cursor Driver/Smoke vs `AgyDriver` (`WP-06a`, `WP-07`, `WP-08`, `WP-06b`):** Shared `commands/options.rs` and K5 `start-context` bridge (`WP-06a`) sit separate from `CursorDriver` (`WP-07`), headless Rust smoke entry `src-tauri/tests/acp_real_turn.rs` (`WP-08` — missing in v2!), and `AgyDriver` completion (`WP-06b` mock-only after `WP-12` settings).
6. **Non-Uniform Rebrand Aliases (`WP-09`):** `nous://`, `nous_events`, `NOUS_*`, and `X-Nous-Session` need a centralized non-breaking alias layer (including empty-env non-shadowing in `readBrandEnv`).
7. **K2/K3 Calibration (`n`/`n_min`/CI), `activeSource` & Eval Glob Gaps (`WP-10`, `WP-11`):** `validateSemanticResult` lacks `CalibratedProbability`; `calibration-metrics.ts` must record `n`, enforce `n >= n_min` + 95% CIs, and stay default-off; `knowledge_candidate_receipts` lacks calibration + `active_source` columns; `k2-adapter-config.ts` needs injectable `{ credentialReader, settings }` without `agy`; and `package.json` `"test"` skips `scripts/evals/**/__tests__/*.test.ts`.
8. **Missing Keychain Backend Features, Tauri→Node K2 Seam, Hardened Git Inspector & Split-Brain UI (`WP-12`–`WP-17`):** `src-tauri/Cargo.toml` lacks per-OS `keyring` features; no `provider_env.rs` K2 child-spawn seam exists; `commands/git_inspector.rs` needs `-c core.fsmonitor=false -c core.hooksPath=/dev/null` RCE hardening; `WorkPage` still mounts dual composers; `AgentDesk` carries `max-h-64` and wipes `permissions` on refresh.

---

## 3. Two-Channel Data Law, Incremental Integration & Dependency Graph

### 3.1 The Two-Channel Data Law (Including Decisions B, 1, 5, 10 & Items 5, 6)

| Property | Channel 1: Transient Operator Window (`nous://acp` + IPC) | Channel 2: Durable Nous Ledger (`nous_events` in PostgreSQL) |
|---|---|---|
| **Carries** | Streamed user/agent/thought chunks (`messageId`), elapsed thinking ms, opened vs edited file targets, non-blocking `permission_pending` banners (command/target preview + `30m / 25 uses` thread-allow scope), on-demand hardened Git diff hunks (`acp_file_diff`), `git log` SHAs, settings view-model (`configured` booleans, `activeSource` badges, env-ref names as written — never literal secrets). | Bounded `acp_activity/v1` events: `executionId`, `observationId`, `harness`, `activity` (`session_started`, `session_resumed`, `tool_completed`, `file_changed`, `plan_updated`, `turn_completed`, `turn_cancelled`, `permission_decided`, `permission_policy_changed`, `provider_fallback`), closed `toolName`, `toolCategory`, workspace-relative `path`, `baseSha`/`headSha` (40-hex), `filesChangedCount`, `stepCount`, `byteCount`, `decision` (`allowed`\|`denied`), closed `reasonCode`, `toolKind`, `fromHarness`, `toHarness`, closed `activeSource` (`env`\|`keychain`\|`cli_login`\|`none`), `sha256` `digest`. |
| **Storage & Lifetime** | **RAM / OS Keychain only** (`AcpRuntime` + React state; literal API keys live solely in OS credential store or env). Never written to `localStorage`, PostgreSQL, plaintext files, logs, or Git. | **Immutable PostgreSQL ledger** (`nous_events`) + deterministic projections; `containsBareSecret` scanned; unknown keys rejected fail-closed (`mapAcpActivity`); capped at 10 KiB. |
| **Forbidden Content** | Secret files (`.env*`, `*.pem`, `*.key`, `*secret*`, `*credentials*`) refused by `git_inspector` and never auto-allowed by `permissions.rs` (`OQ-3` safe default); `.git/config` programs disabled on all `git` invocations; raw literal keys never returned to WebView. | **Zero** raw prompts, transcripts, thinking prose, `diff`/`patch` hunks, source bodies, `stdout`/`stderr`, raw permission requests (paths, commands, titles, `rawInput`, `optionId`), env var names/values, or literal credentials. |

### 3.2 Incremental Branch Topology & Rework Merge Protocol (`integration/nous-desktop`)

- **No big-bang merge.** `integration/nous-desktop` is the single advancing convergence branch created at Sync Gate A (tree-identity aligned across `origin/integration/nous-desktop`, `origin/gemini/agy-harness`, and `origin/cursor/tauri-host-run-8247`).
- **Incremental per-WP merge:** Whenever Gemini completes a WP on `gemini/agy-harness` (green checks) OR Cursor receives an explicit Gemini `PASS` review on `cursor/tauri-host-run-8247`, the Aggregator/Coordinator immediately merges that WP into `integration/nous-desktop` (`--no-ff` or fast-forward) before dispatching dependents.
- **Early Fixture Start vs Merge Gate (`WP-13`):** Cursor may start authoring `WP-13` offline against committed wire fixtures once `WP-03` + `WP-07` are merged into `integration/nous-desktop`, **but `WP-13` merges onto `integration/nous-desktop` ONLY after `WP-08` achieves `PASS`**.
- **Cursor Rework Merge-Integration + Delta Re-Review (`Item 11a`):** On fresh WP dispatch, fast-forward `cursor/tauri-host-run-8247` onto `integration/nous-desktop`. Whenever `cursor/tauri-host-run-8247` holds unmerged WIP/rework commits after a Gemini `REWORK_REQUIRED` and `integration/nous-desktop` has moved ahead, Cursor merges `origin/integration/nous-desktop` into `cursor/tauri-host-run-8247` (`--no-ff`, zero unowned edits), re-runs all checks, and passes both `<prev_reviewed_head>..HEAD` and `integration/nous-desktop...HEAD` diffs into the Gemini FIFO queue for delta re-review.

### 3.3 Canonical Mermaid Dependency Graph (`WP-01`–`WP-18`, 19 Nodes, 35 Edges)

```mermaid
flowchart LR
    WP01["WP-01 [Gemini DONE]<br/>Split ACP + Hooks + Reap"] --> WP02["WP-02 [Gemini]<br/>Early Docs + Guards"]
    WP02 --> WP03["WP-03 [Gemini]<br/>ACP vs HostControl ADR"]
    WP02 --> WP07["WP-07 [Cursor]<br/>Cursor Driver + Replay"]
    WP03 --> WP04["WP-04 [Gemini]<br/>Canonical Perms + tempfile"]
    WP03 --> WP13["WP-13 [Cursor]<br/>WorkPage + Sidebar"]
    WP04 --> WP05["WP-05 [Gemini]<br/>Grok Extensions + Auth"]
    WP04 --> WP08["WP-08 [Cursor]<br/>Rust Smoke + Cursor Turn"]
    WP04 --> WP15["WP-15 [Cursor]<br/>Hardened Diff + Perm Bar"]
    WP05 --> WP06a["WP-06a [Gemini]<br/>Neutral Options + K5 Bridge"]
    WP05 --> WP11["WP-11 [Gemini]<br/>K2 ACP (Grok/Cursor) + Pilot"]
    WP06a --> WP09["WP-09 [Gemini]<br/>Rebrand Aliasing"]
    WP06a --> WP11
    WP06a --> WP14["WP-14 [Cursor]<br/>Thinking + Tools + Plan"]
    WP06a --> WP17["WP-17 [Cursor]<br/>Desk Settings + Evidence"]
    WP07 --> WP08
    WP07 --> WP11
    WP07 --> WP13
    WP07 --> WP17
    WP08 --> WP12["WP-12 [Gemini]<br/>Keychain + K2 Seam + Policy"]
    WP08 --> WP13
    WP09 --> WP10["WP-10 [Gemini]<br/>Jev LLM + Calibration (CI)"]
    WP09 --> WP18["WP-18 [Gemini]<br/>PG + E2E + Final Docs"]
    WP10 --> WP11
    WP11 --> WP12
    WP11 --> WP18
    WP12 --> WP06b["WP-06b [Gemini]<br/>agy Driver (No Live Run)"]
    WP12 --> WP16["WP-16 [Cursor]<br/>T3 Settings UI"]
    WP12 --> WP18
    WP06b --> WP18
    WP13 --> WP14
    WP14 --> WP15
    WP15 --> WP16
    WP15 --> WP17
    WP16 --> WP17
    WP17 --> WP18
```

### 3.4 Ordered 19-WP Work Package Specification Table

| ID | Title | Owner | Branch | Base Branch | `depends_on` | Primary Owned Paths |
|---|---|---|---|---|---|---|
| [`WP-01`](./WP-01.md) | ACP Runtime Modularization, Drop-in Command Hook, Path Normalization, Process Reap & V2 Snapshot Contract (**DONE — published `2dc0d1a`; tree `4ae17a4`**) | `Gemini` | `gemini/agy-harness` | `cursor/tauri-host-run-8247` | `none` | `src-tauri/src/acp/{mod,protocol,stderr_ring}.rs`, `src-tauri/src/acp/commands/mod.rs`, `src-tauri/src/acp/harnesses/{mod,agy,cursor,grok}.rs`, `src-tauri/build.rs`, `src-tauri/src/bin/nous-host.rs`, `src/lib/acp-types.ts`, `src/lib/__fixtures__/acp-wire/` |
| [`WP-02`](./WP-02.md) | Early Governance & Product Doc Revisions (DoD `2.3` / PRD `2.2` / README / AGENTS / Tauri Contract) + Confinement Guard Suite | `Gemini` | `gemini/agy-harness` | `integration/nous-desktop` | `WP-01` | `docs/product/{NOUS_DEFINITION_OF_DONE,NOUS_LIVING_PRD}.md`, `README.md`, `AGENTS.md`, `docs/plans/contracts/NOUS_TAURI_HOST_ADAPTER_V1.md`, `architecture/src/__tests__/guards/{provider-egress-confined,credential-confinement,permission-policy-host-only,model-selection-confined,acceptance-harness-guard}.test.ts`, `architecture/src/lib/integrations/{acp-activity,__tests__/acp-activity.test}.ts` |
| [`WP-03`](./WP-03.md) | ACP Desk vs `HostControlAdapter` Decision Record, Surface Selector & Separation Guard | `Gemini` | `gemini/agy-harness` | `integration/nous-desktop` | `WP-02` | `docs/plans/contracts/NOUS_ACP_DESK_VS_HOST_CONTROL.md`, `src/lib/host-control-surface.ts`, `src/lib/host-control-surface.test.ts`, `architecture/src/__tests__/guards/acp-host-control-separation.test.ts` |
| [`WP-04`](./WP-04.md) | Canonicalized `path_in_workspace` (Symlinks & Windows Drives), Non-Blocking Host Permission Policy & `[dev-dependencies]` Setup | `Gemini` | `gemini/agy-harness` | `integration/nous-desktop` | `WP-03` | `src-tauri/Cargo.{toml,lock}`, `src-tauri/src/acp/{permissions,protocol,mod}.rs`, `src-tauri/src/acp/commands/permissions.rs`, `architecture/src/__tests__/guards/permission-policy-host-only.test.ts`, `architecture/src/lib/integrations/__tests__/acp-activity.test.ts` |
| [`WP-05`](./WP-05.md) | Grok Harness Completeness (`_x.ai/*` Extensions, `xai.api_key` vs `cached_token`, Drop `--always-approve`, ACP v2 `messageId`) | `Gemini` | `gemini/agy-harness` | `integration/nous-desktop` | `WP-04` | `src-tauri/src/acp/harnesses/grok.rs`, `src-tauri/src/acp/{protocol,mod}.rs`, `src/lib/acp-types.ts` |
| [`WP-06a`](./WP-06a.md) | Harness-Neutral Dynamic `configOptions` Switching (`commands/options.rs`) & K5 `start-context` Bridge (`context_bridge.rs`) | `Gemini` | `gemini/agy-harness` | `integration/nous-desktop` | `WP-05` | `src-tauri/src/acp/context_bridge.rs`, `src-tauri/src/acp/commands/options.rs`, `src-tauri/src/acp/mod.rs`, `src-tauri/src/{bridge,endpoint}.rs`, `architecture/src/routes/__tests__/native-start-context-acp.test.ts` |
| [`WP-06b`](./WP-06b.md) | Antigravity (`agy acp`) Harness Driver Completion (`configOptions`, Auth Mode & Mock-Stdio Tests; No Live Run) | `Gemini` | `gemini/agy-harness` | `integration/nous-desktop` | `WP-12` | `src-tauri/src/acp/harnesses/agy.rs`, `src-tauri/src/acp/provider_env.rs` |
| [`WP-07`](./WP-07.md) | Cursor CLI (`cursor-agent acp`) Full Harness Driver, Auth Readiness, Advertised `configOptions`/Modes & Replay-Safe Resume | `Cursor` | `cursor/tauri-host-run-8247` | `integration/nous-desktop` | `WP-02` | `src-tauri/src/acp/harnesses/{cursor,mod}.rs`, `src/lib/acp-cursor-options{.test,}.ts` |
| [`WP-08`](./WP-08.md) | Cursor Real-Turn Headless Tauri ACP Smoke Test (Cheapest Advertised Model) | `Cursor` | `cursor/tauri-host-run-8247` | `integration/nous-desktop` | `WP-04, WP-07` | `src-tauri/tests/acp_real_turn.rs`, `src-tauri/Cargo.{toml,lock}`, `scripts/acceptance/cursor-acp-real-turn-smoke.ts`, `scripts/acceptance/__tests__/cursor-acp-real-turn-smoke.test.ts` |
| [`WP-09`](./WP-09.md) | Non-Breaking Rebrand Aliasing Seam (`nous://`, `nous_events`, `NOUS_*`, `X-Nous-Session` & Keychain Service) | `Gemini` | `gemini/agy-harness` | `integration/nous-desktop` | `WP-06a` | `architecture/src/lib/brand/brand-identity.ts`, `architecture/src/lib/brand/__tests__/brand-identity.test.ts`, `src/lib/brand-identity.ts`, `src-tauri/src/{brand,lib}.rs`, `architecture/src/lib/{lifecycle/contracts,persistence/evidence-inspect,http/cors}.ts`, `architecture/src/routes/governance-routes.ts`, `src/lib/api.ts`, `architecture/db/migrations/2026-12-07_01_nous_events_alias_view.sql`, `AGENTS.md`, `README.md`, `docs/plans/NOUS_MASTER_PLAN.md`, `docs/product/{NOUS_DEFINITION_OF_DONE,NOUS_LIVING_PRD}.md`, `docs/architecture/NOUS_LIVING_ARCHITECTURE.md` |
| [`WP-10`](./WP-10.md) | K2/K3 `Jev` LLM Lane: Deterministic Prefilter, Versioned Calibration Set (`n`/`n_min`/CI, Default-Off), `CalibratedProbability` 3-Band Triage & Candidate Receipt Migration | `Gemini` | `gemini/agy-harness` | `integration/nous-desktop` | `WP-09` | `architecture/src/lib/knowledge/{k2-prefilter,k2-model-selection,calibration-metrics,k2-jev-adapter,result-validation,admission-classification,knowledge-dispatch-service,publication-bridge,candidate-receipt-persistence}.ts`, `architecture/src/lib/knowledge/fixtures/k2-calibration-set.v1.json`, `architecture/db/migrations/2026-12-07_02_knowledge_candidate_calibration.sql`, `scripts/acceptance/applied-schema.ts`, `architecture/src/lib/knowledge/__tests__/{result-validation,admission-classification,candidate-receipt-persistence,k2-prefilter,calibration-metrics,k2-jev-adapter}.test.ts`, `AGENTS.md`, `README.md`, `docs/plans/NOUS_MASTER_PLAN.md`, `docs/product/{NOUS_DEFINITION_OF_DONE,NOUS_LIVING_PRD}.md`, `docs/architecture/NOUS_LIVING_ARCHITECTURE.md` |
| [`WP-11`](./WP-11.md) | Small-Model ACP K2 Adapter (`grok-build` & `cursor-agent`), Injectable `k2-adapter-config.ts`, `package.json` Eval Glob & Subscription-Safe Pilot | `Gemini` | `gemini/agy-harness` | `integration/nous-desktop` | `WP-05, WP-06a, WP-07, WP-10` | `architecture/src/lib/knowledge/{k2-acp-adapter,k2-grok-stand-in,k2-adapter-config}.ts`, `architecture/src/lib/knowledge/__tests__/{k2-acp-adapter,k2-adapter-config}.test.ts`, `scripts/evals/k2-acp-prob-pilot.ts`, `scripts/evals/__tests__/k2-acp-prob-pilot.test.ts`, `package.json` |
| [`WP-12`](./WP-12.md) | Rust OS Keychain (Per-OS Backends), T3 Settings Backend, Tauri→Node K2 Seam, Startup Policy Load & Guarded Auto-Fallback | `Gemini` | `gemini/agy-harness` | `integration/nous-desktop` | `WP-08, WP-11` | `src-tauri/Cargo.{toml,lock}`, `src-tauri/src/{keychain,settings_store,lib}.rs`, `src-tauri/src/acp/{provider_env,mod}.rs`, `src-tauri/src/acp/commands/settings.rs`, `src/lib/settings-types.ts`, `architecture/src/lib/security/{credential-store,__tests__/credential-store.test}.ts`, `architecture/src/routes/__tests__/credential-redaction.test.ts`, `architecture/src/lib/knowledge/knowledge-dispatch-runtime.ts`, `.env.example` |
| [`WP-13`](./WP-13.md) | Unified `WorkPage` Stage, T3-Style Thread Sidebar & Restart-Resilient Thread Index | `Cursor` | `cursor/tauri-host-run-8247` | `integration/nous-desktop` | `WP-03, WP-07, WP-08` | `src/pages/WorkPage.tsx`, `src/pages/WorkPage.acp.test.ts`, `src/components/workspace/{AgentDesk,AgentThreadSidebar}.tsx`, `src/lib/acp-desk{.test,}.ts` |
| [`WP-14`](./WP-14.md) | Live Thinking Stream & Timer, Grouped Opened-Files, 5-State Tool Cards, Plan Card & Dynamic `configOptions` Picker | `Cursor` | `cursor/tauri-host-run-8247` | `integration/nous-desktop` | `WP-06a, WP-13` | `src/components/workspace/{AgentTimeline,AgentThinkingCard,AgentToolCard,AgentPlanCard,AgentDesk}.tsx`, `src/lib/acp-desk.ts`, `src/lib/acp-replay{.test,}.ts` |
| [`WP-15`](./WP-15.md) | Transient Git Diff Drawer (`commands/git_inspector.rs`), Git RCE Hardening, Commit SHA Tracker & Interactive Permission Action Bar | `Cursor` | `cursor/tauri-host-run-8247` | `integration/nous-desktop` | `WP-04, WP-14` | `src-tauri/src/acp/commands/git_inspector.rs`, `src/components/workspace/{AgentDiffDrawer,AgentPermissionBar,AgentDesk,AgentToolCard}.tsx`, `src/lib/acp-desk.ts` |
| [`WP-16`](./WP-16.md) | T3-Style Settings UI (`ProviderSettingsPanel`, `SecretSourceInput`, `SessionPermissions`, `LoadBalancing`, `ScopedSwitch`, `Diagnostics`) | `Cursor` | `cursor/tauri-host-run-8247` | `integration/nous-desktop` | `WP-12, WP-15` | `src/components/settings/*`, `src/lib/settings-logic{.test,}.ts` |
| [`WP-17`](./WP-17.md) | Agent Desk Integration of Settings, Consent-Gated Fallback Banner, `activeSource` Evidence Panel & Dark/Light Browser Matrix | `Cursor` | `cursor/tauri-host-run-8247` | `integration/nous-desktop` | `WP-06a, WP-07, WP-15, WP-16` | `src/components/workspace/{AgentRecordedPanel,AgentDesk}.tsx`, `src/lib/acp-desk{.browser.test,}.ts` |
| [`WP-18`](./WP-18.md) | Final Verification on `integration/nous-desktop`: 49-Migration Guarded PG Acceptance, Windowed Tauri E2E Smoke & Living Docs Sign-Off | `Gemini` | `integration/nous-desktop` | `integration/nous-desktop` | `WP-06b, WP-09, WP-11, WP-12, WP-17` | `scripts/acceptance/desktop-acp-e2e-smoke.ts`, `docs/t3-comparison.md`, `docs/plans/NOUS_MASTER_PLAN.md`, `docs/architecture/NOUS_LIVING_ARCHITECTURE.md`, `README.md`, `AGENTS.md`, `docs/product/{NOUS_DEFINITION_OF_DONE,NOUS_LIVING_PRD}.md` |

---

## 4. Vendored Design Reference (`t3code@734ca3f`)

Because workers must not rely on an untracked reference directory, this section pins the exact design patterns extracted from `github.com/pingdotgg/t3code` @ `734ca3feeb356a3525439d52c8890bd5cee7f3b7` (`t3code@734ca3f`):

1. **Per-Provider & K2 Settings Schema (`t3code@734ca3f:packages/contracts/src/settings.ts` — `makeProviderSettingsSchema`):**
   - Each provider (`grok-build`, `cursor-agent`, `agy`, `jev`) declares a uniform schema shape with `enabled` (boolean toggle), `binaryPath` (trimmed string with fallback binary name), `launchArgs` (string CLI args parsed into allowlisted token array—rejecting `--always-approve`, `login`, `--login`, and shell metacharacters), `authMode` (`cli_login` | `api_key`, `OQ-5`), `apiKey` (typed as `SettingsSecretValue`), and for **`jev` (`K2 System One`, Item `1`)**: **`adapter`** (`'jev' | 'grok-build' | 'cursor-agent'` — **no `agy`** per Item `4b`), **`endpoint`**, and **`selectedModel`** (from declared/checked-in list, zero network discovery). Global settings also expose visible **`useOsKeychain`** (`OQ-5`) and **`hideThirdPartyAgyModels`** (`OQ-2`), and per-project settings expose **`crossVendorFallbackConsent`** (`OQ-4`, default `false`).
2. **Literal vs Env-Ref Secret Model (`t3code@734ca3f:packages/contracts/src/settingsSecretValue.ts` & `secretReference.ts` — `SettingsSecretValue`, `SecretReference`, `SettingsSecretUnresolvedError`):**
   - A credential setting accepts either a **literal secret** (sent once over IPC to Rust `keychain.rs`, stored in the OS credential store, never echoed back; API returns `{ kind: 'keychain', configured: boolean }` only) OR an **env-var reference** (`{ kind: 'env_ref', envVarName: 'XAI_API_KEY' }` — stored and displayed as written, never resolved into WebView state).
   - **Precedence (`Decision 2` + Empty-Env Non-Shadowing):** Non-empty trimmed process env overrides keychain! Empty/whitespace env strings (`""` / `"   "`) MUST NEVER shadow OS keychain or CLI auth. Diagnostics expose `activeSource: 'env' | 'keychain' | 'cli_login' | 'none'`. Missing/locked keyring in headless Linux degrades to `'env'`-only with zero file fallback (`Decision 3`). Windows/macOS keyring backends are feature-pinned in `WP-12` (`Item 8`) and marked unproven on native hardware until verified there.
3. **Settings UI Panels (`t3code@734ca3f:apps/web/src/components/settings/`):**
   - `ProviderSettingsPanel.tsx` + `ProviderInstanceCard.tsx`: instance cards with `enabled` switch, health/auth status dot, `activeSource` pill (`env` / `keychain` / `cli_login` / `none`), `binaryPath`, `launchArgs`, `authMode`, `jev` K2 `adapter`/`endpoint`/`selectedModel` inputs (`Item 1`), and an explicit amber override badge when non-empty env shadows keychain.
   - `ProviderModelsSection.tsx`: renders models advertised by `session/new` `configOptions` / `availableModels` (defaulting to hiding `claude-*` on `agy` per `OQ-2`), zero network discovery.
   - `SecretSourceInput.tsx` + `SecretInput.tsx` + `RedactedSensitiveText.tsx`: switches between `Literal (Keychain)` and `Env Reference`; `SecretInput` uses `type="text"` with CSS `-webkit-text-security: disc` (`data-1p-ignore`, `autoComplete="off"`), clears draft immediately after saving to Rust keychain, and shows `"Stored in OS keychain (redacted)"` when `configured === true`.
   - `SessionPermissions.tsx`: explicit switches for **Auto-allow inside workspace** (`Decision B`), **Ask for shell/pathless commands** (`Decision 5`), **Ask for all writes**, plus read-only notices confirming operator-window IPC authority, `permission_policy_changed` bounded logging (`Item 5`), permanent outside-workspace refusal, `.env*`/`*.pem` never auto-allowed (`OQ-3`), and Grok `--always-approve` permanently off (`Decision 6`).
   - `LoadBalancingSettings.tsx`: **Automatic provider fallback** toggle (`Decision 1`, default `false` per `OQ-1`), ordered fallback list, per-project `crossVendorFallbackConsent` toggle (`OQ-4`, default `false`), and explicit **1-hop / 5-min cooldown / no ping-pong / K2 passing-calibration gate** badges (`Dissent Mitigation 2`).
   - `ScopedSwitch.tsx` + `SettingInheritance.tsx`: Global vs Project override switch with an inheritance popover showing which layer (`Project` → `Global` → `Env override` → `Default`) supplies the effective value.
   - `DiagnosticsSettings.tsx`: explicit **`activeSource`** line per provider (`env` / `keychain` / `cli_login` / `none`), keyring backend availability (`Secret Service` / `Keychain` / `Credential Manager` / `Headless Env-Only`), child-process status, and redacted stderr tail.
4. **Grok `_x.ai/*` & ACP v2 `messageId` (`t3code@734ca3f:packages/effect-acp/src/client.test.ts` & `packages/provider-acp/src/server/runtimeModel.ts`):**
   - Grok ACP streams custom notifications `_x.ai/queue/changed`, `_x.ai/session/prompt_complete`, and `_x.ai/sessions/changed` alongside `session/update` `state_update`; handling these prevents false timeouts/dropped idle transitions (`WP-05`).
   - ACP v2 `ContentDelta` / `ThoughtDelta` carry optional `messageId` and prompt-echo correlation; coalescing by `messageId` prevents interleaved/duplicated bubbles (`WP-05`, `WP-14`).

---

## 5. Hybrid Engineering Discipline & Compiler/Build Invariants

1. **Macro Governance (`SUBAGENTS.md` + `AGENTS.md`):** Disjoint `owned_paths`, exact base tree/commit references, serial fan-in to `integration/nous-desktop` (Cursor rework uses merge-integration + delta re-review per `Item 11a`), zero unowned edits, zero raw data in PostgreSQL/Git, zero commits by subagents.
2. **Micro WP Execution (Karpathy-for-Nous 10-Rule Card):**
   1. Read exact symbols (`fn`/`struct`/`type`/`test`) before editing.
   2. Stop with `NEEDS_CONTEXT`/`BLOCKED` on ambiguity; honor `blocked-on-owner` safe defaults in `## Open owner questions`.
   3. Simplicity first; zero speculative abstractions or wrapper factories.
   4. Surgical diffs strictly inside `owned_paths`.
   5. Match local idioms: bounded Rust (`src-tauri/`), frozen plain objects (`architecture/src/`), Tailwind/Lucide/Radix + `erasableSyntaxOnly` + `verbatimModuleSyntax` (`tsconfig.app.json`) in `src/`.
   6. Goal-driven RED → GREEN: write the failing test/fixture first, observe failure, implement minimal fix, turn green.
   7. Preserve the Two-Channel Data Fence (`AGENTS.md` Rule 7).
   8. Fail closed honestly on missing binaries, locked keychains, or `auth_required` (never auto-launch `login` or pass `"login"` in any spawn args).
   9. **Serialized `src-tauri/Cargo.{toml,lock}` Ownership (`WP-04` → `WP-08` → `WP-12` ONLY):**
      - `WP-04`: `[dev-dependencies]` `tempfile = "3"` ONLY;
      - `WP-08`: `[dev-dependencies]` ONLY if `src-tauri/tests/acp_real_turn.rs` needs any helper beyond `tempfile`;
      - `WP-12`: per-OS `keyring = "3"` target `[dependencies]` ONLY (strictly gated by `cargo test` + `security:audit`).
   10. Verify, capture proof, run `git diff --check`, and stop.
3. **Zero-Collision Tauri Command Hook (`src-tauri/src/acp/commands/mod.rs` + `src-tauri/build.rs`):**
   - Every WP adding Tauri IPC commands (`WP-04`, `WP-06a`, `WP-12`, `WP-15`) places **only** a new file `src-tauri/src/acp/commands/<feature>.rs` with `#[tauri::command]` functions prefixed `acp_*` calling `crate::acp::commands::operator_window(&window)`.
   - `build.rs` (`discover_acp_command_modules`) automatically generates `$OUT_DIR/acp_commands_gen.rs` and capability permissions in `$OUT_DIR/capabilities/operator.json` — eliminating edits to `nous-host.rs`, `build.rs`, `capabilities/operator.json`, and `commands/mod.rs`.
4. **Build Order Invariant:** `custom-protocol` in `src-tauri/Cargo.toml` embeds `dist/` at compile time. Always run `npm run build` *before* `cargo build --manifest-path src-tauri/Cargo.toml`.

---

## 6. K2/K3 Direction: `Jev` LLM Lane, Calibration, Safe ACP Pilot & OS Keychain Seam

### 6.1 `Jev` LLM Lane + Prefilter + Calibration (`WP-10` + `WP-12` Keychain Seam)
- Behind `K2SemanticAdapter` (`k2-transport.ts`):
  1. **Deterministic Prefilter (`k2-prefilter.ts`):** Runs before any model call or HTTP egress; settles ineligible, duplicate-digest, or low-signal capsules with a stable noop receipt and `0` model calls.
  2. **Confined Model Selector (`k2-model-selection.ts`):** Selects model strictly from operator-declared ids or checked-in static list (zero network discovery; records `choiceReasonCode`).
  3. **Tauri→Node Keychain Seam & Outbound Client (`WP-12` `provider_env.rs` + `credential-store.ts` + `WP-10` `k2-jev-adapter.ts`):**
     - `WP-12` Rust (`provider_env::build_k2_worker_spawn_spec` / `acp_k2_dispatch_once`) resolves `settings_store` K2 fields + Jev token (`non-empty env` → `keychain.rs`, zero disk files) and injects `NOUS_K2_ADAPTER`, `NOUS_K2_JEV_ENDPOINT`, `NOUS_K2_MODEL`, `NOUS_K2_JEV_TOKEN`, and `NOUS_K2_ACTIVE_SOURCE` into the spawned Node K2 worker child's env ONLY.
     - `WP-11` makes `createConfiguredK2Adapter(env, { credentialReader, settings })` injectable so `knowledge-dispatch-runtime.ts` passes `credential-store.ts` (`readK2Credential(env)`) cleanly without editing `k2-adapter-config.ts`.
     - `k2-jev-adapter.ts` accepts injected `CredentialReader` returning `{ token?, activeSource }` (empty token collapsed to `undefined` / `'none'`), `AbortSignal.timeout(15_000)`, `jev_classify_request/v1`, and bounded `neighborhoodKeys` (<= 16).
  4. **Labeled Calibration Set + `n_min` / 95% CI Gate (`fixtures/k2-calibration-set.v1.json`, `calibration-metrics.ts`):** Metadata-only calibration suite recording exact sample count `n`, enforcing **`n >= n_min`** (`DEFAULT_MIN_CALIBRATION_SAMPLES = 100`, `>= 10` samples per bin before computing 5-bin ECE) plus 95% Wilson/bootstrap CIs (`brierCiUpper`, `abstentionCiLower`), and keeping live Band 2/3 auto-triage **default-OFF** (`calibratedTriageEnabled = false`; `n < n_min` returns `insufficient_sample` and keeps `requiresReview = true`).
  5. **3-Band K3 Triage (`result-validation.ts`, `admission-classification.ts`, `publication-bridge.ts`, `candidate-receipt-persistence.ts`):** Validates `CalibratedProbability`, ensures deterministic `exact_duplicate` and `conflict_or_ambiguous` always beat `pCalibrated`, keeps `authorityGranted === false`, and adds Migration 49 (`p_calibrated`, `uncertainty`, `calibration_profile_id`, `choice_reason_code`, `active_source` on `knowledge_candidate_receipts`, updating `KNOWLEDGE_CANDIDATE_RECEIPT_COLUMNS` and `candidate-receipt-persistence.test.ts`).

### 6.2 Small-Model ACP K2 Pilot (`WP-11` — No `agy` in K2 or FIFO)
- **Item 4b:** `k2-acp-adapter.ts` and `k2-adapter-config.ts` support **strictly 3 `NOUS_K2_ADAPTER` kinds: `'grok-build' | 'cursor-agent' | 'jev'`**. `agy` is **dropped** from `NOUS_K2_ADAPTER` and from all batch K2 pilots (`NOUS_K2_ADAPTER=agy` fails closed `undefined`; `agy` stays an interactive desk harness only).
- **Pilot Coverage:**
  - Always runs `fake-ACP` deterministic suite in `npm test` (testing H1–H4, `session/request_permission` → `cancelled`, `>= 12_000ms` pacing, `CONCURRENCY = 1`, `429` 1-strike abort, zero `--always-approve` / `"login"` args).
  - Live opt-in `--confirm-low-volume-pilot` runs sequentially on **`cursor-agent`** (cheapest advertised fast model) and **`grok-build`** (no `--always-approve`) ONLY (`<= 10` capsules, `<= 2_048` prompt bytes, 1-strike circuit breaker). **Zero live `agy` pilot executes inside the FIFO**; any manual interactive `agy` check waits for post-FIFO owner go (`deferred = PASS` for `WP-11`).

---

## 7. File-Ownership Consistency & Intentionally Shared Serialized Files

### 7.1 Zero Unserialized Overlap Guarantee
- **Cross-Actor (`Gemini` vs `Cursor`):** **Zero shared files** across parallel lanes (`WP-04 -> WP-08 -> WP-12 -> WP-06b` strictly serializes every shared Rust/Cargo file across Gemini and Cursor).
- **Unserialized Same-Actor Overlap:** **Zero** (`Gemini` lane is strictly serialized `WP-01` → `WP-02` → `WP-03` → `WP-04` → `WP-05` → `WP-06a` → `WP-09` → `WP-10` → `WP-11` → `WP-12` → `WP-06b` → `WP-18`; `Cursor` lane is serialized `WP-07` → `WP-08` → `WP-13` → `WP-14` → `WP-15` → `WP-16` → `WP-17`, and every cross-lane dependency waits for explicit `depends_on` + incremental merge to `integration/nous-desktop`).

### 7.2 Intentionally Shared Files (Strictly Serialized by `depends_on`)

| Shared File | Serialized Writers (Exact Chain) | How Serialized |
|---|---|---|
| `src-tauri/Cargo.toml` & `src-tauri/Cargo.lock` | `WP-04` → `WP-08` → `WP-12` | `WP-04` (`[dev-dependencies]` `tempfile`) → `WP-08` (`[dev-dependencies]` only if needed for `acp_real_turn.rs`, depends on `WP-04`) → `WP-12` (per-OS `keyring` target `[dependencies]`, depends on `WP-08`). |
| `src-tauri/src/acp/mod.rs` | `WP-01` → `WP-04` → `WP-05` → `WP-06a` → `WP-12` | Strictly linear `Gemini` chain (`WP-01 -> WP-02 -> WP-03 -> WP-04 -> WP-05 -> WP-06a -> WP-09 -> WP-10 -> WP-11 -> WP-12`); each merges into `integration/nous-desktop` before next starts. |
| `src-tauri/src/acp/protocol.rs` | `WP-01` → `WP-04` → `WP-05` | Linear `Gemini` chain `WP-01 -> ... -> WP-04 -> WP-05`. |
| `src-tauri/src/acp/harnesses/grok.rs` | `WP-01` → `WP-05` | `WP-01` created driver scaffold; `WP-05` completes `_x.ai/*` & drops `--always-approve`. |
| `src-tauri/src/acp/provider_env.rs` | `WP-12` → `WP-06b` | `WP-12` creates isolated child env module (`keychain` + `settings_store` + K2 worker env); `WP-06b` (depends on `WP-12`) wires `agy` `authMode` / `hideThirdPartyAgyModels`. |
| `src-tauri/src/acp/harnesses/agy.rs` | `WP-01` → `WP-06b` | `WP-01` created driver scaffold; `WP-06b` (after `WP-12`) completes `configOptions` & auth tests with zero live run. |
| `src-tauri/src/acp/harnesses/cursor.rs` & `src-tauri/src/acp/harnesses/mod.rs` | `WP-01` → `WP-07` | `WP-01` created driver + trait; `WP-07` completes auth readiness, modes/replay, & `ALL_HARNESSES` no-login check. |
| `src-tauri/src/lib.rs` | `WP-09` → `WP-12` | Linear `Gemini` chain `WP-09 -> WP-10 -> WP-11 -> WP-12` (`WP-09` exposes `pub mod brand;`; `WP-12` adds `pub mod keychain; pub mod settings_store;`). |
| `src/lib/acp-types.ts` | `WP-01` → `WP-05` | `WP-05` extends DTOs after `WP-01`; downstream Cursor UI (`WP-13`+) reads frozen types only. |
| `src/lib/acp-desk.ts` | `WP-13` → `WP-14` → `WP-15` → `WP-17` | Strictly linear `Cursor` chain `WP-13 -> WP-14 -> WP-15 -> WP-16 -> WP-17`, each gated by Gemini review + merge to `integration/nous-desktop`. |
| `src/components/workspace/AgentDesk.tsx` | `WP-13` → `WP-14` → `WP-15` → `WP-17` | Strictly linear `Cursor` chain `WP-13 -> WP-14 -> WP-15 -> WP-17`. |
| `src/components/workspace/AgentToolCard.tsx` | `WP-14` → `WP-15` | `WP-14` implements 5 tool states & file pills; `WP-15` binds edited-file click handler to open `AgentDiffDrawer`. |
| `architecture/src/lib/integrations/__tests__/acp-activity.test.ts` | `WP-02` → `WP-04` | `WP-02` lands `acp-activity.ts` (`activeSource`, `permission_decided`, `permission_policy_changed`, `provider_fallback`) + TS tests; `WP-04` adds Rust emission compatibility assertions. |
| `architecture/src/__tests__/guards/permission-policy-host-only.test.ts` | `WP-02` → `WP-04` | `WP-02` creates guard permitting transitional `protocol.rs`; `WP-04` extracts policy to `permissions.rs` and tightens guard to `permissions.rs` only. |
| `AGENTS.md`, `README.md`, `docs/product/NOUS_DEFINITION_OF_DONE.md`, `docs/product/NOUS_LIVING_PRD.md` | `WP-02` → `WP-09` (48 mig) → `WP-10` (49 mig) → `WP-18` (final reconcile) | Strictly linear `Gemini` chain `WP-02 -> ... -> WP-09 -> WP-10 -> ... -> WP-18`; `acceptance-harness-guard.test.ts` dynamically counts migrations and verifies all 6 surfaces stay synced. |
| `docs/plans/NOUS_MASTER_PLAN.md`, `docs/architecture/NOUS_LIVING_ARCHITECTURE.md` | `WP-09` (48 mig) → `WP-10` (49 mig) → `WP-18` (final reconcile) | Linear `Gemini` chain `WP-09 -> WP-10 -> ... -> WP-18`. |

*(Notice: `k2-adapter-config.ts` is owned EXCLUSIVELY by `WP-11`; `src-tauri/build.rs`, `src-tauri/capabilities/operator.json`, and `src-tauri/src/bin/nous-host.rs` are NOT touched after `WP-01` thanks to `src-tauri/src/acp/commands/<feature>.rs`.)*

---

## 8. Risk Register & Gemini Code Review Procedure

### 8.1 Key Risks & Plan v2.1 Mitigations

| ID | Risk | Mitigation |
|---|---|---|
| **R1** | Two `agy` processes colliding or violating subscription quota | `SCHEDULE.md` enforces single-`agy` FIFO (`MAX_AGY_PROCESSES = 1`), kills stalled `agy` processes BEFORE single retry, drops `agy` from K2 adapters/pilots (`WP-11`), and removes live `agy` runs from FIFO (`deferred = PASS` until manual post-FIFO Adit go). |
| **R2** | Branch divergence across PR #18 (`gemini/agy-harness`), PR #17 (`docs/tauri-host-direction`), and `integration/nous-desktop` | Sync Gate A aligns trees (`git rev-parse <ref>^{tree}`) before dispatch; Cursor rework merges `integration/nous-desktop` (`--no-ff`) + undergoes delta re-review (`Item 11a`); `OQ-6` gates final `main` landing. |
| **R3** | Secret leakage or silent mock keyring (`keyring` without OS features) | Pin per-OS `keyring` v3 target features (`WP-12`), verify real Linux Secret Service **cross-process** `set`→`get`, mark Windows/macOS unproven until native tests, inject K2 secret strictly via one-shot child env (`provider_env.rs`), and run `G3` + `G4` `SENTINEL` scans. |
| **R4** | Symlink/junction, `.git/config` RCE, or secret-file exposure | `WP-04` canonicalizes workspace/ancestors, keeps `.env*`/`*.pem` blocked-on-owner safe (`AskUser` default, never auto-allow), expires `'Always allow in thread'` (`30m / 25 uses`), and `WP-15` hardens `git` with `-c core.fsmonitor=false -c core.hooksPath=/dev/null -c protocol.allow=never --no-ext-diff --no-textconv --`, leading-dash refusal, and a malicious-`.git/config` test. |
| **R5** | Blocking `acp` stdout reader while waiting on user permission | `WP-04` routes `session/request_permission` off the reader loop onto an async/thread pending map (`60s` safe timeout → `cancelled`). |
| **R6** | `acceptance-harness-guard.test.ts` or `legacy-branding-docs-removed.test.ts` failing on doc/migration updates | `WP-02`, `WP-09`, `WP-10`, `WP-18` preserve all mandatory receipt strings and update `<N> migrations` atomically across all 6 surfaces. |
| **R7** | Stale `dist/` embedded inside Tauri binary or hourly `cargo check` colliding with active WP builds | Run `npm run build` strictly before `cargo build`, and run Loop-2 `cargo check` ONLY on a clean `integration/nous-desktop` worktree (`SCHEDULE.md` §5). |
| **R8** | Statistical noise on `n = 20` calibration fixture | `WP-10` records `n`, requires `n >= n_min` (`100`, `>= 10`/bin for ECE) + 95% CIs, and keeps calibrated triage default-off until real corpus calibration passes. |

### 8.2 Gemini's Mandatory Per-WP Code Review Procedure (Cursor WPs)

Queued into the single `agy` FIFO queue after each Cursor WP (`WP-07`, `WP-08`, `WP-13`, `WP-14`, `WP-15`, `WP-16`, `WP-17` — utilizing the **`WP-16 → WP-17 → WP-18` `agy`-idle tail** when Gemini core WPs are complete):
1. **Scope, Rework Integration & Surgicality (`A1`–`A4`):** `git status -sb`, `git diff --stat`, `git diff --check`; on rework, verify `integration/nous-desktop` was merged (`--no-ff`) cleanly and inspect both `<prev_reviewed_head>..HEAD` and `integration/nous-desktop...HEAD`; every changed path strictly in `owned_paths`; TypeScript `erasableSyntaxOnly` + `verbatimModuleSyntax` intact.
2. **Authority & Data/Secret Safety (`B1`–`B4`):** Zero prompts, transcripts, thinking text, diff hunks, file bodies, raw permission requests, or secrets in `acp-activity.ts`, `nous_events`, `localStorage`, error messages, or logs; zero spawn/IPC args containing `"login"`; `npm run security:audit` clean.
3. **Rust / Tauri v2 / ACP Correctness (`C1`–`C4`):** Non-blocking permission pending map off stdout reader + expiring thread-allow; canonicalized path containment + secret-file safe default; hardened `git` RCE flags + `--` + leading-dash refusal + malicious-config test (`WP-15`); drop-in commands in `src-tauri/src/acp/commands/<feature>.rs`.
4. **UI/UX, T3 Parity & Owner Gates (`D1`–`D4`):** Unified `WorkPage` in Tauri; full T3 Settings parity (`jev` `adapter`/`endpoint`/`selectedModel`, `activeSource` line, env-wins override indicator with empty-env non-shadowing, `useOsKeychain` + `authMode`, consent-gated fallback banner, `OQ-1`–`OQ-5` `blocked-on-owner` defaults intact); dark/light themes + ARIA intact.
5. **Proof Sufficiency (`E1`–`E2`):** Post-edit tests/typecheck/build/clippy/screenshots pass with 0 skips and exact observed counts; return `PASS`, `REWORK_REQUIRED` (`<= 2` attempts before `BLOCKED`), or `FOLLOW_UP_WP`.

---

## Carbon dissent (non-binding)

Per owner instructions, Decisions **A–C** and **1–10** are applied verbatim throughout this plan (`WP-02`–`WP-18`). The following two architectural risk notes and their concrete **v2.1 mandatory mitigations** apply across the plan:

1. **Non-Binding Note on Decision 2 (`Env wins over keychain`):**
   - *Plan Status:* Implemented unconditionally in `WP-12` and `WP-16` (non-empty trimmed `process.env` overrides OS keychain).
   - *Concern:* On developer workstations, an inherited shell export (e.g. a forgotten `XAI_API_KEY` or `GEMINI_API_KEY` in `.zshrc`) or an empty `VAR=""` export silently shadows a key the operator explicitly saved into the OS keychain, and process env remains readable via `/proc/<pid>/environ`.
   - *Mandatory v2.1 Mitigations:*
     - **Empty-Env Non-Shadowing:** Empty or whitespace-only env vars (`""` / `"   "`) MUST NEVER shadow OS keychain or CLI login (`WP-05`, `WP-06b`, `WP-07`, `WP-09`, `WP-11`, `WP-12`, `WP-16`).
     - **`activeSource` Enum Everywhere:** Record the closed `activeSource` kind enum (`'env' | 'keychain' | 'cli_login' | 'none'` — source kind ONLY, never secret values or env var names) on every **K2 candidate receipt** (`WP-10` Migration 49), every **session-start / resume / fallback fact** (`WP-02`, `WP-12`), **`AgentRecordedPanel`** (`WP-17`), and a dedicated **`activeSource` line per provider in `DiagnosticsSettings`** (`WP-16`), alongside the amber `"Overridden by env var"` warning badge.

2. **Non-Binding Note on Decision 1 (`Automatic provider fallback IS allowed`):**
   - *Plan Status:* Implemented unconditionally as a visible, toggleable, and receipt-recorded policy in `WP-02`, `WP-12`, `WP-16`, and `WP-17` (default `autoFallbackEnabled = false` pending `OQ-1`).
   - *Concern:* Under Decision C (`CalibratedProbability`), Brier Score / ECE thresholds in `WP-10` are calibrated per `(model, calibrationProfileId)`. Automatically switching mid-pipeline mixes uncalibrated confidence outputs into K3's 3-band triage, and desk fallback risks bouncing between providers or sending private workspace prompts to another vendor unconsented.
   - *Mandatory v2.1 Mitigations:*
     - **K2 Calibrated-Target Gate (`WP-10`, `WP-11`, `WP-12`):** K2 automatic fallback MUST verify a **passing calibration receipt (`n >= n_min`) exists for the fallback target**; if missing or below threshold, **fail closed (`fallback_target_uncalibrated`) with NO K2 fallback**!
     - **Anti-Loop & Hop Bounds (`WP-12`):** Enforce **max `1` hop per turn/job (`MAX_FALLBACK_HOPS = 1`)**, a **5-minute cooldown (`FALLBACK_COOLDOWN_MS = 300_000`)**, and **no ping-pong** (`visitedHarnesses` prevents `A -> B -> A`).
     - **Cross-Vendor Desk Consent (`OQ-4`, `WP-12`, `WP-16`, `WP-17`):** Require explicit per-project **`crossVendorFallbackConsent == true`** (default `false`, `blocked-on-owner`) before any desk prompt or workspace context may be replayed to a different vendor!
