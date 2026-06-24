# Skill: deploy-hermes

Status: DRAFT (PM activation required: PM-REM-HERMES-SERVER-001..006)
Owner: opencode
Date: 2026-06-08

## When to use

Use this skill once the PM opens the deployment phase and provides:

- Deployment target (host/VM/k8s) per PM-REM-HERMES-SERVER-002.
- DNS + TLS plan per PM-REM-HERMES-SERVER-006.
- Tunnel decision per PM-REM-HERMES-SERVER-001.
- CI/CD secrets policy per PM-REM-HERMES-SERVER-003.

Until those reminders are resolved, this skill must not run.

## Inputs

- Target environment file (`.env.production`) supplied by PM, never committed.
- Container registry + tag policy (`hermes:v2-YYYYMMDD-<sha>`).
- Reverse proxy choice (Caddy or Nginx).

## Outputs

- Built container image pushed to the chosen registry.
- Compose / k8s manifest applied to the target.
- `audit/ledger.jsonl` event with `eventType=deploy`,
  `severity=high`.

## Steps (Plan)

1. **Preflight**
   - `npm run typecheck`
   - `npm test`
   - `npm run security:audit`
   - Verify `git status` clean.
2. **Build**
   - `docker build -t hermes:v2-$(date +%Y%m%d)-$(git rev-parse --short HEAD) .`
   - Push to registry.
3. **Deploy**
   - SSH to target with deploy user.
   - Pull image, swap container with `docker compose up -d hermes-v2`.
   - Reload reverse proxy (`caddy reload` or `nginx -s reload`).
4. **Verify**
   - `curl -H "Authorization: Bearer $HERMES_V2_API_TOKEN" https://<host>/api/health`
     returns 200 and `autonomousExecution=false`.
   - `npm run hermes:matrix` against the deployed endpoint (read-only).
5. **Record**
   - Append deploy event to `audit/ledger.jsonl`.
   - Update `ACTIVE_STATE.md` with deploy timestamp + image tag.

## Rollback

- Tag previous image as `hermes:v2-previous`.
- On failure: `docker compose up -d hermes-v2` with previous tag, restart
  reverse proxy, append `eventType=deploy_rollback` event.

## Hard guards

- Skill is read-only until PM grants the explicit go signal.
- Skill never edits Hermes repo files; every change is an artifact in the
  target environment.
- Autonomous execution stays disabled (`HERMES_AUTONOMOUS_ENABLED=false`).

## Status

Draft only. No deploy has happened. PM must answer the six PM-REM tickets
before this skill is run.
