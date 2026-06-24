# Handoff — Hermes v2 Main Merge Complete

## Status

```txt
HANDOFF_STATUS: MERGED_TO_MAIN
MAIN_HEAD: ea7342f Merge branch 'integration/master'
SECURITY_HARDENING_COMMIT: 4474485
INTEGRATION_COMMIT: 62438b1
FEATURE_COMMIT: ccd5c95
RUNTIME_STATUS: NOT_ENABLED
MODE: analysis_only_read_only
AUTONOMOUS_EXECUTION: false
WRITE_ACCESS: false
```

## What Happened

Main now contains the safe merged result of:

```txt
1. Existing main Flowise + LLM role rotation work
2. Security hardening from main uncommitted work
3. 1k MD/code-source search authority
4. Ownership + PM gate resolver
5. Project domain guard + explicit project switch/status
```

## Merge Path

```txt
main @ 1c95efc
  + security hardening commit 4474485
  + integration/master merge 62438b1
= main @ ea7342f
```

Worktrees used:

```txt
D:/App/laragon/www/JS-Project/hermes-1k-md-worktree   feat/1k-md-ingest-work @ ccd5c95
D:/App/laragon/www/JS-Project/hermes-integration      integration/master @ 62438b1
D:/App/laragon/www/JS-Project/hermes                  main @ ea7342f
```

## Important Runtime Boundary

```txt
Hermes v2 is still NOT a runtime executor.
Phase 4 runtime remains NOT_ENABLED.
No autonomous execution.
No production write.
No auto-fix.
No FINAL_DECISIONS mutation without PM.
```

This is an analysis-only assistant layer.

## Capabilities Now Present on Main

### 1. Code-source search authority

Hermes search now includes authentic code sources:

```txt
apps/backend/prisma/schema.prisma
apps/backend/prisma/migrations/*.sql
apps/backend/prisma/seed/*
apps/backend/resources/*.json
apps/backend/src/**/*
apps/backend/tests/**/*
apps/admin/src/**/*
apps/notification/src/**/*
```

New trust label:

```txt
code
```

Trust rank:

```txt
canonical > code > curated > governance > reference > unverified
```

For RBAC, Hermes can now surface:

```txt
apps/backend/prisma/seed/role.seed.js
apps/backend/resources/permissions.json
apps/backend/prisma/schema.prisma
apps/backend/src/modules/role/role.service.js
```

### 2. Ownership + gate resolver

New module:

```txt
architecture/scripts/hermes/lib/ownership.ts
```

Hermes now resolves:

```txt
intentKind: question | change
riskLevel: low | medium | high | critical
policy IDs: P-001 ... P-013
ownerRoles
reviewChain
pmGateRequired
blocked / blockedReason
collisionFlags
```

Example:

```txt
list role rbac yang ada saat ini
→ read-only question
→ P-005 high-risk domain but no PM gate to answer

ubah permission cashier
→ change intent
→ P-005 high risk
→ Owner: Architect (RBAC owner), Backend
→ Review: Planner -> Reviewer -> QA -> Risk
→ PM gate: YES
```

### 3. Domain guard + project scope

New module:

```txt
architecture/scripts/hermes/lib/domain.ts
```

Classification:

```txt
project       = active project domain
technical     = general software engineering allowed, but not project authority
off_topic     = refused as project authority
```

Output now shows:

```txt
Project    : <slug> | Scope: PROJECT/GENERAL_TECH/OFF_TOPIC | Runtime: NOT_ENABLED (read-only)
```

### 4. Explicit project status/switch

Server endpoints:

```txt
GET  /api/project
POST /api/project
```

Switch requires explicit confirmation:

```json
{ "slug": "my-monorepo", "confirm": true }
```

Unknown project is rejected until a profile is added in:

```txt
architecture/scripts/hermes/lib/domain.ts
```

### 5. Security hardening preserved

Main security work was preserved during merge:

```txt
HERMES_V2_API_TOKEN is required and non-empty
HERMES_V2_ALLOWED_ORIGIN controls CORS allowlist
/api/memory and /api/flow are protected
no open allow-all Telegram bot outside dry-run
LLM prompt input is bounded/sanitized
hermes-v2-sql blocks multi-statement and enforces read-only by default
```

### 6. Flowise + role rotation preserved

Flowise main work is still present:

```txt
/api/flow
/api/flow/list
runFlowise
storeKnowledge bridge
```

LLM role rotation is still present:

```txt
pickRoleForIteration()
usedModel tracking
planner/reviewer/audit role selection
```

## Verification

Commands run after final merge:

```txt
tsx --test architecture/scripts/hermes/lib/__tests__/search.test.ts architecture/scripts/hermes/lib/__tests__/ownership.test.ts architecture/scripts/hermes/lib/__tests__/domain.test.ts
```

Result:

```txt
# tests 14
# pass 14
# fail 0
```

Full typecheck was run via direct `tsc.cmd` because PowerShell blocks `npm.ps1`:

```txt
tsc direct from node_modules/.bin/tsc.cmd
result: PASS (no output)
```

Final presence check:

```txt
security(corsHeaders req + token guard): 31 hits
flowise: 5 hits
project guard: 18 hits
git status: clean
```

## Current Git State

```txt
main @ ea7342f
working tree clean
```

## Follow-ups

```txt
1. Optional cleanup: remove extra worktrees if no longer needed.
2. Add domain profiles before switching to another project.
3. Parameterize older phase2/phase3 utility scripts that still hardcode projects/my-monorepo.
4. Decide whether /api/project should persist to disk or remain process-local.
5. Run runtime smoke manually after setting HERMES_V2_API_TOKEN in .env.
```

## Suggested Runtime Smoke

```powershell
$env:HERMES_V2_API_TOKEN="local-dev-token"
npm run hermes:v2:server
```

Then:

```txt
GET /api/health
GET /api/project
POST /api/ask with Authorization: Bearer <token>
```

Expected:

```txt
runtime: NOT_ENABLED
mode: analysis_only_read_only
activeProject: my-monorepo
scope included in answers
ownership included for relevant tasks
```
