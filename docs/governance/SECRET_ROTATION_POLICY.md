# Secret Rotation Policy

Status: ACTIVE
Owner: Hermes governance / PM
Date: 2026-06-08

## Scope

Applies to every secret used by Hermes services that runs locally or in
production: Telegram bot tokens, Hermes v2 API tokens, 9router keys, database
credentials, Cloudflare tunnel credentials, n8n credentials, and any
provider/auxiliary `api_key` configured in Nous `config.yaml`.

## Storage Rules

1. Secrets live only in `.env`, `.env.local`, OS-level secret stores, or n8n
   credentials. They never live in tracked files.
2. `.env` and `.env.*` are git-ignored, except `.env.example`.
3. `.env.example` carries placeholders only.
4. n8n workflow JSON files reference `$env.<NAME>` instead of literal tokens.
5. Nous `config.yaml` references `${ENV_VAR}` patterns; literal `sk-...`
   strings are forbidden once Phase 1 is executed.

## Rotation Cadence

| Secret | Cadence | Trigger | Owner |
|---|---|---|---|
| `HERMES_V2_API_TOKEN` | 90 days | suspected exposure, agent rotation, deploy phase | PM |
| `HERMES_9ROUTER_LOCAL_KEY` | 90 days | dashboard rotation, vendor advisory | PM |
| `HERMES_9ROUTER_CLOUD_KEY` | 90 days | dashboard rotation, vendor advisory | PM |
| `TELEGRAM_BOT_TOKEN` | 180 days | exposure, bot transfer | PM |
| `HERMES_DATABASE_URL` (password) | 180 days | personnel change, leak | PM |
| Cloudflare tunnel credentials | 180 days | leak, account change, tunnel recreation | PM |
| n8n basic auth / DB | 180 days | personnel change | PM |
| Nous `openai-api.api_key` | 90 days | dashboard rotation | PM |

## Rotation Procedure

1. Generate new value with the documented method (PowerShell command in
   `.env.example`, vendor dashboard, or `openssl rand -hex 32`).
2. Update `.env`, restart services that read it (Hermes v2, n8n, Nous gateway).
3. Update n8n credentials with the new value.
4. Run `npm run security:audit` to verify nothing leaked into tracked files.
5. Run smoke checks:
   - `GET /api/health` returns 200.
   - `GET /api/control-room/health` returns `safe=true`.
   - n8n Control Room workflow PASS branch returns an answer.
6. Record rotation in `audit/ledger.jsonl` with `eventType=secret_rotation`.

## Exposure Response

1. Treat the secret as compromised.
2. Rotate immediately, regardless of cadence.
3. Revoke the old value in the issuing system.
4. Audit recent calls (`audit/ledger.jsonl`, `llm_metrics`) for misuse.
5. Notify PM with timeline, scope, and remediation status.

## File Permission Posture

- Windows: `.env` and `config.yaml` should grant read/write only to the owner.
  Use `scripts/security-audit.ps1 -Fix` (planned) or run:
  `icacls .env /inheritance:r /grant:r "$env:USERNAME:(R,W)"`.
- POSIX: `chmod 600 .env`.

## Verification

- `npm run security:audit` flags hardcoded secrets, weak permissions, and
  missing `.env` entries before commit.
- CI must run the security audit on every push once CI is opened.
