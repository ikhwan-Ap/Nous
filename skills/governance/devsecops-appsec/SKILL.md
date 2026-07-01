---
name: devsecops-appsec
description: Application security and DevSecOps practices — SAST/DAST, dependency scanning, secret detection, secure coding patterns, threat modeling, CI/CD pipeline hardening. Use when reviewing security posture or writing security-critical code.
applyTo:
  - hermes
  - typescript
  - javascript
  - python
  - infrastructure
risk: medium
---

# DevSecOps / Application Security

## Principles

1. **Shift left** — find vulns as early as possible (lint → SAST → DAST → prod)
2. **Defense in depth** — never rely on a single control
3. **Least privilege** — every token, user, process gets minimum needed access
4. **Fail securely** — errors must not leak internal state or bypass auth

## SAST Checklist (runtime-level)

- [ ] SQL injection: use parameterized queries ONLY (never string concat)
- [ ] Path traversal: validate `path.normalize()` starts within allowed root
- [ ] Command injection: use `execFile` not `exec`, or validate strict allowlist
- [ ] Prototype pollution: `Object.create(null)` or frozen objects for maps
- [ ] Insecure deserialization: never `JSON.parse()` untrusted without schema validation
- [ ] ReDoS: test regex against pathological inputs, use `re2` for user-supplied patterns

## Supply Chain

- [ ] Pin deps with lockfile (package-lock.json / yarn.lock / pnpm-lock.yaml)
- [ ] `npm audit` / `pnpm audit` — review findings, never ship with `critical` unfixed
- [ ] Dependabot / Renovate — enable auto-PR for patch/minor
- [ ] Review diff of dependency update PRs (typofixing attacks)

## Secret Detection

- [ ] Never commit: API keys, tokens, `.env`, credentials in test fixtures
- [ ] Use `git secrets` / `trufflehog` / `gitleaks` pre-commit
- [ ] Rotate leaked secrets immediately, revoke the key, not just delete the file
- [ ] `.gitignore` **must** include `*.key`, `*.pem`, `.env*`, `credentials*`

## CI/CD Hardening

- [ ] CI runners: ephemeral, no persistent secrets in env
- [ ] Use OIDC / workload identity federation; never store long-lived cloud keys
- [ ] Signed commits (GPG) for release tags
- [ ] `CODEOWNERS` for sensitive paths
- [ ] SBOM generation per release

## Hermes-Specific

- MCP tools accept `allowedFiles` — never expand scope without PM gate
- `action-gate.ts` CLI patterns: `Bash(rm:*:BLOCKED)`, `Bash(wget:*)` flagged
- Executor pool: `allowedFiles` enforced at file-write time
