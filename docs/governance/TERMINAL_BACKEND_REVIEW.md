# Terminal Backend Review

Status: ACTIVE LOCAL REVIEW
Date: 2026-06-08
Owner: opencode / PM

## Current Backend

Nous `config.yaml` currently uses:

```txt
terminal.backend: local
working_dir: D:/App/laragon/www/JS-Project/hermes
```

## Risk

`local` backend has direct access to the workstation filesystem and process
space. It is acceptable for current local development because PM is operating
on the same machine and Hermes autonomous execution remains disabled.

It is not acceptable as a production remote gateway default.

## Required Production Posture

Before exposing Hermes/Nous beyond local development, choose one:

| Backend | Status | Notes |
|---|---|---|
| `docker` | recommended | filesystem/process isolation, easiest for server deploy |
| `daytona` | optional | managed dev-environment isolation |
| `modal` | optional | remote compute isolation |
| `local` | dev only | allowed only on trusted local workstation |

## Current Mitigations

- `HERMES_AUTONOMOUS_ENABLED=false`.
- `executor` remains blocked by P-003.
- `approvals.mode=manual`.
- `security.tirith_enabled=true`.
- `security.tirith_fail_open=false` after hardening.
- `security.allow_lazy_installs=false` after hardening.
- `checkpoints.enabled=true`.
- `updates.pre_update_backup=true`.

## Decision Rule

If deployment phase opens, do not reuse `terminal.backend=local` for any public
or server-exposed Nous gateway. Switch to Docker or another isolated backend
and re-run:

```txt
npm run security:audit
npm test
```

## Evidence

- Config backup: `%LOCALAPPDATA%/hermes/config.yaml.pre-hardening-20260608.bak`
- Active config: `%LOCALAPPDATA%/hermes/config.yaml`
- Hardening scripts: `scripts/enforce-file-permissions.ps1`, `scripts/rotate-logs.ps1`
