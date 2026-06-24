# HANDOFF — Hermes Audit Fixes + Session Reset

Date: 2026-06-08
Branch: `feat/hybrid-nous-bridge`
Author: opencode
Status: WORKING TREE HAS UNCOMMITTED AUDIT FIXES

## Purpose

This handoff is for the next session. The previous session completed two major tracks:

1. Hermes ⇄ Neus (Nous) + n8n Local Control Room integration — already committed and pushed.
2. Audit remediation from `docs/audits/AUDIT_HERMES_2026-06-08_21-11.md` — implemented locally and verified, but NOT committed yet.

The next session should review the local audit fixes, avoid overwriting other-agent work, then commit/push if approved.

---

## Latest committed work

Already committed and pushed:

```txt
13dd11c feat(hermes): add Neus n8n control room
```

This commit contains:

- `Start-Hermes-Neus.bat`
- `Stop-Hermes-Neus.bat`
- `Start-n8n-Local.bat`
- n8n Local Control Room workflow
- MCP `compose_context`
- docs plan + handoff for Hermes ⇄ Neus + n8n
- `compose-context.test.ts`

Remote branch updated:

```txt
origin/feat/hybrid-nous-bridge
```

---

## Current uncommitted status

At handoff time, working tree contains local changes from audit remediation plus unrelated files from other work.

Expected `git status --short` shape:

```txt
 M .env.example
 M architecture/scripts/hermes/lib/advisor-loop.ts
 M architecture/scripts/hermes/lib/context-builder.ts
 M architecture/scripts/hermes/lib/context-pack.ts
 M architecture/scripts/hermes/lib/workspace-state.ts
?? architecture/scripts/hermes/lib/__tests__/context-builder.test.ts
?? architecture/scripts/hermes/lib/__tests__/escalation-tier.test.ts
?? architecture/scripts/hermes/lib/__tests__/risk-heuristic.test.ts
?? architecture/scripts/hermes/lib/__tests__/workspace-state.test.ts
?? docs/audits/
?? docs/plans/HERMES_SECURITY_BACKUP_DEPLOY_HARDENING_PLAN.md
?? git-status.txt
```

Important ownership split:

- Audit remediation by opencode:
  - `architecture/scripts/hermes/lib/advisor-loop.ts`
  - `architecture/scripts/hermes/lib/context-builder.ts`
  - `architecture/scripts/hermes/lib/context-pack.ts`
  - `architecture/scripts/hermes/lib/workspace-state.ts`
  - `architecture/scripts/hermes/lib/__tests__/context-builder.test.ts`
  - `architecture/scripts/hermes/lib/__tests__/escalation-tier.test.ts`
  - `architecture/scripts/hermes/lib/__tests__/risk-heuristic.test.ts`
  - `architecture/scripts/hermes/lib/__tests__/workspace-state.test.ts`
  - `docs/audits/AUDIT_HERMES_2026-06-08_21-11.md`

- Do NOT assume these are opencode-owned:
  - `.env.example` currently has unrelated additions from another agent/user.
  - `docs/plans/HERMES_SECURITY_BACKUP_DEPLOY_HARDENING_PLAN.md`
  - `git-status.txt`

If committing audit remediation, do not include unrelated `.env.example`, security hardening plan, or `git-status.txt` unless PM explicitly asks.

---

## Audit document processed

File:

```txt
docs/audits/AUDIT_HERMES_2026-06-08_21-11.md
```

Audit contained 16 findings across:

- Part 1: Composer / workspace-state / risk / context builder / escalation tier
- Part 2: Hermes ⇄ Neus n8n integration plan

A resolution block was inserted near the top of the audit file:

```txt
## Resolution Update — 2026-06-08
```

It records what was fixed, accepted, or verified.

---

## Audit fixes implemented locally

### 1. SQL injection fixed

File:

```txt
architecture/scripts/hermes/lib/workspace-state.ts
```

Before audit, `getTokenBurnSummary()` interpolated `projectSlug` and `days` into SQL.

Implemented:

```ts
export function buildTokenBurnSummaryQuery(projectSlug?: string, days = 7): { text: string; values: Array<number | string> }
```

Behavior:

- `days` is clamped to `1..365` and passed as `$1`.
- `projectSlug` is passed as `$2` when provided.
- SQL text no longer contains user-provided strings.

### 2. Session token CSPRNG

File:

```txt
architecture/scripts/hermes/lib/workspace-state.ts
```

Implemented:

```ts
randomBytes(16).toString('hex')
```

`generateSessionToken()` is now exported and testable. User id segment is sanitized.

### 3. Pool cleanup

File:

```txt
architecture/scripts/hermes/lib/workspace-state.ts
```

Added:

```ts
closeWorkspaceStatePool()
```

Useful for tests/runtime cleanup.

### 4. Git operation debug logging

File:

```txt
architecture/scripts/hermes/lib/workspace-state.ts
```

`gitBranch()` and `gitTouchedFiles()` now log failures only when `HERMES_DEBUG` is set.

### 5. High-risk zones consolidated

Files:

```txt
architecture/scripts/hermes/lib/risk-heuristic.ts
architecture/scripts/hermes/lib/context-pack.ts
```

`context-pack.ts` now imports `HIGH_RISK_ZONES` from `risk-heuristic.ts` instead of duplicating the array.

### 6. Context builder fallback fixed

File:

```txt
architecture/scripts/hermes/lib/context-pack.ts
```

If `createContextSections()` throws, `ContextPack.context.trimmed` now receives deterministic fallback slice data instead of `null`.

### 7. Token estimation improved

File:

```txt
architecture/scripts/hermes/lib/context-builder.ts
```

`estimateTokens()` now considers:

- UTF-8 byte length
- word count
- punctuation density
- structural whitespace

This is still an estimate, but better than raw `text.length / 4`.

### 8. Code claim regex reduced false positives

File:

```txt
architecture/scripts/hermes/lib/advisor-loop.ts
```

Added:

```ts
makesConcreteCodeClaim(answer: string)
```

It matches concrete file paths / code identifiers more narrowly than the previous broad regex.

### 9. Dedicated tests added

New tests:

```txt
architecture/scripts/hermes/lib/__tests__/workspace-state.test.ts
architecture/scripts/hermes/lib/__tests__/risk-heuristic.test.ts
architecture/scripts/hermes/lib/__tests__/context-builder.test.ts
architecture/scripts/hermes/lib/__tests__/escalation-tier.test.ts
```

They cover:

- CSPRNG token format / uniqueness
- parameterized token-burn summary query
- pool cleanup safety
- risk heuristic matching
- context builder trimming and symbol outline
- escalation tier mapping

---

## Audit finding that was accepted, not refactored

Finding: `buildRepoMap()` uses synchronous I/O.

Decision:

- Accepted for now.
- Reason: currently used inside synchronous context-pack construction. Replacing it with async I/O would require broader async refactor of context-pack/orchestrator routes.
- Risk is bounded because map depth is limited and output is capped.

Recorded in the audit resolution block.

---

## Migration status

Audit claimed migration was missing, but current repo has it tracked:

```txt
architecture/db/migrations/2026-06-08_workspace_sessions_llm_metrics.sql
```

This file includes:

- `workspace_sessions`
- `llm_metrics`
- `project_topic_sources`
- `risk_heuristic_logs`

Migration uses `CREATE TABLE IF NOT EXISTS` / `CREATE INDEX IF NOT EXISTS`.

Rollback note recorded in audit:

- Non-destructive migration.
- Manual DROP only with PM approval.
- Code rollback is revert of the audit-fix commit once created.

---

## Verification already run

Commands run after audit fixes:

```bash
npm run typecheck
npm test
```

Results:

```txt
typecheck: clean
tests: 274/274 pass
```

Test count increased from 258 to 274 because 16 tests were added across 4 new test files.

---

## Current files to commit for audit remediation

If PM asks to commit the audit fixes, stage only:

```bash
git add -- \
  architecture/scripts/hermes/lib/advisor-loop.ts \
  architecture/scripts/hermes/lib/context-builder.ts \
  architecture/scripts/hermes/lib/context-pack.ts \
  architecture/scripts/hermes/lib/workspace-state.ts \
  architecture/scripts/hermes/lib/__tests__/context-builder.test.ts \
  architecture/scripts/hermes/lib/__tests__/escalation-tier.test.ts \
  architecture/scripts/hermes/lib/__tests__/risk-heuristic.test.ts \
  architecture/scripts/hermes/lib/__tests__/workspace-state.test.ts \
  docs/audits/AUDIT_HERMES_2026-06-08_21-11.md
```

Suggested commit message:

```txt
fix(hermes): resolve audit security findings
```

Do NOT include unless explicitly approved:

```txt
.env.example
docs/plans/HERMES_SECURITY_BACKUP_DEPLOY_HARDENING_PLAN.md
git-status.txt
```

---

## Recommended next-session checklist

1. Re-run:

```bash
npm run typecheck
npm test
```

2. Inspect diff:

```bash
git diff -- architecture/scripts/hermes/lib/workspace-state.ts
git diff -- architecture/scripts/hermes/lib/context-pack.ts
git diff -- architecture/scripts/hermes/lib/context-builder.ts
git diff -- architecture/scripts/hermes/lib/advisor-loop.ts
git diff -- docs/audits/AUDIT_HERMES_2026-06-08_21-11.md
```

3. Confirm `.env.example` ownership before touching.

4. If PM asks commit:

```bash
git add -- <audit remediation files only>
git commit -m "fix(hermes): resolve audit security findings"
git push origin feat/hybrid-nous-bridge
```

---

## Safety posture

No autonomous execution was enabled.

Still expected:

```txt
HERMES_AUTONOMOUS_ENABLED=false
executor BLOCKED by P-003
PM final gate
```

---

## Notes for the next agent

- Be careful with `.env.example`: it has changes not owned by this audit pass.
- Be careful with `docs/plans/HERMES_SECURITY_BACKUP_DEPLOY_HARDENING_PLAN.md`: likely another agent/user artifact.
- Be careful with `git-status.txt`: do not commit unless PM wants it.
- Audit fixes are local and verified, but not committed at time of this handoff.
