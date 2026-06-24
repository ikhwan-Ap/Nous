# Cloudflare Tunnel Policy

Status: DRAFT (PM-REM-HERMES-SERVER-001 still open).
Owner: opencode / PM
Date: 2026-06-08

## Purpose

Define how Cloudflare Tunnel is used to expose Hermes v2 to remote n8n or
Open WebUI clients without opening inbound ports.

## Allowed Use

- Quick tunnel for local demos:
  `cloudflared tunnel --url http://localhost:8731`. URL changes on every
  restart; never advertised to production users.
- Named tunnel for stable URL: requires PM approval and a Cloudflare account.

## Credential Storage

- `cert.pem` and tunnel credential JSON live under
  `%USERPROFILE%\.cloudflared\` on the operator workstation.
- They are NEVER copied into the Hermes repo.
- Repo commits never include `cloudflared` config files; `.gitignore` already
  excludes `cloudflared.err` and `cloudflared.out`.

## Access Controls

- Cloudflare Access policies (when available) require a verified email or a
  service token. Document the policy alongside the tunnel name.
- Service tokens used by automation rotate every 90 days
  (see `SECRET_ROTATION_POLICY.md`).

## Tunnel Scope

The tunnel exposes ONLY:

- `GET /api/health`
- `GET /api/control-room/health`
- `GET /api/projects`
- `GET /api/sessions`
- `GET /api/metrics/tokens`
- `POST /api/projects/import`
- `POST /api/audit/events`
- `GET /api/audit/events`
- `POST /api/compose`
- `POST /api/reconcile`
- `POST /v1/chat/completions`

The Hermes v2 server enforces bearer-token authentication on each of those
paths. Cloudflare Access is an additional, optional layer.

## Forbidden

- Exposing the dashboard SPA (`/dashboard`) without basic auth.
- Exposing any unauthenticated endpoint to the tunnel.
- Reusing the same tunnel for n8n editor (port 5678) and Hermes v2 (port 8731).
  Each service must have its own tunnel name.
- Sharing tunnel credentials across operators.

## Rotation & Revocation

- On operator change, revoke old tunnel credentials immediately:
  `cloudflared tunnel delete <NAME>`.
- Recreate with a fresh credential JSON; update Cloudflare Access policy
  email allow-list at the same time.
- Log the rotation in `audit/ledger.jsonl`.

## Verification

- `cloudflared tunnel info <NAME>` returns active connectors.
- `curl -H "Authorization: Bearer $HERMES_V2_API_TOKEN" https://<URL>/api/health`
  returns 200 with `autonomousExecution: false`.
- `curl https://<URL>/api/health` without bearer returns 401.

## Open Items

- PM picks named tunnel vs. quick tunnel (PM-REM-HERMES-SERVER-001).
- PM provides the Cloudflare Access policy details before public exposure.
