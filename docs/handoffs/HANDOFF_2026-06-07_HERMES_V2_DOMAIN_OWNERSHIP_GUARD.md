# Handoff — Hermes v2 Project Domain Guard + Code Authority + Ownership Gate

## Status

```txt
HANDOFF_STATUS: READY_TO_MERGE
WORKTREE: D:/App/laragon/www/JS-Project/hermes-1k-md-worktree
SOURCE_BRANCH: feat/1k-md-ingest-work
TARGET_BRANCH: main
RUNTIME_STATUS: NOT_ENABLED
MODE: analysis_only_read_only
AUTONOMOUS_EXECUTION: false
WRITE_ACCESS: false
```

## Purpose

Perubahan ini memperbaiki tiga gap besar Hermes v2:

1. Hermes harus membaca sampai **bukti otentik kode** untuk pertanyaan teknis, bukan hanya markdown.
2. Hermes harus tahu **pekerjaan milik siapa** dan apakah perlu PM gate sebelum aksi.
3. Hermes harus tetap **terikat project/domain aktif**, bukan berubah jadi assistant umum tanpa batas.

## Important Runtime Boundary

```txt
Hermes v2 tetap BUKAN runtime executor.
Phase 4 runtime tetap NOT_ENABLED.
Perubahan ini hanya menambah analysis-only guard layer.
Tidak ada auto-fix.
Tidak ada production write.
Tidak ada autonomous execution.
Tidak ada mutation FINAL_DECISIONS tanpa PM.
```

## Changes Implemented

### 1. Code-source search authority

File:

```txt
architecture/scripts/hermes/lib/search.ts
architecture/scripts/hermes/lib/__tests__/search.test.ts
```

Hermes search sekarang membaca source kode otentik selain markdown:

```txt
- apps/backend/prisma/schema.prisma
- apps/backend/prisma/migrations/*.sql
- apps/backend/prisma/seed/*
- apps/backend/resources/*.json
- apps/backend/src/**/*.{js,ts,json,prisma,sql}
- apps/backend/tests/**/*
- apps/admin/src/**/*
- apps/notification/src/**/*
```

Trust label baru:

```txt
code
```

Trust ranking:

```txt
canonical > code > curated > governance > reference > unverified
```

RBAC queries now surface code evidence like:

```txt
apps/backend/prisma/seed/role.seed.js
apps/backend/prisma/schema.prisma
apps/backend/resources/permissions.json
apps/backend/src/modules/role/role.service.js
```

### 2. Ownership + gate resolver

Files:

```txt
architecture/scripts/hermes/lib/ownership.ts
architecture/scripts/hermes/lib/__tests__/ownership.test.ts
architecture/scripts/hermes/lib/orchestrator.ts
```

Hermes now resolves:

```txt
- intentKind: question | change
- riskLevel: low | medium | high | critical
- matched policy IDs: P-001 ... P-013
- owner roles: Architect, Backend, Frontend, PM, Hermes data steward, etc.
- review chain: Planner -> Reviewer -> QA -> Risk -> PM
- PM gate required: yes/no
- blocked status + reason
- collision flags
```

Example RBAC behavior:

```txt
Question: "list role rbac"
- intentKind: question
- risk: high (P-005)
- PM gate: no, read-only answer allowed

Change: "ubah permission cashier"
- intentKind: change
- risk: high (P-005)
- owner: Architect (RBAC owner), Backend
- review: Planner -> Reviewer -> QA -> Risk
- PM gate: yes
```

### 3. Domain guard + project scope label

Files:

```txt
architecture/scripts/hermes/lib/domain.ts
architecture/scripts/hermes/lib/__tests__/domain.test.ts
architecture/scripts/hermes/lib/orchestrator.ts
architecture/scripts/hermes/hermes-v2-server.ts
```

Hermes classifies every question as:

```txt
project       = in active project domain
technical     = general software engineering, allowed but not project authority
off_topic     = refused as project authority
```

For active project `my-monorepo`, project keywords include:

```txt
SmartPOS, POS, cashier, tenant, branch, RBAC, permission, role,
stock, inventory, payment, billing, subscription, restaurant,
laundry, KDS, serviceOrder, Prisma, backend, admin panel, API route
```

Every non-smalltalk output includes project/scope header:

```txt
Project    : my-monorepo | Scope: PROJECT | ScopeConf: ... | Runtime: NOT_ENABLED (read-only)
```

Off-topic answers return:

```txt
HERMES DOMAIN GUARD
...
Pertanyaan ini di luar domain project aktif dan bukan pertanyaan software engineering umum.
Saya tidak akan menjawab sebagai authority project.
```

### 4. Explicit project switch/status endpoint

File:

```txt
architecture/scripts/hermes/hermes-v2-server.ts
```

Endpoints:

```txt
GET  /api/project
POST /api/project
```

Switch requires explicit confirmation:

```json
{ "slug": "my-monorepo", "confirm": true }
```

Unknown projects are rejected until a domain profile is added to:

```txt
architecture/scripts/hermes/lib/domain.ts
```

### 5. Runtime status made explicit

Updated surfaces:

```txt
GET /api/health
GET /api/project
landing page
startup log
assistant output header
```

Status now explicitly states:

```txt
runtime: NOT_ENABLED
phase4: NOT_ENABLED
mode: analysis_only_read_only
autonomousExecution: false
writeAccess: false
```

## Verification

Commands run in worktree:

```txt
search + ownership + domain tests: 14/14 PASS
core lib typecheck: PASS
```

Test command:

```txt
tsx --test architecture/scripts/hermes/lib/__tests__/search.test.ts architecture/scripts/hermes/lib/__tests__/ownership.test.ts architecture/scripts/hermes/lib/__tests__/domain.test.ts
```

Typecheck command:

```txt
tsc --noEmit --skipLibCheck --target ES2022 --moduleResolution node16 --module Node16 --esModuleInterop --types node --typeRoots D:/App/laragon/www/JS-Project/hermes/node_modules/@types architecture/scripts/hermes/lib/domain.ts architecture/scripts/hermes/lib/ownership.ts architecture/scripts/hermes/lib/orchestrator.ts architecture/scripts/hermes/lib/search.ts
```

Result:

```txt
# tests 14
# pass 14
# fail 0
```

## Merge Notes

Target `main` has newer commit:

```txt
1c95efc feat: /api/flow endpoint + LLM role rotation + Hermes-Fast model; update dashboard/active-state + final handoff
```

Important: `hermes-v2-server.ts` and `orchestrator.ts` changed both in main and worktree.

Merge must preserve:

```txt
- Flowise endpoints /api/flow
- Flowise memory storeKnowledge bridge
- LLM role rotation pickRoleForIteration()
- usedModel tracking
```

Do not overwrite these with older worktree file versions.

Recommended merge method:

```txt
Use 3-way patch application or manual merge, not raw copy.
```

## Remaining Risks / Follow-ups

```txt
1. Only my-monorepo has a domain profile today.
2. New projects require adding a profile in domain.ts before project switch is accepted.
3. Several older scripts still hardcode projects/my-monorepo paths (phase2/phase3 metadata scripts). Runtime assistant path is now safer, but utility scripts need future parameterization.
4. /api/project switch is process-local. Restart resets to HERMES_PROJECT_SLUG from .env.
5. This is still analysis-only; no autonomous lock ledger execution is enabled.
```

## Next Recommended Step

```txt
Parameterize remaining utility scripts that still hardcode projects/my-monorepo.
Then add domain profiles for any new project before switching project context.
```
