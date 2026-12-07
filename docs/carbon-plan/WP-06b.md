owner=Gemini
branch=gemini/agy-harness
base_branch=integration/nous-desktop
depends_on=WP-12

# WP-06b — Antigravity (`agy acp`) Harness Driver Completion (`configOptions`, Auth Mode & Mock-Stdio Tests; No Live Run)

- **Phase:** 3D (Interactive `agy` Desk Driver Parity — scheduled after `WP-12` backend/keychain/settings and before `WP-18`, with ZERO live `agy` execution in automated runs)
- **Single-Run Goal:** Complete `AgyDriver` (`src-tauri/src/acp/harnesses/agy.rs`) and its `provider_env.rs` policy hooks (`WP-12`): dynamic advertised `configOptions` parsing against `agy-init-new.jsonl`, `OQ-2` visibility rule (show `claude-*` badged `"third-party via agy"`, never default/fallback, explicit operator pick allowed, `hide_third_party_agy_models = false` by default), BYOK-ready `GEMINI_API_KEY` + visible `authMode` selection (`OQ-5` `default, owner skipped`, empty env never shadowing), and no-login `spawn_args` guard—proven 100% via mock-ACP stdio tests with **ZERO live `agy` subprocess runs**.

---

## 1. Mandatory Pre-Read & Karpathy Rules

Read `AGENTS.md`, `SUBAGENTS.md`, [`PLAN.md`](./PLAN.md) (§4, §5, §7.2, `Open owner questions — Resolved`), `src-tauri/src/acp/harnesses/agy.rs`, `src-tauri/src/acp/provider_env.rs` (from `WP-12`), `src-tauri/src/settings_store.rs` (from `WP-12`), `src-tauri/src/acp/mod.rs`, and `src/lib/__fixtures__/acp-wire/agy-init-new.jsonl`.

**FIFO, Owner-Decision & No-Live-Run Non-Negotiables:**
- **Strict No-Live-`agy` Rule (Item 4):** Do **NOT** spawn any live `agy` process or run `agy login` / `agy acp --login` in tests, scripts, or verification! Any live interactive `agy` smoke test is strictly a manual post-FIFO step run only on Adit's explicit go (`deferred = PASS`).
- **Owner Decision `OQ-2` (Show `claude-*` Badged, Never Default/Fallback, Explicit Pick Allowed):** Per `./inputs/adit-oq-answers.md` (`OQ-2`), **`hide_third_party_agy_models` defaults to `false`** (persisted via `settings_store` / `provider_env`). Advertised `claude-*` models on `agy` are **kept visible** (never stripped by default), annotated/badged **`"third-party via agy"`**, **NEVER selected as the default model (`clear_selected_model = true` if current default is `claude-*` and no explicit operator selection was made)** and **excluded from auto-fallback targets**, while **`accept_model` permits explicit operator selection** (`acp_set_option`) under Decision `7`! Only when an operator manually sets `hide_third_party_agy_models = true` in Settings are `claude-*` entries hidden.
- **Owner Skipped Item `OQ-5` (`default, owner skipped` — NOT `"decided by Adit"`):** `authMode` (`"cli_login"` default vs `"api_key"`) and `useOsKeychain` (`true` default) MUST come from `WP-12`'s visible T3 settings (`settings_store.rs` / `provider_env.rs`), marked **`default, owner skipped`** (`./inputs/adit-oq-answers.md`). `NOUS_AGY_AUTH_MODE` is honored ONLY as an explicit badged env override (empty/whitespace ignored per Dissent Mitigation 1). `useOsKeychain = false` allows non-empty `env` or native CLI login ONLY (never plaintext keyfiles per Decision `3`), and headless Linux without Secret Service fails closed (`keyring_unavailable`).
- **Item 11b:** Assert `AgyDriver::spawn_args()` equals `&["acp"]` and contains zero `"login"` / `"--login"` args.

---

## 2. Ownership & Scope Boundaries

- **Owned Paths (Write Scope):**
  - `src-tauri/src/acp/harnesses/agy.rs` (complete dynamic option parsing, auth selection, key-env declaration, and mock-stdio unit tests)
  - `src-tauri/src/acp/provider_env.rs` (wire visible auth mode and third-party model filter from settings store and non-empty env override for the interactive `agy` driver)
- **Forbidden Paths / Actions:**
  - Do NOT edit `harnesses/cursor.rs` (`WP-07`), `harnesses/grok.rs` (`WP-05`), `acp/mod.rs`, `settings_store.rs` (`WP-12` already exposes `authMode` / `hide_third_party_models` schema fields), `nous-host.rs`, `build.rs`, `capabilities/operator.json`, or `src/*`.
  - Do NOT spawn live `agy` or touch K2 adapters (`agy` is strictly an interactive desk harness, never a K2 adapter).

---

## 3. Technical Implementation Steps

1. **Dynamic `configOptions` Negotiation (`src-tauri/src/acp/harnesses/agy.rs`):**
   - Implement `post_create_session` parsing `session/new` / `session/load` `configOptions` (`model`, `mode`, `thought_level`) matching `src/lib/__fixtures__/acp-wire/agy-init-new.jsonl`.
   - Apply `hide_third_party_agy_models` policy (`OQ-2` default **`false`**): keep advertised `claude-*` (case-insensitive) models **shown** and annotate their choice metadata/description with **`"third-party via agy"`**, ensure they are **NEVER chosen as the default model (`clear_selected_model = true` / fallback to non-`claude-*` advertised Gemini choice) and NEVER auto-fallback targets**, while **permitting explicit `accept_model` selection** when explicitly picked by the operator; if an operator manually sets `hide_third_party_agy_models = true`, filter `claude-*` out. Validate `accept_model` safely without hardcoding unlisted models (Decision `7`).
   - Return `PostCreateSessionOutcome { advertised_models, config_options, clear_selected_model }` cleanly so `WP-06a`'s `acp_set_option` works identically for `agy`.
2. **Visible Auth Mode (`OQ-5` `default, owner skipped`) + Non-Empty Env Override (`harnesses/agy.rs`, `provider_env.rs`):**
   - Return `api_key_env() -> Some("GEMINI_API_KEY")`.
   - In `AgyDriver::choose_auth` & `provider_env.rs`, respect effective `auth_mode` (`"cli_login"` default [`default, owner skipped` per `OQ-5`] vs `"api_key"` from `settings_store`, overridable only by non-empty trimmed `NOUS_AGY_AUTH_MODE`):
     - `"cli_login"`: `oauth-personal` → `oauth-business` → `agent-platform` → `gemini-api-key` (only if `has_api_key`).
     - `"api_key"` and `has_api_key`: prefer `"gemini-api-key"` first before `oauth-*` (Decision `8`).
   - Empty `GEMINI_API_KEY=""` or `NOUS_AGY_AUTH_MODE=""` MUST be treated as unset (Dissent Mitigation 1).
   - Keep `auth_hint() -> "agy acp --login"` strictly as display copy (`spawn_args()` remains `&["acp"]`).

---

## 4. UI/UX Requirements

- Consumed automatically by `WP-14` (`configOptions` UI) and `WP-16` / `WP-17` (`SettingsDrawer` diagnostics & `activeSource`) once integrated before `WP-18`.

---

## 5. Acceptance Criteria & Required Proof

1. `cargo test --manifest-path src-tauri/Cargo.toml` passes **100%**, including mock-ACP stdio tests in `harnesses/agy.rs` & `provider_env.rs` proving:
   - `agy-init-new.jsonl` parses `model`, `mode`, and `thought_level`; under `OQ-2` default (`hide_third_party_agy_models = false`), `claude-*` models are **kept visible** with badge `"third-party via agy"`, NEVER selected as default/fallback target, and explicitly pickable via `acp_set_option` (`hide_third_party_agy_models = true` hides them when toggled);
   - `AgyDriver::spawn_args()` equals `&["acp"]` and contains zero `"login"` / `"--login"`;
   - Visible `auth_mode = "cli_login"` (`default, owner skipped` per `OQ-5`) selects `"oauth-personal"`, while explicit `auth_mode = "api_key"` + non-empty `GEMINI_API_KEY` selects `"gemini-api-key"` and `GEMINI_API_KEY=""` never shadows `"oauth-personal"`;
   - `acp_set_option` (`WP-06a`) works against mock `agy` stdio stream without touching live `agy`.
2. `cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings` clean.
3. Confirm `0` live `agy` child processes were spawned during tests/checks; `git diff --check` clean.
4. **Incremental Merge:** Merge `gemini/agy-harness` into `integration/nous-desktop` before final `WP-18` verification.

---

## 6. Authority Ceiling & Return Contract

- Does not run live `agy` CLI (manual post-FIFO on Adit's explicit go only; `deferred = PASS`), does not add `agy` to K2 adapters, and does not modify Cursor's harness or UI.
- Return using `SUBAGENTS.md` §10 template.
