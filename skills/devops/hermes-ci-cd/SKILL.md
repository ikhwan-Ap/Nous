# Skill: hermes-ci-cd

Status: DRAFT (PM activation required: PM-REM-HERMES-SERVER-003)
Owner: opencode
Date: 2026-06-08

## When to use

Use once PM picks a CI/CD platform (GitHub Actions, GitLab CI, or self-hosted)
and provides:

- A scoped service account with `repo:read`.
- A secret store binding for `HERMES_V2_API_TOKEN`,
  `HERMES_DATABASE_URL`, `HERMES_9ROUTER_*`, and registry credentials.
- A signed commit policy.

## Pipeline Plan

1. **Lint & Typecheck**
   - `npm ci`
   - `npm run typecheck`
2. **Test**
   - `npm test`
3. **Security Audit**
   - `npm run security:audit`
   - Fail the pipeline if any high-severity finding is reported.
4. **Build**
   - `docker build -t $REGISTRY/hermes:$TAG .`
5. **Push**
   - `docker push $REGISTRY/hermes:$TAG`
6. **Deploy (manual approval gate)**
   - Trigger the `deploy-hermes` skill with the chosen tag.
   - Manual approval is mandatory; no auto-deploy on push.

## Hard guards

- No secrets in workflow YAML; reference the platform's secret store.
- No `npm publish`; Hermes is not a public package.
- No autonomous deploy. Step 6 always requires PM approval.
- Pipeline runs on PRs but only the "Lint, Typecheck, Test, Security Audit"
  jobs; build/push/deploy are gated to `main` after PM approval.

## Status

Draft only. Pipeline is not wired. PM-REM-HERMES-SERVER-003 must be answered
before this skill produces real CI artifacts.
