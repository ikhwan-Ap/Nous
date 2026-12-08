# Contributing to Nous

Thanks for helping improve Nous. Keep changes focused, verifiable, and grounded in live code rather than assumptions. For architectural invariants, delivery-channel boundaries, and evidence rules, also read [`AGENTS.md`](AGENTS.md).

## Prerequisites

- **Node.js** `>=26.14.0`, the current Active LTS (with `npm`); `.nvmrc` pins `26.14.0`, so `nvm use` / `fnm use` picks it up
- **Rust** `>=1.100.1` (Rust 2024 edition, with `clippy`; `rust-version` is set in `src-tauri/Cargo.toml`)
- **PostgreSQL 17** (PostgreSQL 16–18 server binaries: `initdb`, `pg_ctl`, `createdb`, `postgres` — `npm run desktop` starts and manages a local cluster automatically when binaries are present, or uses `DATABASE_URL` / `NOUS_DATABASE_URL`)
- **Linux system libraries** (for Tauri / WebKitGTK and D-Bus keyring):
  ```bash
  sudo apt-get install -y \
    libwebkit2gtk-4.1-dev libgtk-3-dev libayatana-appindicator3-dev \
    librsvg2-dev libsoup-3.0-dev libjavascriptcoregtk-4.1-dev \
    libdbus-1-dev build-essential pkg-config libssl-dev patchelf
  ```
- One installed and signed-in ACP harness (`cursor-agent`, `agy`, or `claude-agent-acp`) if you are testing the desktop Agent desk interactively.

## Local Setup

```bash
npm ci
npm run doctor
```

`npm run doctor` is read-only and verifies your Node version, core packages, and local PostgreSQL binaries without modifying configuration or reading `.env`.

### Running the Desktop App

`v0.1` runs from source via the local supervisor (`scripts/nous-desktop.ts`):

```bash
# Production-mode UI build + managed PostgreSQL + backend + Tauri window
npm run desktop

# Hot-reloading Vite dev server (:4501) + backend (:4500) + Tauri window
npm run desktop:dev
```

There is no project-folder picker in the UI yet. To point the Agent desk at another repository instead of the Nous checkout, set `NOUS_HARNESS_CWD`:

```bash
NOUS_HARNESS_CWD=/absolute/path/to/your/repo npm run desktop
```

## Running Checks and Tests

For fast local iteration on your branch diff, run `npm run gate` (`node scripts/affected-gate.mjs`, or add `--dry-run` to preview commands). It runs only impacted TypeScript/Rust checks plus the always-on guard, security audit, and `git diff --check` floor; GitHub CI always runs the full suite.

Run the relevant checks before opening a pull request:

```bash
# TypeScript typecheck (backend + frontend)
npm run typecheck

# Repository secret and hygiene scan (must report 0 high findings)
npm run security:audit

# Fast TypeScript unit and guard suites (no PostgreSQL or browser needed)
npm run test:unit
npm run test:guards

# Production frontend build + full TypeScript test suite (includes browser suites)
npm run build
npm test
```

Rust host checks (`src-tauri/`):

```bash
# TAURI_CONFIG avoids requiring a prebuilt dist/ directory.
TAURI_CONFIG='{"build":{"frontendDist":"icons"}}' \
  cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings

TAURI_CONFIG='{"build":{"frontendDist":"icons"}}' \
  cargo test --manifest-path src-tauri/Cargo.toml
```

Optional guarded PostgreSQL acceptance suites run only against a disposable loopback cluster on `127.0.0.1:55433`; see [`scripts/acceptance/README.md`](scripts/acceptance/README.md) before running them.

## Branch and Pull Request Conventions

- Branch off `main` using a short, descriptive name (for example `fix/...`, `feat/...`, or `docs/...`).
- Keep pull requests small and scoped to one concern. Do not bundle unrelated refactors or formatting churn.
- Write clear commit messages describing **what** changed and **why**.
- In the PR description, state what you changed, any trust-boundary or behavior impact, and the exact commands you ran to verify it.
- Do not force-push shared history on `main`.
- **No DCO or CLA is required** — you do not need `Signed-off-by` trailers.

## Secrets and Data Safety

- **Never commit secrets or `.env` files.** No API keys, bearer tokens, private keys, database passwords, or session cookies in code, docs, workflows, or test fixtures.
- **No raw user data in fixtures or durable state.** Do not commit raw prompts, chat transcripts, command stdout/stderr captures, or private repository files. Use minimal synthetic fixtures.
- Always run `npm run security:audit` and `git diff --check` before committing.

## License

Nous is licensed under the **GNU Affero General Public License v3.0 only (`AGPL-3.0-only`)**. See [`LICENSE`](LICENSE) and [`NOTICE`](NOTICE).

Copyright (C) 2026 Ikhwan Aditya Putra (`ikhwan-Ap`).

By submitting a pull request, you agree that your contributions are licensed under `AGPL-3.0-only`.
