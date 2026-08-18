# Acceptance harness — isolated local PostgreSQL

Nous lifecycle integration tests run only against a disposable local PostgreSQL cluster on `127.0.0.1:55433`. The developer database on the default port is never used, and the harness never reads `.env`.

## Target

| Property | Value |
| --- | --- |
| Host | loopback only |
| Port | `55433` |
| Database/user | `nous_acceptance` |
| Data directory | OS temp `nous-acceptance-pg` |
| Auth | trust, acceptable only for this local disposable cluster |

The cluster uses installed PostgreSQL binaries. Set `HERMES_PG_BIN` only when they are not in a built-in PostgreSQL 16–18 location.

## Run

```bash
npx tsx scripts/acceptance/local-pg.ts start

HERMES_ACCEPTANCE_DATABASE_URL=postgresql://nous_acceptance:nous_acceptance_password@localhost:55433/nous_acceptance \
  npx tsx scripts/acceptance/run-acceptance.ts

npx tsx scripts/acceptance/local-pg.ts stop
```

`stop` removes the complete throwaway data directory.

Optional:

```bash
npx tsx scripts/acceptance/local-pg.ts status
npx tsx scripts/acceptance/run-acceptance.ts --print-suite-plan
```

A `--suites` subset must name only built-in integration suites.

## Fail-closed invariants

1. `HERMES_ACCEPTANCE_DATABASE_URL` is explicit and must resolve to loopback port `55433`, database `nous_acceptance`.
2. A URL matching `HERMES_DATABASE_URL` or `HERMES_WORKER_DATABASE_URL` is rejected before connecting, even with different credentials.
3. The runner never loads dotenv and blanks developer/worker URLs in child test processes.
4. `architecture/db/schema.sql`, the code-owned event schema, and every migration are applied over a live isolated connection. File existence alone is not proof.
5. Same-day migration dependencies use the tested explicit ordering in `run-acceptance.ts`.
6. Output is one bounded JSON result; exit `0` requires every migration and selected suite to pass.
7. Always run `local-pg.ts stop` after acceptance, including failed runs.

## UJI EKO-1 corpus baseline (run last)

UJI EKO-1 is deliberately a separate, explicitly last acceptance command because it scans a project corpus rather than acting as an ordinary integration suite:

```bash
HERMES_ROOT="$PWD" HERMES_PROJECT_SLUG=hermes \
  HERMES_ACCEPTANCE_DATABASE_URL=postgresql://nous_acceptance:nous_acceptance_password@localhost:55433/nous_acceptance \
  npm run acceptance:uji-eko-1
```

The command inventories only `projects/<slug>/runtime/` and `projects/<slug>/nous-workspace/`, writes one bounded JSON result and one human report under ignored `runtime/evidence/uji-eko-1/`, and never stores artifact bodies. It rejects worktrees, apply kits, probes, raw runs, tool output, transcripts, prompts, stdout/stderr, binaries, SQLite, quarantine, credentials, superseded duplicates, and redaction/bounds failures. It fails closed with honest `blocked`/`non_acceptance` output until all production artifact, memory, lifecycle, retention, and resume seams are callable. Do not run it against a developer or production database; stop the disposable cluster afterward.