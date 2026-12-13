<!-- Copyright (c) 2026 Ikhwan Aditya Putra. SPDX-License-Identifier: AGPL-3.0-only -->

# Nous to Mantha rebrand plan

Status: plan only. The product, the package name, and the project slug remain Nous. Mantha is the planned replacement name. Mobu is the planned mascot. This document does not perform the rename.

Base: `b39539a30d8c396adac537e4c41903870fda8903` on `main`. Counts below are match occurrences in `git ls-files` text, the same patterns as `rg`. Checked against `rg` for `\bNous\b` in `src-tauri` (111), `NOUS_[A-Z0-9_]+` in non-test `architecture/src` (387), `nous://` in `docs` (21), and `dev\.nous` in the tree (1).

This environment could not read `github.com/ikhwan-Ap/mantharouter`. Asset notes come from the attached Mobu archive (`refs/SOURCES.md`, `README.md`, and the SVG). The private repo was not modified.

## 1. Inventory

### 1.1 Counts by area

Areas: `src-tauri` is the Rust host; `architecture/src` excludes tests; `architecture/tests` is `__tests__` and `*.test.ts`; `src/ui` excludes tests; `src/tests` is UI tests; `tooling` is `.github/` and `.claude/`; `root` is everything else tracked (README, AGENTS, package files, `index.html`, `vite.config.ts`).

| Area | Files | `\bNous\b` | `NOUS_*` token | `nous://` | `X-Nous` | `nous_events` | `nous-host` | `nous-local-host` / `nous_local_host` |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| src-tauri | 55 | 111 / 15 | 124 / 21 | 15 / 3 | 7 / 2 | 4 / 3 | 2 / 2 | 89 / 17 |
| architecture/src | 302 | 121 / 49 | 387 / 86 | 13 / 6 | 5 / 3 | 53 / 20 | 0 | 3 / 3 |
| architecture/tests | 311 | 163 / 43 | 725 / 104 | 143 / 38 | 9 / 2 | 206 / 37 | 2 / 2 | 9 / 5 |
| architecture/db | 50 | 6 / 6 | 5 / 3 | 1 / 1 | 0 | 25 / 11 | 0 | 0 |
| src/ui | 106 | 44 / 19 | 7 / 7 | 11 / 6 | 2 / 1 | 1 / 1 | 0 | 1 / 1 |
| src/tests | 59 | 16 / 7 | 2 / 2 | 2 / 1 | 2 / 2 | 0 | 1 / 1 | 16 / 5 |
| docs | 53 | 299 / 39 | 343 / 36 | 21 / 10 | 7 / 3 | 58 / 21 | 33 / 15 | 47 / 5 |
| scripts | 35 | 28 / 19 | 274 / 21 | 5 / 3 | 0 | 17 / 7 | 35 / 7 | 1 / 1 |
| tooling | 6 | 11 / 5 | 1 / 1 | 0 | 0 | 0 | 0 | 0 |
| root | 29 | 48 / 6 | 69 / 4 | 0 | 0 | 3 / 2 | 3 / 1 | 0 |
| Total | | 847 | 1937 | 211 | 32 | 367 | 76 | 166 |

`NOUS_*` token counts include env vars, doc filenames (`NOUS_LIVING_PRD`), audit finding ids, and test sentinels. The operator-facing env set is section 1.6. `dev.nous` occurs once. `VITE_NOUS_` occurs once, as a declared prefix with no reader. `\bMantha\b` in the tree before this plan: 2 docs hits plus 1 root hit, all in dated history that says the Git hosting name is not a product name. `\bMobu\b`: 0.

Tracked filenames that carry the name:

- `src-tauri/src/bin/nous-host.rs`
- `scripts/nous-desktop.ts`, `scripts/__tests__/nous-desktop.test.ts`, `scripts/start-nous.ps1`, `scripts/start-nous.cmd`
- `architecture/db/migrations/2026-12-07_01_nous_events_alias_view.sql`
- `docs/design/mockups/nous-product-workspace.html`
- `docs/product/NOUS_DEFINITION_OF_DONE.md`, `docs/product/NOUS_LIVING_PRD.md`
- `docs/architecture/NOUS_LIVING_ARCHITECTURE.md`, `NOUS_CONTEXT_AND_CACHE_SPEC.md`, `NOUS_EVIDENCE_SPEC.md`, `NOUS_KNOWLEDGE_AND_DECISIONS_SPEC.md`, `NOUS_MULTI_PROJECT_CONTINUITY.md`
- `docs/plans/NOUS_MASTER_PLAN.md`, `docs/plans/archive/NOUS_MASTER_PLAN_HISTORY_2026.md`
- `docs/plans/contracts/NOUS_ACP_DESK_VS_HOST_CONTROL.md`, `NOUS_ARTIFACT_POINTER_V1.md`, `NOUS_LIFECYCLE_CONTRACT_V1.md`, `NOUS_TAURI_HOST_ADAPTER_V1.md`

### 1.2 Tauri and Rust host

`src-tauri/tauri.conf.json`

- `productName`: `"Nous"`
- `identifier`: `"dev.nous.localhost"` (the only `dev.nous` in the tree)
- window `title`: `"Nous"`, label `operator` (not a brand string)
- `bundle.active`: `false`, `targets`: `[]`. No installer, no OS deep-link registration, no tray config.

`src-tauri/Cargo.toml`: package `nous-local-host`, lib `nous_local_host`. No `[[bin]]` table. The binary name is the filename `src-tauri/src/bin/nous-host.rs`, so Cargo builds `nous-host`. `src-tauri/Cargo.lock` repeats the package name.

`src-tauri/src/brand.rs` is the host identity module:

- `KEYCHAIN_SERVICE = "nous"`
- `SESSION_HEADER = "X-Nous-Session"`, alias `X-Lifecycle-Session`
- `ENV_PREFIX = "NOUS_"`, alias prefix `LIFECYCLE_`
- `IPC_SCHEME = "nous://"`, `ACP_EVENT_CHANNEL = "nous://acp"`
- `EVENTS_TABLE = "nous_events"`, `EVENTS_ALIAS_VIEW = "lifecycle_events"`

`src-tauri/src/lib.rs` re-exports those constants and documents the crate as the Nous local host. `src-tauri/src/bin/nous-host.rs` is the window process. There is no `set_title` call and no `TrayIcon`. The window title comes only from `tauri.conf.json`.

`src-tauri/capabilities/operator.json` identifier is `operator-host`. That is an ACL id, not the product name. Leave it.

Icons today, and they are placeholders:

- `src-tauri/icons/icon.png` is a 32×32 PNG.
- `src-tauri/icons/icon.ico` is the Windows resource.
- `src-tauri/icons/make-icon.mjs` regenerates that `.ico` as a ring on a dark ground. Its own comment says the art is temporary.

App data is not the Tauri identifier directory. `default_app_data_dir()` in `src-tauri/src/settings_store.rs` (line 471) is:

1. `NOUS_APP_DATA_DIR` if set and non-empty
2. else `%LOCALAPPDATA%\nous` when `LOCALAPPDATA` is set
3. else `$XDG_CONFIG_HOME/nous`
4. else `~/.config/nous`
5. else the temp dir plus `nous`

Files under that directory: `settings.json` (`default_settings_path`) and `acp-thread-index.json` (`src-tauri/src/acp/thread_index.rs`).

The service handoff is a different path. `src-tauri/src/endpoint.rs` `LocalAdmissionAuthority::default` joins `nous/host-endpoint.json` onto `LOCALAPPDATA`, or else `HOME` / `USERPROFILE`. The TypeScript writer is `handoffPath()` in `architecture/src/lib/integrations/host-endpoint-handoff.ts`: `join(LOCALAPPDATA or homedir(), 'nous', 'host-endpoint.json')`. On Linux that is `~/nous/host-endpoint.json`, not `~/.config/nous`. The file holds the loopback bearer token. Mode `0600` is asserted by `scripts/acceptance/golden-path-usability-smoke.ts`.

`scripts/enforce-file-permissions.ps1` and `architecture/src/cli/security-audit.ts` also look for `%LOCALAPPDATA%\nous\config.yaml`. Treat it as part of the same directory if it exists.

Keychain: `OsKeychain::new` in `src-tauri/src/keychain.rs` uses `brand::KEYCHAIN_SERVICE` (`"nous"`). Accounts are provider ids (`jev` and the other provider ids in the settings store), not the product name. The availability probe account is `__nous_availability_probe__`. Linux Secret Service, macOS Keychain, and Windows Credential Manager are all keyed by service plus account. macOS and Windows custody are still marked `UNPROVEN` in that file.

### 1.3 TypeScript core

Second copy of the identity module: `architecture/src/lib/brand/brand-identity.ts`. Same constants as the Rust file, plus `BRAND_NAME = 'Nous'`. `readBrandEnv` tries `NOUS_<SUFFIX>`, then caller aliases, then `LIFECYCLE_<SUFFIX>`. Most production reads do not call it. They use `process.env.NOUS_*` directly.

Third copy: `src/lib/brand-identity.ts`. Same constants, plus `BRAND_SESSION_STORAGE_KEY = 'nous.session'`, `VITE_BRAND_ENV_PREFIX = 'VITE_NOUS_'`, and `VITE_ENV_PREFIX_ALIASES = ['VITE_']`. The Vite prefix has no reader. The live Vite env in `src/config.ts` is `VITE_API_BASE_URL`.

Parity is enforced by `architecture/src/lib/brand/__tests__/brand-identity.test.ts`. It imports the frontend module and compares constants, and it regex-matches the Rust source for `KEYCHAIN_SERVICE = "nous"`, `X-Nous-Session`, `NOUS_`, `nous://`, and `nous://acp`. `normalizeBrandPointer('lifecycle://acp')` must return `nous://acp`. A display-name change that does not update all three modules and this test fails the suite.

Table creation: `NOUS_EVENTS_SCHEMA_SQL` in `architecture/src/lib/events/store.ts` is `CREATE TABLE IF NOT EXISTS nous_events`. Migration `architecture/db/migrations/2026-12-07_01_nous_events_alias_view.sql` is `CREATE OR REPLACE VIEW lifecycle_events AS SELECT * FROM nous_events`. Other migrations alter `nous_events` in place (idempotency, projections). They do not create a second events table.

Pointer schemes accepted by `architecture/src/lib/lifecycle/contracts.ts` `POINTER_SCHEMES` are the brand scheme, `artifact`, `git`, and the deprecated inbound rewind scheme. That last scheme is specified only as a fail-closed parser in `docs/plans/contracts/NOUS_ARTIFACT_POINTER_V1.md`. It is not a product name and this rebrand must not rename it, emit it, or mention its token in a new doc (the docs guard rejects that token outside a fixed allowlist). `nous://` is the stored canonical pointer. `lifecycle://` normalizes to it.

Session header: `architecture/src/lib/http/cors.ts` advertises `Content-Type, Authorization, X-Nous-Session`. The server accepts `X-Lifecycle-Session` in `resolveSessionHeader`, and the CORS comment says that alias is not added to the preflight list. A browser that sends only a new header name will be dropped on preflight until the allow list names it. The packaged window is `tauri.localhost` and does not depend on that preflight; the Vite dev UI does.

Project slug default `'nous'` is compiled in `architecture/src/lib/context/context-budget.ts`, `architecture/src/lib/commands/hook-builtins.ts`, and `architecture/src/lib/commands/memory-hook.ts` (`NOUS_PROJECT_SLUG || 'nous'`). That slug is the governed project for this repo. It is not the display name.

Package: root `package.json` `"name": "nous"`, description `"Nous development-mode controller"`, no `publishConfig`. Scripts that carry the name: `nous:mcp`, `nous:worker`, `nous:v2:server`. `package-lock.json` repeats `"name": "nous"`. `vite.config.ts` reads `NOUS_V2_API_TOKEN` and `NOUS_V2_PORT`.

Startup status string `NOUS_V2_SERVER_RUNNING` is a JSON field in `architecture/src/server.ts`, not an env var. Audit finding ids in `architecture/src/cli/security-audit.ts` (`NOUS_HARDCODED_KEY`, `NOUS_TIRITH_FAIL_OPEN`, `NOUS_LAZY_INSTALLS`, `NOUS_PRE_UPDATE_BACKUP`, `NOUS_CHECKPOINTS_DISABLED`) are report ids, not env vars.

### 1.4 Desktop UI strings

The shell mark is a four-point star, not a wordmark. `NousMark` in `src/components/layout/Sidebar.tsx` (aria-label `Nous`). `index.html` inlines the same star as the favicon and sets `<title>Nous Dashboard</title>`.

User-visible strings that say Nous (comments in the same files are extra):

| Path | String |
|---|---|
| `src/App.tsx` | `Connecting to the local Nous service…`; alert title `Nous service unavailable` |
| `src/components/shared/ErrorAlert.tsx` | `Nous service unavailable`; `The local Nous service refused…` |
| `src/lib/api.ts` | `The local Nous service requires backend setup…`; `The requested Nous resource was not found.`; `The Nous service did not provide an active project identity.`; `The local Nous service is unavailable.` |
| `src/lib/lifecycle.ts` | `start Nous service and verify connection.`; `verify the Nous service.` |
| `src/lib/work-canvas.ts` | `Nous is not connected to a host right now.` |
| `src/lib/host-session.ts` | `Nous has not admitted this work, so the host will not start it.` |
| `src/lib/acp-desk.ts` | login hints ending `Nous will not start another login.`; `Nous did not admit this session.` |
| `src/components/workspace/AgentDesk.tsx` | `Nous did not issue a desktop session.`; `recorded in Nous` |
| `src/components/workspace/AgentRecordedPanel.tsx` | `Recorded in Nous`; the local-window vs durable-SHA sentence |
| `src/components/workspace/AgentDiffDrawer.tsx` | `only digests & SHAs record in Nous.` |
| `src/hooks/useEventStream.ts` | `Nous live events connected`; `Nous event ignored`; `Nous live events reconnecting` |
| `src/lib/acp-types.ts` | `[Nous Continuity Handoff v1]` and `[/Nous Continuity Handoff]` |
| `src/components/layout/Sidebar.tsx` | aria-label `Nous` |

Rust duplicates of the handoff markers: `src-tauri/src/acp/resume.rs` (`CONTINUITY_HANDOFF_HEADER`) and `src-tauri/src/acp/context_bridge.rs` (`[Nous K5 Task Context v1]`, `[/Nous K5 Task Context]`). Those strings are matched by harness tests, including hostile-input cases in `src-tauri/src/acp/tests.rs` and `src-tauri/tests/acp_us05b.rs`. They are a wire format, not a label.

Browser storage:

- `src/lib/api.ts` writes `nous.session` to `sessionStorage` (the session token). It is not `localStorage`.
- `src/stores/appStore.ts` persists theme under the zustand key `nous-app` (`localStorage`).

There is no About route and no tray. Empty copy that does not say Nous, and is still a Mobu surface: `src/pages/artifacts/index.tsx` (`No evidence recorded`, `Evidence unavailable`) and the graphify empty state in `src/pages/graphify/`. Page components under `src/pages/` do not contain the word Nous.

### 1.5 On-disk data and database names

Three roots, and they are not the same directory.

| What | Path | Defined in |
|---|---|---|
| Settings and thread index | `NOUS_APP_DATA_DIR`, else `%LOCALAPPDATA%\nous`, else `$XDG_CONFIG_HOME/nous`, else `~/.config/nous` | `src-tauri/src/settings_store.rs` |
| Handoff token file | `%LOCALAPPDATA%\nous\host-endpoint.json` or `~/nous/host-endpoint.json` | `src-tauri/src/endpoint.rs`, `architecture/src/lib/integrations/host-endpoint-handoff.ts`, `scripts/start-nous.ps1` |
| Managed Postgres data | `NOUS_PG_DATA`, else `$XDG_DATA_HOME/nous/pg`, else `%LOCALAPPDATA%\nous\pg`, else `~/.local/share/nous/pg` | `resolveDesktopPgDataDir` in `scripts/nous-desktop.ts` |

Managed cluster constants in `scripts/nous-desktop.ts`: port `54329` (`DEFAULT_DESKTOP_PG_PORT` / `NOUS_PG_PORT`), role `nous` (`DEFAULT_DESKTOP_PG_USER`), database `nous` (`DEFAULT_DESKTOP_PG_DB`). `DATABASE_URL` wins over `NOUS_DATABASE_URL`; both skip the managed cluster.

Acceptance cluster, test-only: database and role `nous_acceptance`, data dir `join(tmpdir(), 'nous-acceptance-pg')` or `NOUS_PG_DATA_DIR`, port `55433`. `scripts/acceptance/guard.ts` and `scripts/acceptance/local-pg.ts`.

Migration ledger table: `nous_schema_migrations` (`MIGRATIONS_TABLE` in `scripts/nous-desktop.ts`). Renaming it makes the runner re-apply migrations.

Events table `nous_events`. View `lifecycle_events`. No OS-registered URL scheme. `nous://` is an internal pointer and the ACP event channel name `nous://acp`. Tauri's asset origin is `tauri.localhost` (`src/lib/desktop-api-transport.ts`). CSP in `tauri.conf.json` allows `'self'`, `ipc:`, and `http://ipc.localhost`.

### 1.6 Env contract

`readBrandEnv` / `read_brand_env` cover only callers that use them. The list below is what production code actually reads. One release of aliases means every one of these sites, not a single helper.

Process and data: `NOUS_DATABASE_URL`, `NOUS_WORKER_DATABASE_URL`, `NOUS_HOOK_DATABASE_URL`, `NOUS_ROOT`, `NOUS_PROJECT_SLUG`, `NOUS_PROJECT_ID`, `NOUS_PROJECT`, `NOUS_PROJECT_ROOT`, `NOUS_PROJECTS_ROOT`, `NOUS_APP_DATA_DIR`, `NOUS_PG_DATA`, `NOUS_PG_PORT`, `NOUS_PG_BIN`, `NOUS_PG_DATA_DIR`, `NOUS_HOST_BIN`, `NOUS_ACCEPTANCE_DATABASE_URL`.

Server: `NOUS_V2_API_TOKEN`, `NOUS_V2_BIND`, `NOUS_V2_PORT`, `NOUS_V2_ALLOWED_ORIGIN`, `NOUS_V2_RATE_LIMIT_PER_MINUTE`, `NOUS_V2_MUTATION_RATE_LIMIT_PER_MINUTE`, `NOUS_V2_MAX_BODY_BYTES`, `NOUS_V2_MAX_MESSAGE_CHARS`, `NOUS_V2_TRUST_PROXY`, `NOUS_DEBUG`, `NOUS_AUTONOMOUS_ENABLED`, `NOUS_RUNTIME_ENABLED`, `NOUS_WRITE_ACCESS_ENABLED`, `NOUS_ALLOW_SELF_PROJECT`, `NOUS_MAX_BROWSER_SESSIONS`, `NOUS_POST_TURN_PROJECTION_DEBOUNCE_MS`, `NOUS_MCP_JOB_WATCH_MAX_MS`, `NOUS_MCP_NEUTRAL_AUDIENCE`, `NOUS_MCP_NEUTRAL_APPROVED_OPERATIONS`, `NOUS_MEMORY_AUTO_HOOK`, `NOUS_MEMORY_FORGET`, `NOUS_MEMORY_FORGET_ENABLED`.

Flags: `NOUS_MANDATORY_CONTEXT_TASK_ENABLED`, `NOUS_MANDATORY_CONTEXT_ORIENTATION_ENABLED`, `NOUS_MISSION_KNOWLEDGE_ADVISORY_ENABLED`, `NOUS_ORIENTATION_KNOWLEDGE_OVERVIEW_ENABLED`.

Host and providers: `NOUS_K2_ADAPTER`, `NOUS_K2_JEV_ENDPOINT`, `NOUS_K2_MODEL`, `NOUS_K2_JEV_TOKEN`, `NOUS_K2_ACTIVE_SOURCE`, `NOUS_K2_KEYRING_STATUS`, `NOUS_KEYCHAIN_DISABLE`, `NOUS_AGY_AUTH_MODE`, `NOUS_AGY_MODEL`, `NOUS_CURSOR_MODEL`, `NOUS_GROK_MODEL`, `NOUS_HARNESS`, `NOUS_HARNESS_CWD`, `NOUS_START_EXECUTION_ID`, `NOUS_START_PROJECT_ID`, `NOUS_START_SESSION_ID`.

Test-only keys, rename with the harness, do not document them as operator config: `NOUS_KEYCHAIN_TEST_CHILD_OP`, `NOUS_KEYCHAIN_TEST_SERVICE`, `NOUS_KEYCHAIN_TEST_ACCOUNT`, `NOUS_KEYCHAIN_TEST_SECRET`, `NOUS_TEST_ACP_NEW_STARTUP_POLICY`, `NOUS_TEST_SESSION_TOKEN`, `NOUS_GENUINE_HOST_ACCEPTANCE`. Golden-path sentinels `NOUS_GOLDEN_*` in `scripts/acceptance/golden-path-usability-smoke.ts` are fixture strings inside payloads, not env vars.

`VITE_NOUS_` is unused. Do not invent readers for it.

### 1.7 Tests and docs that pin the name

Display and protocol locks:

- `architecture/src/lib/brand/__tests__/brand-identity.test.ts` (constants, Rust source regex, `lifecycle://` to `nous://`)
- `src-tauri/src/brand.rs` tests (`constants_match_canonical_nous_identity`)
- `src/lib/api.test.ts`, `src/lib/error-boundary.test.ts`, `src/lib/browser-capture.test.ts` (title `Nous`)
- `src/lib/host-session-pane.test.ts`, `src/lib/work-composer-input.test.ts`, `src/lib/lifecycle-work-canvas.test.ts` (the packaged-window sentences)
- `architecture/src/lib/http/__tests__/cors-session-header.test.ts`
- `scripts/__tests__/nous-desktop.test.ts` (PG paths, slug `nous`)
- `scripts/acceptance/golden-path-usability-smoke.ts` (database `nous_acceptance`, slug `nous`, `nous-host`, `nous_events`)

Docs guards that a careless rebrand will trip:

- `architecture/src/__tests__/guards/legacy-branding-docs-removed.test.ts` scans `docs/`, skills, and root markdown. It rejects a retired-runtime token and a retired design-attribution token. It does not ban the planned name. A new doc under `docs/` must not contain either token.
- `architecture/src/__tests__/guards/legacy-experiment-evidence-and-reactivation.test.ts` scans the whole tracked tree for the same retired token, and it rejects tracked files that contain a NUL byte unless the path is listed in `architecture/src/__tests__/guards/tracked-binary-assets.ts`.
- `architecture/src/__tests__/guards/acceptance-harness-guard.test.ts` requires specific receipts to remain in `AGENTS.md`, `README.md`, the DoD, the PRD, the master plan, and the living architecture. Rewriting those files on rebrand day has to keep those receipts.
- `docs/product/NOUS_DEFINITION_OF_DONE.md` and `docs/product/NOUS_LIVING_PRD.md` state that the product, package name, and slug are `nous`. Changing that sentence is the rebrand, and it belongs on rebrand day together with the guards that quote it.

CI: `.github/dependabot.yml` has one comment that says Nous. No workflow files.

Launchers: `scripts/nous-desktop.ts`, `scripts/start-nous.ps1`, `scripts/start-nous.cmd`. The PowerShell launcher's own header says it is a developer launcher, not a packaged installer, and that `bundle.active` is still false.

Git remote recorded in `AGENTS.md`: `github.com/ikhwan-Ap/Nous`. Renaming the GitHub repository is not required for the display name and would break every clone. Leave it.

## 2. Classification and migration

Cosmetic: safe to change when the display string changes, no data moves. User-data: a developer machine already has bytes under the old name. API/contract: scripts, shells, stored rows, or tests will break unless the old name keeps working for one release.

| Item | Class | What to do |
|---|---|---|
| `productName`, window title, `<title>`, sidebar aria-label, the UI strings in section 1.4, README H1 | Cosmetic | Read them from `BRAND_NAME`. Change the constant on rebrand day. |
| Four-point star and the ring `.ico` | Cosmetic | Replace with Mobu. Stop `make-icon.mjs` from writing the ring back. |
| Doc prose and doc filenames | Cosmetic, high conflict | Change titles on rebrand day. Keep filenames through the alias release so links survive. Do not drop acceptance-harness receipts. |
| `package.json` name, npm scripts `nous:*`, lockfiles | API/contract for tooling | No publish config in-tree. Rename on rebrand day only if nothing outside the repo imports the package. Lockfile churn conflicts with open branches, so it is not a prep change. |
| Crate `nous-local-host` / `nous_local_host` | API/contract inside the repo | Every Rust path uses the crate name. Keep it through the alias release. A rename is a wide diff with no user benefit. |
| Binary `nous-host` | API/contract | `scripts/nous-desktop.ts`, smoke scripts, and `NOUS_HOST_BIN` launch it. Keep the binary name. A later release may add a second name; do not remove `nous-host` in the first rebrand. |
| `operator-host` capability id | Leave | ACL id. |
| `dev.nous.localhost` | User-data once an installer exists | `bundle.active` is false, so no shipped install exists from this tree. Change the identifier before the first installer, not after. WebView storage for the old id, if any dev machine has it, will not follow. |
| Settings dir, thread index, `config.yaml` if present | User-data | New default `mantha` beside the old `nous` segment. On first run, if the new dir is missing and the old dir exists, copy `settings.json` and `acp-thread-index.json`. Leave the old dir. Honor `NOUS_APP_DATA_DIR` and a new `MANTHA_APP_DATA_DIR` (new name wins). |
| `~/nous/host-endpoint.json` and `%LOCALAPPDATA%\nous\host-endpoint.json` | User-data, secret | Copy the file to the new directory if the new file is absent. Do not log, print, or commit it. Keep mode `0600`. Leaving the old file in place is fine: it is a bearer for a local port, and the next service start rewrites it. |
| Postgres data dir `…/nous/pg`, role `nous`, database `nous` | User-data and contract | Do not `initdb` a second cluster because the path changed. First run: if the new data dir is absent and the old one exists, keep using the old dir and record that choice, or copy only while the postmaster is stopped. Do not rename the role or the database in the first release. Existing `NOUS_DATABASE_URL` values point at database `nous`. `DATABASE_URL` stays the unprefixed override. |
| `nous_events`, `nous_schema_migrations` | User-data and contract | Do not rename. Add `CREATE OR REPLACE VIEW mantha_events AS SELECT * FROM nous_events` only if a reader needs the new name. The physical table stays. Renaming the ledger table re-applies migrations. |
| `nous://` and `nous://acp` | API/contract | Keep writing `nous://`. Accept `mantha://` as an alias that normalizes to `nous://`, the same way `lifecycle://` already does. Do not rewrite stored pointer rows in the first release. |
| `X-Nous-Session` | API/contract | Keep emitting it. Accept `X-Mantha-Session` server-side. Add the new name to `ALLOWED_REQUEST_HEADERS` in `architecture/src/lib/http/cors.ts` before any browser client sends it. Do not remove `X-Nous-Session` from the allow list in the same release. |
| `NOUS_*` env | API/contract | Canonical prefix becomes `MANTHA_`. `NOUS_` remains a fallback for one release, blank values must not shadow the fallback (the helper already does this for `LIFECYCLE_`). Implement the fallback at every literal `process.env` / `std::env::var` site in section 1.6. `LIFECYCLE_` stays as the older alias. |
| Keychain service `nous` | User-data | New service name `mantha`. On get-miss, read service `nous` for the same account and copy. Do not delete the old entry in that release. Probe account can change with the service; it holds no user secret. |
| `sessionStorage` `nous.session`, `localStorage` `nous-app` | User-data, low | If the new key is absent, read the old key. A missed session key only mints a new browser session. A missed `nous-app` key resets theme to the default. |
| Project slug `nous` | User-data | Do not change. Display name and slug are different. A new slug splits `projects` history. |
| Handoff markers `[Nous K5 Task Context v1]` and `[Nous Continuity Handoff v1]` | API/contract | Leave the wire tokens. Tests reject lookalikes on purpose. A display rename does not require a new marker version. |
| `NOUS_V2_SERVER_RUNNING` and audit finding ids | API/contract for log scrapers | Leave them, or alias in the reader. Not user data. |
| Acceptance database `nous_acceptance` | Test contract | Rename only inside the harness, in the same change as the tests. No user cluster uses it. |
| GitHub repo name | Leave | Hosting name. `AGENTS.md` already says it is not the product name. |
| Deprecated inbound rewind scheme | Leave | Fail-closed parser. Not part of this rebrand. |

Directory migration shape, same for settings and PG data:

1. Resolve the new path.
2. If it already has the expected file or cluster, use it.
3. If it does not, and the old path does, copy (settings files) or adopt (PG data dir, postmaster stopped). Write a one-line marker in the new dir that names the source path and nothing else. No token, no DSN.
4. Do not delete the old path in that release.
5. If both exist and differ, use the new path and surface a single visible warning that the old directory was left in place. Do not merge JSON blindly.

## 3. Mobu

### 3.1 What ships

| Asset | Owner | Ship |
|---|---|---|
| `mobu.svg` and the side-view loader drawn from it (`mobu-side.ts`, `mobu-loader.ts`, `mobu-loader.css`, `MobuLoader.tsx`) | Original artwork, Ikhwan Aditya Putra. The archive has no separate license file. This repo adds it under AGPL-3.0-only. | Yes |
| Kinematics notes citing Fish et al. 2016, Aerospace 3(3):20 | Paper is a citation. Do not copy the paper. | Cite only |
| `refs/ref1.jpg` … `ref6.jpg` | Wikimedia Commons, CC BY or CC BY-SA, per each file page. `refs/SOURCES.md` says internal drawing references. | No |
| `manta-compare.png` | Comparison board that includes those photographs. | No |
| `loader.gif`, `shot-*.png` | Recordings and screenshots. Homepage shots include other companies' marks. The gif is 647 KB. | No |
| `logos.ts` and the Mantha homepage section (`ManthaFlow.tsx`, `mantha-flow.ts`, `mantha-flow.css`) | Logo SVGs from `@lobehub/icons` (MIT). Marks stay with each company. Metrics in that section are simulated. | No, not in the desktop app |
| Prep rasters in `branding/mantha/preview/` | Rendered here from the SVG. | Yes, as previews only. They are not `src-tauri/icons`. |

### 3.2 Icon set

Tauri CLI 2.11.5 (`crates/tauri-cli/src/icon.rs`) accepts a square PNG or SVG. SVG is drawn at each target size with resvg; the scale is `target / svg height`, so the master must be square (`width` and `height` equal, square viewBox). Command, into a scratch directory:

```bash
npx @tauri-apps/cli@2.11.5 icon branding/mantha/mobu-icon-master.svg --output /tmp/mantha-icons
```

Default outputs at that version:

- PNG: `32x32.png`, `64x64.png`, `128x128.png`, `128x128@2x.png` (256), `icon.png` (512)
- `icon.ico` layers: 16, 24, 32, 48, 64, 256
- `icon.icns` from the CLI's `helpers/icns.json`
- Windows appx: `StoreLogo.png` (50) and `Square{30,44,71,89,107,142,150,284,310}x{same}Logo.png`
- iOS `AppIcon-*` and Android mipmaps

This app has no iOS or Android target and `bundle.active` is false. Review the desktop PNG, `.ico`, and `.icns`. Do not commit the mobile set unless a mobile target exists. Do not write this output over `src-tauri/icons` until that review. Then delete or retarget `src-tauri/icons/make-icon.mjs` so the next run does not restore the ring.

Padding: `mobu-icon-master.svg` insets the drawing by 96 px on a 1024 canvas so a squircle mask does not clip the wingtips.

Legibility, from the previews rendered in `branding/mantha/preview/` (cream ground `#f5f4ed`, ink ground `#292b28`):

- 128 px and 64 px: the face, belly, wings, and tail read on both grounds. Ink ground is the higher contrast. Cream ground matches the belly color and is the right default tile, because a transparent icon disappears on a light wallpaper and the dark stroke (`#292b28`) disappears on a dark wallpaper.
- 32 px full illustration: the wing curve remains; eyes and gills do not. Eye radius in the source is 8.8 in a 416-wide viewBox, about half a pixel at 32 px after padding.
- 16 px full illustration: a few gray pixels. Not a face.
- `mobu-icon-small.svg` drops strokes and gill lines and enlarges the eyes. 64 px reads. 32 px is a manta silhouette with eyes that are barely there. 16 px is still a blob.
- `mobu-tray.svg` is a black silhouette. At 32 px and 22 px the wings read. At 16 px it is the only version that still has a wing shape. There is no tray in the app today. When one is added, use this file as a macOS template image (black plus alpha), not the color illustration.

Rebrand-day icon install: run `tauri icon` from `mobu-icon-master.svg` for 64 px and above. Replace the 16, 24, and 32 px `.ico` layers and `32x32.png` with rasters of `mobu-icon-small.svg`. Keep `mobu-tray.svg` out of the app-icon set and ready for a tray.

### 3.3 Boot and loading

The packaged window is static files on `tauri.localhost` with no dev proxy (`src/lib/desktop-api-transport.ts`, `src-tauri/src/bin/nous-host.rs`). The first screen is `WorkspaceBootstrap` in `src/App.tsx`: a sentence and `DesktopHostStatus`. `App.tsx` eagerly imports every page, so that sentence does not paint until the bundle has parsed.

Port the side-view loader only. Source sizes in the archive: `mobu-side.ts` 13779 bytes, `mobu-loader.ts` 6127, `mobu-loader.css` 1680, `MobuLoader.tsx` 1379. Do not import `mantha-flow.ts` (49402), `mantha-flow.css` (13761), `logos.ts` (22645), or `mobu-swim.ts`. Strip the Next `"use client"` directive. Map colors onto the shell tokens in `src/index.css`. Do not add a `--mantha-*` token set.

Order:

1. First paint is an inline copy of the padded Mobu SVG in `index.html`, plus the existing title. No canvas, no extra script. The webview has something to show before the bundle runs.
2. After hydration, `WorkspaceBootstrap` keeps that static SVG. It may `import()` the canvas loader only after the first paint, and only when `prefers-reduced-motion` is not set.
3. The archive loader always schedules one `requestAnimationFrame`, then cancels it when motion is off (`mobu-loader.ts`). The port should not schedule a frame when motion is off: draw the resting pose once.
4. Reduced motion is already a shell rule in `src/index.css`. The loader follows the same media query. Default `motion: "auto"`.
5. Determinate mode is unused until boot has a real fraction. Indeterminate is the honest state while `bootstrapWorkspace()` has no progress value.

Empty states in section 1.4 get the static SVG, not the canvas loop. An About surface does not exist. Add one that shows the 128 px mark, the product name from `BRAND_NAME`, the version from `tauri.conf.json` (`0.1.0` today), and the AGPL-3.0-only line with the copyright holder Ikhwan Aditya Putra. README hero, on rebrand day, is `mobu-icon-master.svg` under the H1. Not in this change.

Do not put the mascot into event payloads, evidence bodies, or prompts.

## 4. Rollout

Open feature branches are why the rename waits. Any edit to `brand.rs`, `App.tsx`, `package.json`, or the living docs will conflict. This branch adds files and registers the new PNGs on the binary allowlist. It does not change a string the app shows.

### Step 0. This change. Risk: low

Lands now. New docs and `branding/mantha/`. No runtime change. The allowlist edit is the NUL-byte scan in `tracked-binary-assets.ts`; without it the new PNGs fail `tracked-tree-text-safety.test.ts` and the retired-runtime scan.

### Step 1. Point the UI at the existing brand module, value still `Nous`. Risk: medium conflict, low behavior

Do this when the UI files in section 1.4 are not mid-edit on another branch. There is already one module per layer (`src/lib/brand-identity.ts`, `architecture/src/lib/brand/brand-identity.ts`, `src-tauri/src/brand.rs`). Do not add a fourth. Replace hardcoded display strings with `BRAND_NAME`. Leave schemes, env, paths, and the constant value. Tests that assert the rendered sentence still pass. Tests that freeze component source will need a one-line update. Protocols do not move.

### Step 2. Rebrand day, display only. Risk: medium, and high if feature branches are still open

One change, after step 1:

- `BRAND_NAME` in all three modules becomes `Mantha`. The parity test updates with it.
- `tauri.conf.json` `productName` and window `title`. `index.html` title and favicon.
- Sidebar mark, README H1 and hero, About if it exists by then.
- Install reviewed icons. Retarget `make-icon.mjs`.
- Doc titles. Keep doc filenames. Keep every receipt `acceptance-harness-guard.test.ts` requires.
- Update the sentences in `AGENTS.md`, the PRD, and the DoD that say the product name is Nous. Keep the slug sentence.

Do not in this step: env prefix, header, scheme, directories, keychain service, table, role, database name, binary, crate, GitHub repo, project slug, handoff marker tokens.

### Step 3. Compatibility release. Risk: high

Can ship in the same version as step 2 only if the aliases are in that version before anyone's data is looked up under the new path. The safe order inside the release is: read old, write new, delete nothing.

- `MANTHA_` canonical, `NOUS_` fallback, at every site in section 1.6. Blank does not shadow.
- Header and CORS as in section 2. Keep emitting `X-Nous-Session`.
- `mantha://` accepted and normalized to stored `nous://`. No row rewrite.
- Optional view `mantha_events`. Table name unchanged.
- Directory and keychain migration from section 2. Copy, do not move. No token in logs.
- Storage keys: read old if new is absent.
- Change `dev.nous.localhost` only if `bundle.active` is still false. If an installer has shipped, this becomes a separate migration and should have been done first.
- Acceptance harness database name updates with its tests, not with the user cluster.

### Step 4. After one release on the aliases. Risk: medium, and only with a rehearsal

Stop advertising `NOUS_` in new docs. Keep reading it until a dated removal. A second binary name may appear; `nous-host` stays. A physical rename of `nous_events` or the project slug is a separate migration rehearsed on a copy of the cluster, not part of the display rebrand.

## 5. Highest-risk rename items

1. Postgres directory `…/nous/pg` plus role and database `nous`. A new path that `initdb`s looks like an empty app.
2. Three roots (settings, `host-endpoint.json`, PG data), not one folder. Migrating one of them and not the others looks like partial data loss. The handoff file is a secret.
3. Keychain service `nous`. Provider secrets are invisible under a new service name until they are copied.
4. Table `nous_events` and ledger `nous_schema_migrations`. A rename rewrites the durable log or re-applies migrations. 367 `nous_events` matches, most of them in tests and SQL.
5. Stored `nous://` pointers. 211 matches. Rewriting rows changes artifact identity. Alias instead.
6. `NOUS_*` read literally at the sites in section 1.6. The `LIFECYCLE_` helper does not cover them. Shells and launchers break.
7. `X-Nous-Session` and the CORS allow list. A new header that is not listed is dropped on preflight for the dev UI.
8. Identifier `dev.nous.localhost` after an installer exists. The OS treats the new id as a different app. It is still safe only while `bundle.active` is false.
9. Binary `nous-host` and crate `nous_local_host`. Wide diff, smoke scripts, and `NOUS_HOST_BIN`. Keep the names.
10. Project slug `nous`, plus the tests and living docs that pin it (`brand-identity.test.ts`, golden-path, DoD, PRD, `AGENTS.md`). Changing the slug splits project history. Changing the docs without the pinned receipts fails the harness guard.
