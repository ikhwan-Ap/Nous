# Acceptance harness — isolated local PostgreSQL

Nous lifecycle integration tests run only against a disposable local PostgreSQL cluster on `127.0.0.1:55433`. The developer database on the default port is never used, and the harness never reads `.env`.

## Target

| Property | Value |
| --- | --- |
| Host | `127.0.0.1` only |
| Port | `55433` |
| Database/user | `nous_acceptance` |
| Data directory | OS temp `nous-acceptance-pg`, or explicit disposable `NOUS_PG_DATA_DIR` (this workstation uses `D:/App/laragon/data/nous-acceptance-pg`) |
| Auth | trust, acceptable only for this local disposable cluster |

The cluster binds `127.0.0.1`. `localhost` and `::1` are rejected: on the reference Windows host `localhost` resolves to `::1` first, and nothing is listening there. Set `NOUS_PG_BIN` only when binaries are not in a built-in location or when selecting a specific installation.

## macOS / Homebrew setup

Install PostgreSQL with its normal Homebrew resource setup:

```bash
brew install postgresql@18
```

Then follow **Run** below; no Homebrew service needs to be started. The harness owns its temporary cluster on port `55433`, separate from any default cluster initialized by Homebrew. Do not skip Homebrew's post-install resource setup: PostgreSQL needs its versioned shared-data and library links even for a disposable cluster.

On macOS, binary discovery checks `/opt/homebrew/opt/postgresql@{18,17,16}/bin` (Apple Silicon), then `/usr/local/opt/postgresql@{18,17,16}/bin` (Intel), in that order. The existing `/usr/local/bin` fallback is retained, as are the Windows PostgreSQL 18–16 and Linux `/usr/lib/postgresql/16/bin` locations. Discovery requires executable `initdb`, `pg_ctl`, `createdb`, and `postgres` files in one directory; incomplete installations are skipped.

For a custom prefix or to pin a version, set an explicit directory for the entire start/test/stop session:

```bash
export NOUS_PG_BIN="$(brew --prefix postgresql@17)/bin"
```

A non-empty `NOUS_PG_BIN` takes precedence. If it is invalid or incomplete, the harness reports an error instead of silently selecting a different installation. Keep the same installation selected until the disposable cluster is stopped; do not upgrade PostgreSQL during an acceptance run.

## Run

### Local setup diagnostics

After `npm ci` in the primary checkout, run `npm run doctor`, or
`npm run --silent doctor -- --json` for JSON output. `--help` lists the supported
options. Exit codes: `0` means no required check failed (warnings can remain),
`1` means a required check failed, and `2` means invalid arguments.

Required checks cover Node compatibility with the release baseline (`engines.node` / `.nvmrc`), resolution of `tsx`, `pg`,
and `vite`, the same PostgreSQL executable discovery used by `local-pg.ts`, and
the isolation guard when `NOUS_ACCEPTANCE_DATABASE_URL` is explicitly supplied.
An unset acceptance URL and an unavailable Claude CLI are warnings. Full
orientation acceptance requires a working, authenticated Claude CLI; the doctor
only probes its version, using a native executable on Windows.

The doctor checks optional `.env` presence without reading its contents. It
does not print environment values or subprocess output. The bounded TCP probe
only checks `127.0.0.1:55433`; a reachable port does not prove PostgreSQL identity
or readiness, and an unreachable port is normal before starting the cluster.
Binary discovery does not prove that `initdb` resources are installed correctly.
No services are started, files changed, or SQL sent. Acceptance remains a
separate command below.

### Execute acceptance

```bash
npx tsx scripts/acceptance/local-pg.ts start

NOUS_ACCEPTANCE_DATABASE_URL=postgresql://nous_acceptance:nous_acceptance_password@127.0.0.1:55433/nous_acceptance \
  npx tsx scripts/acceptance/run-acceptance.ts

npx tsx scripts/acceptance/local-pg.ts stop
```

`stop` removes the complete throwaway data directory. `run-acceptance.ts` never starts or stops the cluster: it owns the run lock only. Cluster lifecycle stays with `local-pg.ts`.

Optional:

```bash
npx tsx scripts/acceptance/local-pg.ts status
npx tsx scripts/acceptance/run-acceptance.ts --print-suite-plan
```

A `--suites` subset must name only built-in suites and include at least one PostgreSQL suite. The plan is two classes:

| Class | What it proves | Count |
| --- | --- | --- |
| PostgreSQL | live connection to `127.0.0.1:55433/nous_acceptance` | 31 |
| logic | fake client / mock pool, no database | 9 |

`--print-suite-plan` lists both. PostgreSQL counts never include logic suites. An all-skipped PostgreSQL file (`node --test` exit 0) is not evidence: the run fails with `postgres_suites_skipped_not_evidence`. Logic-only `--suites` is refused with `postgres_suites_required`.

Ordinary `npm test` still runs the same files without PostgreSQL; the 31 live suites skip when `NOUS_ACCEPTANCE_DATABASE_URL` is unset.

The orientation suite additionally requires the Claude Code CLI on `PATH`. It runs a real `claude` process configured through a throwaway `--settings` file written outside the repository, so Claude Code itself builds the SessionStart stdin envelope, spawns the hook CLI, and injects `additionalContext`. Repository `.claude/settings.json` is never written or activated. If the CLI is absent the suite fails with `claude_cli_absent` rather than silently degrading to an in-process call.

## Fail-closed invariants

1. `NOUS_ACCEPTANCE_DATABASE_URL` is explicit and must resolve to `127.0.0.1` port `55433`, database `nous_acceptance`.
2. A URL matching `NOUS_DATABASE_URL` or `NOUS_WORKER_DATABASE_URL` is rejected before connecting, even with different credentials.
3. The runner never loads dotenv and blanks developer/worker URLs in child test processes.
4. `architecture/db/schema.sql`, the code-owned event schema, and every migration are applied over a live isolated connection. File existence alone is not proof.
5. After migrations, a small applied-schema manifest is verified by `to_regclass` / `information_schema` readback (lifecycle authority tables plus columns added by conditional `IF NOT EXISTS` ALTERs that are not already present from bootstrap). A silent no-op is a failed run.
6. Same-day migration dependencies use the tested explicit ordering in `run-acceptance.ts`. An unconvergeable cycle fails with `migration_order_cycle`.
7. Output is one bounded JSON result with distinct `provenance.postgres` and `provenance.logic` counts. Exit `0` requires migrations, schema readback, every selected suite, at least one executed PostgreSQL suite, and no all-skipped PostgreSQL suite.
8. One harness run at a time (`wx` lock in OS temp). SIGINT/SIGTERM and run completion release that lock and disarm the listeners. The runner never stops the cluster; always run `local-pg.ts stop` after acceptance, including failed runs.

## UJI EKO-1 corpus baseline (run last)

UJI EKO-1 is deliberately a separate, explicitly last acceptance command because it scans a project corpus rather than acting as an ordinary integration suite:

```bash
NOUS_ROOT="$PWD" NOUS_PROJECT_SLUG=<registered-project-slug> \
  NOUS_ACCEPTANCE_DATABASE_URL=postgresql://nous_acceptance:nous_acceptance_password@127.0.0.1:55433/nous_acceptance \
  npm run acceptance:uji-eko-1
```

The command inventories only `projects/<slug>/runtime/` and `projects/<slug>/nous-workspace/`, writes one bounded JSON result and one human report under ignored `runtime/evidence/uji-eko-1/`, and never stores artifact bodies. It rejects worktrees, apply kits, probes, raw runs, tool output, transcripts, prompts, stdout/stderr, binaries, SQLite, quarantine, credentials, superseded duplicates, and redaction/bounds failures. It fails closed with honest `blocked`/`non_acceptance` output until all production artifact, memory, lifecycle, retention, and resume seams are callable. Do not run it against a developer or production database; stop the disposable cluster afterward.
