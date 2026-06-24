# Hermes Security, Backup & Deployment Hardening Plan

Status: LOCAL HARDENING IMPLEMENTED — production/server/off-machine phases remain PM-gated
Owner: opencode agent
Date: 2026-06-08
Scope: Harden Hermes secrets posture, backup/DR coverage, deployment tooling, and monitoring/audit trail based on findings from AUDIT_HERMES_2026-06-08_21-11.

## Source Reference

- `docs/audits/AUDIT_HERMES_2026-06-08_21-11.md`
- `RISK_REGISTER.md` — active risks R-010, R-011, R-013, R-014
- `FINAL_DECISIONS.md` — DEC-003 (high-risk action wajib approval), DEC-004 (development-mode terkontrol)
- `AGENTS.md` — action_gate, posture_footer, autonomousExecution=false

---

## Objective

Close the gaps surfaced by the audit:
1. Secrets are partially hardcoded in `config.yaml` and stored as plaintext.
2. Backup coverage is local-only; PostgreSQL, off-machine, and session checkpoints are absent.
3. There is no deployment skill or CI/CD pipeline for production rollout.
4. Strict-mode toggles (`tirith_fail_open`, `checkpoints.enabled`, `pre_update_backup`) are still in permissive defaults.
5. Monitoring and audit-trail automation are not consolidated.

---

## Scope

### In Scope
- Secrets management hardening (move API keys out of `config.yaml`, enforce file permissions, document rotation cadence).
- Hermes runtime backup mechanisms (pre-update backup, checkpoints, quick snapshots, PostgreSQL dump).
- Off-machine / external backup strategy (at minimum a documented procedure; optionally automated sync).
- Deployment skill creation (`devops/deploy-hermes` or `devops/hermes-ci-cd`) with Dockerfile, reverse proxy (Caddy/Nginx) + SSL, and server provisioning checklist.
- Strict-mode configuration changes (`tirith_fail_open`, `checkpoints.enabled`, `updates.pre_update_backup`, `security.allow_lazy_installs`).
- Monitoring & audit automation (health-check alerts, log rotation, audit-trail ledger).

### Out of Scope
- Enabling Phase 4 runtime (still NOT_ENABLED, blocked by policy).
- Enabling autonomous execution (P-003 BLOCKED).
- Production stock cutover (P-009 BLOCKED).
- Changing RBAC / tenant / payment code (escalated to PM per DEC-003).
- Rewriting any existing governance or RAG logic.

---

## Work Items (Phased)

### Phase 1 — Secrets & Authentication (Week 1)

| # | Work | Risk | Detail |
|---|---|---|---|
| 1.1 | Remove `api_key` from `config.yaml` | CRITICAL | `config.yaml:5` has `sk-d855…` hardcoded. Move to `.env` only; `config.yaml` should reference `$OPENAI_API_KEY` or be blank. |
| 1.2 | Git-ignore `.env` and `.env.*` | HIGH | Ensure `.env` is listed in `.gitignore` so tokens are never committed. Add `.env.example` with placeholder values only. |
| 1.3 | File permission enforcement | HIGH | Add a startup check (or PowerShell/Bash script) that verifies `.env` is `chmod 600` / Windows ACL `DENY Everyone READ` except owner. |
| 1.4 | Token rotation policy | MEDIUM | Document 90-day rotation cadence in `docs/governance/SECRET_ROTATION_POLICY.md`. |

### Phase 2 — Backup & Disaster Recovery (Week 1–2)

| # | Work | Risk | Detail |
|---|---|---|---|
| 2.1 | Enable `updates.pre_update_backup` | MEDIUM | Set `updates.pre_update_backup: true` in `config.yaml`. This is the safety net before any Hermes runtime update. |
| 2.2 | Enable session checkpoints | MEDIUM | Set `checkpoints.enabled: true` with `max_snapshots: 20`, `retention_days: 7`, `auto_prune: true`. |
| 2.3 | PostgreSQL daily dump | HIGH | Create `scripts/db-backup.ps1` (or `.sh`) that runs `pg_dump` of `hermes_dev` into `backups/postgresql/` with 7-day rotation. |
| 2.4 | Off-machine backup procedure | MEDIUM | Document (or automate) copying `hermes-backup-*.zip` and `backups/postgresql/` to external storage (NAS, S3-compatible bucket, or encrypted cloud drive). |
| 2.5 | Restore drill | MEDIUM | Document restore steps in `docs/guides/BACKUP_RESTORE_DRILL.md` and schedule a dry-run every 30 days. |

### Phase 3 — Strict Mode & Runtime Hardening (Week 2)

| # | Work | Risk | Detail |
|---|---|---|---|
| 3.1 | `tirith_fail_open: false` | MEDIUM | Change from `true` to `false`. If tirith is unavailable or times out, commands are **blocked** rather than allowed. |
| 3.2 | `security.allow_lazy_installs: false` | MEDIUM | Disable runtime `pip install`. Optional deps must be pre-installed or explicitly enabled by PM. |
| 3.3 | Terminal backend review | MEDIUM | Current `backend: local` has no sandbox. Document that production gateway **must** use `docker`, `modal`, or `daytona`. Keep `local` for dev only. |
| 3.4 | Cloudflare tunnel security review | MEDIUM | Document tunnel scope, access controls, and rotation of Cloudflare credentials in `docs/governance/CLOUDFLARE_TUNNEL_POLICY.md`. |

### Phase 4 — Deployment Skills & CI/CD (Week 2–3)

| # | Work | Risk | Detail |
|---|---|---|---|
| 4.1 | Deploy skill (`devops/deploy-hermes`) | HIGH | Create a Hermes skill with `SKILL.md` covering: Docker image build, `docker-compose.yml`, reverse proxy (Caddy/Nginx) with Let’s Encrypt, firewall/UFW, and `.env` injection. |
| 4.2 | CI/CD pipeline skill (`devops/hermes-ci-cd`) | MEDIUM | GitHub Actions / GitLab CI template: `npm run typecheck` → `npm test` → `npm run build` → `docker build` → `docker push` → `ssh deploy`. |
| 4.3 | Dockerfile for Hermes v2 server | MEDIUM | Multi-stage build: `node:20-alpine` → install deps → `tsconfig.json` → compile → run `hermes-v2-server.ts` on port 8731. |
| 4.4 | Reverse proxy + SSL | MEDIUM | Caddyfile or Nginx config with automatic HTTPS, rate limiting, and `HERMES_V2_ALLOWED_ORIGIN` enforcement. |
| 4.5 | Server provisioning checklist | LOW | `docs/guides/SERVER_PROVISIONING_CHECKLIST.md` — OS hardening, firewall, fail2ban, logrotate, unattended-upgrades. |

### Phase 5 — Monitoring & Audit Automation (Week 3)

| # | Work | Risk | Detail |
|---|---|---|---|
| 5.1 | Health-check alerts | LOW | Extend existing `/api/health` with disk-space, DB-connection, and memory checks. Alert via Telegram or webhook on failure. |
| 5.2 | Log rotation | LOW | Ensure `~/.hermes/logs/` uses `logging.max_size_mb: 5` + `backup_count: 3`. Add cron/systemd for PostgreSQL log rotation. |
| 5.3 | Audit trail ledger | MEDIUM | Consolidate dangerous-command approvals, policy evaluations, and MCP tool calls into a single append-only JSONL file (`audit/ledger.jsonl`). |
| 5.4 | Security audit script | LOW | `npm run security:audit` — scans for: secrets in code, advisory matches (`hermes doctor`), `.env` permissions, and tirith availability. |

---

## Required Approval

- **Phase 1 & 2** — PM review of `.env` migration and backup strategy (no code execution, mostly config/script changes).
- **Phase 3** — PM approval for `tirith_fail_open: false` and `allow_lazy_installs: false` (affects runtime behavior).
- **Phase 4** — PM approval for any deployment to a live server; Docker image build and CI/CD can be drafted without deploy.
- **Phase 5** — PM approval for health-check alert channel (Telegram/webhook) and audit automation.

All high-risk actions (production deploy, RBAC change, secrets rotation, schema change) remain BLOCKED and must escalate to PM per DEC-003.

---

## Verification Checklist

- [x] No `sk-` tokens remain in `config.yaml` after Phase 1 (`api_key` now references `${HERMES_9ROUTER_LOCAL_KEY}`; backup: `%LOCALAPPDATA%/hermes/config.yaml.pre-hardening-20260608.bak`).
- [x] `.env` is in `.gitignore` and `npm run security:audit` exits 0 with high=0.
- [x] `updates.pre_update_backup: true` and `checkpoints.enabled: true` in `config.yaml`.
- [x] `pg_dump` script exists (`scripts/db-backup.ps1`); local execution still requires DB credentials.
- [x] Off-machine backup procedure documented (`scripts/off-machine-backup.ps1`, `BACKUP_RESTORE_DRILL.md`); external target remains PM-REM-HERMES-SERVER-004.
- [x] `tirith_fail_open: false` and `allow_lazy_installs: false` in `config.yaml`.
- [x] Deploy skill `SKILL.md` exists under `skills/devops/deploy-hermes/` (plus `skills/devops/hermes-ci-cd/`).
- [ ] Dockerfile builds successfully (`docker build -t hermes:v2 .`). Dockerfile exists; build not run locally in this pass.
- [x] `npm run security:audit` exits 0 with high=0; one low backup reminder remains until `npm run db:backup` runs.
- [x] `audit/ledger.jsonl` exists and is seeded; `npm run logs:rotate` records new events.
- [x] `npm run security:permissions` returns ok for `.env` and `%LOCALAPPDATA%/hermes/config.yaml`.
- [x] Terminal backend review documented (`docs/governance/TERMINAL_BACKEND_REVIEW.md`).
- [x] Log rotation policy documented (`docs/governance/LOG_ROTATION_POLICY.md`) and script (`scripts/rotate-logs.ps1`) wired via `npm run logs:rotate`.

---

## Rollback Plan

- **Config changes** (`config.yaml`, `.env`): Keep a pre-change quick snapshot (`hermes backup`) before every phase. Restore via `hermes import` if anything breaks.
- **Tirith strict mode**: If `tirith_fail_open: false` blocks legitimate commands due to tirith outage, flip back to `true` temporarily and investigate.
- **Lazy installs**: If `allow_lazy_installs: false` breaks a feature, install the missing dep manually and re-enable only for that specific backend.
- **Deployment**: Docker image tags use `hermes:v2-<date>` so previous image can be restarted instantly. Reverse proxy config is versioned in Git.

---

## Files To Be Created / Modified

### Created
```
docs/plans/HERMES_SECURITY_BACKUP_DEPLOY_HARDENING_PLAN.md          (this file)
docs/governance/SECRET_ROTATION_POLICY.md                          (Phase 1.4)
docs/guides/BACKUP_RESTORE_DRILL.md                                 (Phase 2.5)
docs/governance/CLOUDFLARE_TUNNEL_POLICY.md                        (Phase 3.4)
docs/guides/SERVER_PROVISIONING_CHECKLIST.md                       (Phase 4.5)
scripts/db-backup.ps1                                              (Phase 2.3)
skills/devops/deploy-hermes/SKILL.md                                (Phase 4.1)
skills/devops/hermes-ci-cd/SKILL.md                                 (Phase 4.2)
Dockerfile                                                         (Phase 4.3)
Caddyfile / nginx.conf                                             (Phase 4.4)
scripts/security-audit.ts                                          (Phase 5.4)
```

### Modified
```
config.yaml                                                        (Phase 1.1, 2.1, 2.2, 3.1, 3.2, 3.3)
.env / .env.example                                                (Phase 1.1, 1.2)
.gitignore                                                         (Phase 1.2)
```

---

## Posture

- HERMES_AUTONOMOUS_ENABLED is false. No autonomous execution.
- PM (the user) is the final decision gate.
- This plan is READ-ONLY until PM approves individual phases.
- `action_gate(action)` will be called before any file creation or config change.

```
subjectProject: hermes
knowledgeSource: AUDIT_HERMES_2026-06-08_21-11 + RISK_REGISTER.md + FINAL_DECISIONS.md
evidenceRequirement: needs_evidence
confidence: high
LLM role: planner
```
