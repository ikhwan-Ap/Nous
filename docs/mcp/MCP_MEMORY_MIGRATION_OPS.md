# Ops: Apply memory hybrid migration

**File:** `architecture/db/migrations/2026-08-06_memory_hybrid.sql`  
**Creates:** `memory_records`, `memory_outbox` (+ indexes)  
**Required for:** live `memory_*` tools (Phase 4). Without it, tools soft-fail / error on missing relation.

## There is no auto-migrate runner for this file

Hermes applies architecture SQL migrations **manually** via `psql` (same pattern as prior `architecture/db/migrations/2026-06-*` files).  
`npm run hermes:v2:sql` is **single-statement** and read-only by default — **not** suitable for applying this multi-statement migration file.

## Apply (recommended)

### PowerShell (this workspace)

```powershell
# Requires HERMES_DATABASE_URL in env (or .env loaded into the shell)
# Example URL shape only — use your real credentials:
# $env:HERMES_DATABASE_URL = "postgresql://USER:PASSWORD@localhost:5432/hermes_dev"

psql $env:HERMES_DATABASE_URL -v ON_ERROR_STOP=1 -f architecture/db/migrations/2026-08-06_memory_hybrid.sql
```

### bash / Git Bash

```bash
psql "$HERMES_DATABASE_URL" -v ON_ERROR_STOP=1 -f architecture/db/migrations/2026-08-06_memory_hybrid.sql
```

### Laragon tip

If `psql` is not on PATH, use the full path under Laragon’s PostgreSQL `bin`, or open Laragon → PostgreSQL → Terminal, `cd` to the hermes repo root, then run the same `-f` command.

## Verify

```powershell
psql $env:HERMES_DATABASE_URL -c "\dt memory_*"
psql $env:HERMES_DATABASE_URL -c "SELECT kind, COUNT(*) FROM memory_records GROUP BY kind;"
```

Or read-only via Node CLI:

```powershell
npm run hermes:v2:sql -- "SELECT tablename FROM pg_tables WHERE tablename LIKE 'memory_%'"
```

## Safety

- Idempotent: uses `CREATE TABLE IF NOT EXISTS` / `CREATE INDEX IF NOT EXISTS`.
- Postgres only — no SQLite.
- Do **not** treat successful migrate as PRODUCTION_READY=YES; that still needs PM gate sign-off.
- Forget path remains gated by `HERMES_MEMORY_FORGET_ENABLED` (default off) after tables exist.
