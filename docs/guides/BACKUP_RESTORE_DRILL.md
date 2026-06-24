# Backup & Restore Drill

Status: ACTIVE (local). Off-machine procedure pending PM-REM-HERMES-SERVER-004.
Owner: opencode / PM
Date: 2026-06-08

## Targets

| Target | Tool | Destination | Frequency |
|---|---|---|---|
| `hermes_dev` PostgreSQL | `scripts/db-backup.ps1` | `backups/postgresql/` | daily (manual now, scheduler later) |
| Hermes runtime config | `scripts/db-backup.ps1` quick snapshot | `backups/config/` | before every Phase change |
| Audit ledger | `audit/ledger.jsonl` rotation | `backups/audit/` | weekly |
| n8n workflows | export via `n8n export:workflow` | `backups/n8n/` | weekly |

## Daily Backup (Local)

```powershell
$env:HERMES_DATABASE_URL = "postgresql://USER:PASSWORD@localhost:5432/hermes_dev"
pwsh -File scripts/db-backup.ps1
```

The script:

1. Reads `HERMES_DATABASE_URL` (or `-DatabaseUrl` parameter).
2. Calls `pg_dump` into `backups/postgresql/hermes_dev-YYYYMMDD-HHMMSS.sql.gz`.
3. Verifies the dump is non-empty.
4. Prunes dumps older than 7 days.
5. Appends an event to `audit/ledger.jsonl` with severity `low`.

## Off-Machine Copy (Deferred)

Until PM picks a target:

1. Copy the latest `backups/` folder to an external drive or NAS manually.
2. Note the action in `audit/ledger.jsonl` with `eventType=backup_offsite_manual`.

When PM activates PM-REM-HERMES-SERVER-004, this section is replaced with the
chosen sync command (rclone / aws s3 sync / NAS mount).

## Restore Drill (Every 30 Days)

1. Spin up a scratch database `hermes_drill` locally.
2. Restore the latest dump:
   ```powershell
   $env:PGPASSWORD = "..."
   gunzip -c backups/postgresql/hermes_dev-LATEST.sql.gz | psql -U USER -d hermes_drill
   ```
3. Run `npm run phase2:db:validate` against `hermes_drill` (override
   `HERMES_DATABASE_URL` for the run).
4. Confirm row counts match the production database within tolerance.
5. Drop `hermes_drill`.
6. Record the drill in `audit/ledger.jsonl`
   (`eventType=backup_restore_drill`, `severity=medium`).

## Failure Handling

- If a daily backup fails, the security audit reports it on the next run and
  Hermes Control Room workflow `Hermes Security / Backup / Health Ops` raises
  an alert.
- Two consecutive failures escalate to PM via `PM_DECISION_QUEUE.md`.

## Posture

- All restore drills run on scratch databases; no production write occurs.
- `HERMES_AUTONOMOUS_ENABLED=false` remains in force; the script reads
  credentials, runs `pg_dump`, never modifies the source database.
