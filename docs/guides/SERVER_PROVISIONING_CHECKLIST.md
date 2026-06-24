# Server Provisioning Checklist

Status: PLAN. Server target undefined (PM-REM-HERMES-SERVER-002).
Owner: opencode / PM
Date: 2026-06-08

This checklist runs once the PM provides a deployment target. Until then
Hermes runs on the local workstation only.

## OS Hardening

- [ ] Linux: Ubuntu 22.04 LTS or Debian 12, fully patched (`apt update && apt upgrade`).
- [ ] Disable root SSH login (`PermitRootLogin no`).
- [ ] Force key-based SSH (`PasswordAuthentication no`).
- [ ] Configure UFW: allow 22, 443, deny everything else.
- [ ] Install `fail2ban` with default jail.
- [ ] Enable `unattended-upgrades` for security patches.
- [ ] Configure `logrotate` for `/var/log` (default + Hermes logs).
- [ ] Set timezone, NTP sync.
- [ ] Create non-root `hermes` user with sudo (NOPASSWD for service restart only).

## Runtime

- [ ] Install Node.js 20 LTS via `nvm` or distro repo.
- [ ] Install PostgreSQL 16; create `hermes_prod` database.
- [ ] Install Docker (for n8n) and Docker Compose plugin.
- [ ] Install `cloudflared` for tunnel.
- [ ] Pull Hermes repo via deploy key (read-only).
- [ ] Copy `.env` from secret store; never commit.
- [ ] Run `npm ci --omit=dev` then `npm run typecheck`.

## Reverse Proxy

- [ ] Caddy or Nginx with automatic HTTPS (Let's Encrypt or Cloudflare origin cert).
- [ ] Enforce `Strict-Transport-Security`, `X-Content-Type-Options`,
      `Referrer-Policy: no-referrer` headers.
- [ ] Rate limit `/v1/chat/completions` and `/api/compose` per IP.
- [ ] Forward only the protected endpoints documented in
      `docs/governance/CLOUDFLARE_TUNNEL_POLICY.md`.

## Backup

- [ ] `scripts/db-backup.ps1` (or `db-backup.sh` once written) runs daily via
      `cron` or `systemd timer`.
- [ ] Off-machine destination configured (PM-REM-HERMES-SERVER-004).
- [ ] Restore drill scheduled monthly (see `BACKUP_RESTORE_DRILL.md`).

## Monitoring

- [ ] `Hermes Security / Backup / Health Ops` n8n workflow active.
- [ ] `audit/ledger.jsonl` rotated weekly; oldest archives moved off-machine.
- [ ] Disk-space alert at 80%, 90% via the same workflow.
- [ ] PM alert channel chosen (Telegram / webhook) and tested.

## Posture

- [ ] `HERMES_AUTONOMOUS_ENABLED=false` confirmed via `/api/health`.
- [ ] `HERMES_RUNTIME_ENABLED=false` until PM activates Phase 4.
- [ ] No SmartPOS write path enabled.
- [ ] Backup, restore drill, and security audit verified before public traffic.

## Sign-off

PM signs this checklist before the first production deploy. Until that
happens the deploy skill (`skills/devops/deploy-hermes/SKILL.md`) stays in
draft and is not executed.
