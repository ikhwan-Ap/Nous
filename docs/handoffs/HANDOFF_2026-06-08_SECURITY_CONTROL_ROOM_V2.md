# HANDOFF — Hermes Security Hardening + Control Room v2 Local

Date: 2026-06-08
Owner: opencode
Status: LOCAL IMPLEMENTATION DONE; production/server phases deferred

## Scope Completed

Two previously untouched plans were implemented locally:

1. `docs/plans/HERMES_SECURITY_BACKUP_DEPLOY_HARDENING_PLAN.md`
2. `docs/plans/HERMES_CONTROL_ROOM_V2_SECURITY_GATED_PLAN.md`

No production deploy, no external credential setup, no SmartPOS code write, no autonomous execution.

## Security / Backup / Deploy Hardening

Implemented:

- `docs/governance/SECRET_ROTATION_POLICY.md`
- `docs/guides/BACKUP_RESTORE_DRILL.md`
- `docs/governance/CLOUDFLARE_TUNNEL_POLICY.md`
- `docs/guides/SERVER_PROVISIONING_CHECKLIST.md`
- `scripts/db-backup.ps1`
- `scripts/off-machine-backup.ps1`
- `scripts/enforce-file-permissions.ps1`
- `scripts/rotate-logs.ps1`
- `scripts/security-audit.ts`
- `architecture/scripts/hermes/security-audit.ts`
- `docs/governance/TERMINAL_BACKEND_REVIEW.md`
- `docs/governance/LOG_ROTATION_POLICY.md`
- `audit/ledger.jsonl`
- `skills/devops/deploy-hermes/SKILL.md`
- `skills/devops/hermes-ci-cd/SKILL.md`
- `Dockerfile`
- `Caddyfile`
- `package.json` scripts:
  - `security:audit`
  - `db:backup`

Nous config hardening:

- File changed: `%LOCALAPPDATA%/hermes/config.yaml`
- Backup created: `%LOCALAPPDATA%/hermes/config.yaml.pre-hardening-20260608.bak`
- `api_key: sk-...` replaced with `api_key: ${HERMES_9ROUTER_LOCAL_KEY}`
- `checkpoints.enabled: true`
- `updates.pre_update_backup: true`
- `security.tirith_fail_open: false`
- `security.allow_lazy_installs: false`

Still deferred:

- Run real PostgreSQL backup (`npm run db:backup`) until local DB credentials are confirmed.
- Off-machine backup target (PM-REM-HERMES-SERVER-004).
- Cloudflare named tunnel credentials (PM-REM-HERMES-SERVER-001).
- Server SSH/domain/TLS (PM-REM-HERMES-SERVER-002 / 006).
- CI/CD deploy secrets (PM-REM-HERMES-SERVER-003).

## Control Room v2

Implemented module:

- `architecture/scripts/hermes/lib/control-room.ts`

Implemented HTTP endpoints in `architecture/scripts/hermes/hermes-v2-server.ts`:

- `GET /api/control-room/health`
- `GET /api/projects`
- `POST /api/projects/import`
- `GET /api/sessions`
- `GET /api/metrics/tokens`
- `POST /api/audit/events`
- `GET /api/audit/events`
- `GET /api/risk/logs`

Security:

- New endpoints are bearer-token protected.
- `/api/projects` unauth smoke returns 401.
- Project import accepts metadata only; no raw markdown body.
- Session tokens are redacted unless debug is explicitly enabled.

n8n files created:

- `docs/guides/n8n/hermes-control-room-intake.json`
- `docs/guides/n8n/hermes-project-onboarding.json`
- `docs/guides/n8n/hermes-metrics-monitor.json`
- `docs/guides/n8n/hermes-risk-audit-ledger.json`
- `docs/guides/n8n/hermes-security-health-ops.json`

Launcher updated:

- `Start-n8n-Local.bat` imports starter workflow and all `docs/guides/n8n/*.json` once.

## Tests / Verification

Commands run:

```txt
npm.cmd run typecheck
npm.cmd test
npm.cmd run security:audit
npm.cmd run security:permissions
```

Results:

```txt
typecheck: clean
tests: 280/280 PASS
security:audit: high=0, medium=0, low=1
security:permissions: `.env` ok, Nous config ok
```

The remaining low finding is expected:

```txt
BACKUP_DIR_MISSING — backups/postgresql/ not created yet; run scripts/db-backup.ps1
```

Smoke test run:

```txt
GET /api/control-room/health with bearer => 200, safe=true
GET /api/projects without bearer => 401
```

## Ledgers / Docs Updated

- `ACTIVE_STATE.md`
- `TASK_LEDGER.md` (`T-094`, `T-095`)
- `docs/plans/HERMES_SECURITY_BACKUP_DEPLOY_HARDENING_PLAN.md`
- `docs/plans/HERMES_CONTROL_ROOM_V2_SECURITY_GATED_PLAN.md`
- `.env.example`

## Recommended Next Steps

1. PM confirms local DB credential availability.
2. Run:
   ```txt
   npm run db:backup
   npm run security:audit
   ```
3. Start Hermes + n8n:
   ```txt
   Start-Hermes-Neus.bat
   Start-n8n-Local.bat
   ```
4. In n8n, manually smoke workflows:
   - PASS
   - DISCUSS
   - PM_REVIEW
   - BLOCKED
5. Keep production deploy/server/tunnel/off-machine backup deferred until PM opens the relevant reminder IDs.

## Hard Guards Still True

```txt
HERMES_AUTONOMOUS_ENABLED=false
executor BLOCKED by P-003
No SmartPOS source write path
No production deploy
No off-machine backup credential configured
PM remains final decision gate
```
