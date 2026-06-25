# Git and Secrets

Protect credentials and git history.

## Secrets

- Do not edit `.env`, `.env.local`, `.env.production`, or any environment file with real credentials.
- Do not edit provider API keys, auth tokens, SSH keys, or local machine configs.
- Do not rotate, replace, or invalidate any API key or token.
- Do not print, log, or paste real secret values in chat, code, or commit messages.
- Do not hardcode secrets in source files. Use environment variables.
- If a secret is found in a tracked file, flag it. Do not fix it silently.

## Git

- Do not rewrite git history (`rebase -i`, `force-push`, `filter-branch`) unless explicitly asked.
- Do not commit unless explicitly asked.
- Before any commit, inspect `git status`, `git diff`, and recent `git log`.
- Commit small logical batches. Do not bundle unrelated changes.
- Never include secrets, tokens, or credentials in commit messages or diffs.
- Do not run destructive git commands (`clean -fd`, `reset --hard`, `checkout -- .`) without explicit approval.
