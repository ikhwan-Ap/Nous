# Git, Secrets, and Destructive Actions

Protect credentials, local config, and git history.

## Secrets

- Do not edit `.env`, `.env.local`, `.env.production`, or any env file with real credentials.
- Do not edit provider API keys, auth tokens, SSH keys, cookies, or machine-local auth config.
- Do not rotate, replace, invalidate, print, log, or paste secret values.
- Do not hardcode secrets. Use env vars or existing config patterns.
- If a secret appears in tracked files/diff, flag it. Do not silently rewrite history.

## Git

- Do not commit, stage, push, pull, merge, rebase, or tag unless explicitly asked.
- Before any commit: inspect `git status`, `git diff`, and recent `git log`.
- Stage only intended files. Never stage secrets, env files, logs, or generated artifacts.
- Do not rewrite history (`rebase -i`, `reset --hard`, `filter-branch`, force-push) unless explicitly approved.
- Do not use destructive cleanup (`git clean -fd`, `checkout -- .`, mass delete) without explicit approval.

## Destructive / High-Risk Actions

These require explicit PM approval:

- Delete files/dirs not created in the current task.
- Drop/rename DB tables or columns.
- Change tenant isolation, RBAC, stock, payment, schema, auth, CI/CD, proxy, firewall, or server config.
- Rotate credentials or invalidate tokens.
- Run migrations, cutovers, deploys, or production commands.

## Safety Posture

- Plan high-risk changes first; do not execute by implication.
- "lanjutkan" / "override" may continue analysis, not execution.
- Execution requires explicit scope, approved files, and validation command.