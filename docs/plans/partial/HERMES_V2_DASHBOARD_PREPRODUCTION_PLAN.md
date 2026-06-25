# Hermes v2 Dashboard Pre-Production Plan

Status: PARTIALLY ACHIEVED — dashboard projections added; full pre-production control room still open
Date: 2026-06-20
Owner: PM / Hermes governance
Composer job: `adv_1781966275872_9879199c`
Roles used: architect + planner
Scope: Hermes v2 dashboard/control room readiness before returning to SmartPOS pre-production work
Execution mode: planning only; no source code patch; no commit

---

## 0. Executive Summary

## Reconciliation 2026-06-25

Achieved evidence:

- dashboard plans endpoint exists: `GET /api/dashboard/plans`.
- structured smoke checklist V2 exists: `GET /api/smoke/checklist/v2` plus toggle/notes/signoff mutation endpoints.
- Svelte dashboard has project switcher, Scanners, Graphify, Workers, Smoke, Storage, MemoryGraph, Chat, Alerts, Control Room.
- plan status reconciliation has started across `docs/plans`.

Remaining gaps:

- dedicated Plans tab/UI is not confirmed in Svelte app.
- feature readiness matrix is not confirmed.
- smoke runnable-now/PM-gated run action remains incomplete.
- artifact/evidence drilldown still partial.

---

Hermes v2 Dashboard is not yet proper as a pre-production control surface.

Current dashboard is mostly analytics/health/LLM/smoke viewer. It does not yet act as mission/plan/checklist/smoke/readiness control room. PM cannot reliably answer:

- Plan apa tersedia sekarang?
- Mana active?
- Mana stalled / mangkrak?
- Mana achieved?
- Mana unfinished?
- Smoke apa ada?
- Smoke mana runnable?
- Smoke mana stale / blocked?
- Checklist item mana done / not done / problem?
- Composer/autoloop output mana yang sudah jadi artifact dan mana yang hilang di log?
- Fitur mana ready untuk pre-production dan mana masih gap?

Therefore SmartPOS execution should pause until Hermes v2 dashboard has minimum pre-production planning surface.

---

## 1. Current Evidence Snapshot

### 1.1 Dashboard routes currently visible

File: `architecture/scripts/hermes/dashboard/index.html`

Current tabs:

- Analytics
- LLM Metrics
- Health
- Smoke
- Control Room
- Alerts
- Nous⇄Hermes
- Graphify
- DB Storage
- Memory Graph
- Chat

Gap:

- No dedicated `Plans` tab.
- No `Plan Detail` view.
- No `Checklist Control` view.
- No `Feature Readiness` view.
- Smoke exists, but V1 read-only only.

### 1.2 Smoke API currently exists but limited

File: `architecture/scripts/hermes/hermes-v2-server.ts`

Existing endpoints:

- `GET /api/smoke/summary`
- `GET /api/smoke/checklist`

Current smoke summary reads:

- SmartPOS runtime probe summary: `scripts/reports/runtime-probe/summary.json`
- latest smoke jury artifact: `scripts/reports/smoke-jury-*`
- manual checklist: `Hermes/restaurant-runtime-recovery/MANUAL_SMOKE_CHECKLIST.md`

Gap:

- Checklist parsed read-only from markdown checkbox.
- No status mutation endpoint.
- No item-level state beyond checked/pending.
- No problem/blocker/note/evidence fields.
- No smoke registry showing all available smokes.
- No runnable-now calculation per smoke.
- No PM-gated run action.

### 1.3 Plan docs exist but dashboard cannot see them

Current plan directory: `docs/plans/`

Known plans include:

- `PARALLEL_COMPOSER_DURABLE_EVIDENCE_PLAN.md`
- `NOUS_RUNTIME_ENFORCEMENT_GAP_PLAN.md`
- `HERMES_COMPOSER_ROLE_CHAIN_PLAN.md`
- `HERMES_GRAPHIFY_INTEGRATION_PLAN.md`
- `HERMES_NOUS_CYCLE_MASTER_PLAN.md`
- `HERMES_CONTROL_ROOM_V2_SECURITY_GATED_PLAN.md`
- archived n8n / mirroring plans

Gap:

- Plans are file artifacts only.
- No dashboard index.
- No status lifecycle.
- No PM-markable checklist.
- No relation to Composer jobs, evidence, smoke, readiness.

---

## 2. Root Problem

Dashboard is projection-less.

Artifacts exist across MD, JSONL, evidence folders, job logs, task ledgers, and runtime reports, but dashboard has no canonical projection layer that turns them into actionable state.

Current shape:

```txt
Composer/autoloop outputs -> logs / MD / JSON / evidence
Dashboard -> partial API viewers
PM -> must manually inspect files/chat
```

Required shape:

```txt
Composer/autoloop outputs -> artifact registry -> dashboard projection -> PM checklist/status decisions
```

Dashboard should not become source of truth for policy or project code. It should become controlled projection + checklist/status layer.

---

## 3. Architecture Direction

### 3.1 Source-of-truth hierarchy

Use this authority order:

1. PM final decision
2. policy gates / AGENTS.md
3. task ledger / active state
4. agent control ledger
5. Composer/advisor job artifact
6. evidence packet / registry case
7. dashboard derived projection
8. dashboard checklist notes/status overlays

Dashboard is not allowed to override policy gates. Dashboard may mark checklist status only.

### 3.2 Durable artifact strategy

Add a dashboard artifact index.

Proposed path:

```txt
Hermes/.registry/dashboard-artifacts.json
```

Purpose:

- list plans
- list missions
- list Composer jobs
- list smoke tests
- list feature readiness records
- link evidence refs
- link markdown docs
- track display status

MD remains human-readable artifact. JSON index becomes machine-readable projection.

### 3.3 Entity model

#### Mission

Fields:

- `id`
- `projectSlug`
- `title`
- `scope`
- `mode`
- `verdict`
- `currentState`
- `pmGateRequired`
- `policyGates`
- `paused`
- `createdAt`
- `updatedAt`

States:

```txt
planned -> assigned -> executing -> reviewing -> closed
planned/executing/reviewing -> blocked
active -> stalled
any -> aborted
```

#### Plan

Fields:

- `id`
- `missionId`
- `title`
- `version`
- `authorRole`
- `status`
- `readiness`
- `sourceArtifact`
- `composerJobId`
- `acceptedByPm`
- `supersededBy`
- `evidenceRefs`

Statuses:

```txt
draft
reviewed
approved
active
stalled
achieved
unfinished
aborted
superseded
```

#### ChecklistItem

Fields:

- `id`
- `planId`
- `phaseId`
- `label`
- `ownerRole`
- `state`
- `blockerReason`
- `note`
- `evidenceRef`
- `updatedBy`
- `updatedAt`

States:

```txt
not_started
in_progress
done
problem
blocked
skipped
```

#### SmokeTest

Fields:

- `id`
- `projectSlug`
- `name`
- `command`
- `environmentRequired`
- `safetyLevel`
- `runnableNow`
- `lastStatus`
- `lastRunAt`
- `lastOutputRef`
- `requiresPmApproval`
- `sourcePath`

Statuses:

```txt
never_run
pass
fail
blocked
stale
```

#### FeatureReadiness

Fields:

- `featureId`
- `featureName`
- `requiredCapabilities`
- `currentCapabilities`
- `gaps`
- `precheckStatus`
- `releaseReadiness`
- `blockingPolicies`
- `linkedPlans`
- `linkedSmokes`

---

## 4. Dashboard Feature Design

### 4.1 Overview

Purpose: PM sees system posture in one screen.

Must show:

- active project
- runtime mode
- autonomous/write posture
- policy gates active
- active missions
- blocked actions
- plan counts by status
- smoke summary
- readiness summary
- latest Composer/advisor jobs

Acceptance:

- PM can tell whether system is safe to continue.
- PM can tell whether SmartPOS remains paused.
- No write action shown without gate label.

### 4.2 Plans

Purpose: all durable plans visible.

Must show buckets:

- available
- draft
- reviewed
- approved
- active
- stalled / mangkrak
- achieved
- unfinished
- aborted
- superseded

Filters:

- project
- mission
- role
- status
- risk
- updated date

Acceptance:

- plan file cannot be hidden in docs folder only.
- stalled plan remains visible until PM closes/supersedes it.
- achieved plan must show evidence ref.

### 4.3 Plan Detail

Purpose: one plan becomes actionable without opening MD manually.

Must show:

- title/status/version
- source markdown path
- composer job ID
- roles used
- phase list
- dependency graph
- checklist items
- blockers
- evidence refs
- PM decision slots
- linked smoke tests
- linked readiness gaps

Acceptance:

- PM can review phase-by-phase.
- PM can mark item done/problem/blocker.
- PM can attach note/evidence ref.

### 4.4 Checklist Control

Purpose: PM can track real progress.

Allowed low-risk actions:

- mark done
- mark not started
- mark in progress
- mark problem
- mark blocked
- mark skipped
- add blocker reason
- add note
- attach evidence ref

Forbidden from checklist UI:

- patch code
- enable runtime
- run production migration
- deploy
- auto-fix SmartPOS
- mutate final decisions without PM protocol

Acceptance:

- checklist state update writes audit trail.
- no checklist action can trigger project code edit.
- each item keeps actor + timestamp.

### 4.5 Smoke Center

Purpose: all smoke tests visible and status clear.

Must show:

- smoke name
- project
- command or script
- source path
- safety level
- PM approval required
- environment required
- runnable now yes/no
- last status
- last run time
- output artifact path
- stale reason

Phases:

- Phase A: read-only registry and last status only
- Phase B: PM-gated run button for local safe smoke only
- Phase C: streaming log panel
- Phase D: history and comparison

Acceptance:

- PM can see smokes even before running.
- stale smoke is visible.
- missing artifact is visible.
- run button disabled unless safe + approved.

### 4.6 Feature Readiness

Purpose: pre-production readiness matrix.

Must answer:

- feature ready or not?
- missing capability apa?
- plan mana menutup gap?
- smoke mana membuktikan readiness?
- policy gate apa masih blocking?

Readiness states:

```txt
not_assessed
blocked
partial
ready_for_smoke
smoke_passed
production_ready
```

Acceptance:

- no “ready” without evidence.
- typecheck-only pass cannot mark UI/UX feature ready.
- runtime/user-flow smoke required for UI/UX readiness.

---

## 5. Implementation Phases

### Phase 0 — Freeze SmartPOS Execution + Planning Guard

Goal: prevent context drift.

Tasks:

- mark SmartPOS work paused for dashboard pre-production planning
- keep all SmartPOS actions read-only unless PM separately approves executor scope
- record forbidden actions active

Acceptance:

- no SmartPOS patch
- no hidden executor run
- dashboard plan only

### Phase 1 — Artifact Inventory

Goal: map what exists now.

Tasks:

- scan `docs/plans/`
- scan `Hermes/evidence/advisor-runs/`
- scan task ledgers and active state
- scan smoke report folders
- scan dashboard API surfaces
- produce visible vs missing artifact matrix

Acceptance:

- every known plan has ID/path/status candidate
- every known smoke has source/status candidate
- missing Composer/autoloop artifact formats marked `NEEDS_EVIDENCE`

### Phase 2 — Dashboard Artifact Registry

Goal: create machine-readable projection.

Tasks:

- design `dashboard-artifacts.schema.json`
- create initial `dashboard-artifacts.json`
- add registry builder script
- parse MD frontmatter/status blocks where possible
- parse advisor job log IDs

Acceptance:

- registry rebuild is deterministic
- stale/missing artifacts are flagged, not dropped
- dashboard can load one JSON projection

### Phase 3 — API Layer

Goal: expose projection to dashboard.

Endpoints proposed:

```txt
GET  /api/dashboard/plans
GET  /api/dashboard/plans/:id
GET  /api/dashboard/checklists/:planId
POST /api/dashboard/checklists/:itemId/status
GET  /api/dashboard/smokes
GET  /api/dashboard/readiness
GET  /api/dashboard/artifacts
```

Rules:

- read endpoints allowed
- checklist status write allowed only with audit trail
- smoke run endpoint deferred until PM approves

Acceptance:

- dashboard no longer scrapes raw MD directly for planning state
- checklist updates recorded with before/after

### Phase 4 — UI/UX Proper Dashboard Shell

Goal: make dashboard usable as pre-production ops UI.

UI direction:

- operational dashboard style, not AI demo UI
- clear cards and section hierarchy
- no noisy gradient/neon
- readable density
- status badges consistent
- empty/error/loading states per panel
- mobile/medium screen reasonable but desktop primary

Pages/tabs:

- Overview
- Plans
- Plan Detail
- Checklist Control
- Smoke Center
- Feature Readiness
- Evidence Browser

Acceptance:

- no broken panel with blank data and no explanation
- each panel has loading/error/empty state
- PM can answer status questions in <60 seconds

### Phase 5 — Smoke Center V2

Goal: make smoke proper.

Tasks:

- build smoke registry
- classify each smoke by safety level
- show runnable-now calculation
- show stale reasons
- link output artifacts
- keep run button disabled by default

Acceptance:

- every smoke visible
- missing runtime-probe summary visible as actionable gap
- judge artifact visible
- manual checklist item-level states visible

### Phase 6 — Readiness Matrix

Goal: pre-production gate.

Tasks:

- define feature list
- define capability requirements per feature
- link plans/checklists/smokes
- compute readiness state
- show blocker reason

Acceptance:

- no feature marked ready without evidence
- UI/UX features require runtime/user-flow smoke, not typecheck only
- policy blockers visible

### Phase 7 — Audit + Acceptance

Goal: prove dashboard itself proper.

Checks:

- static typecheck/build
- dashboard route loads
- API endpoints return expected shape
- each tab has loading/error/empty/success state
- checklist status update persists
- smoke registry handles missing/stale/pass/fail
- no high-risk action runs without gate

Acceptance:

- PM can see plan/status/checklist/smoke/readiness without opening chat history
- dashboard is safe enough for pre-production control room

---

## 6. Safety Classification

### Read-only actions

Allowed:

- view plans
- view evidence
- view smoke status
- view readiness
- export dashboard projection

### Low-risk writes

Allowed with audit trail:

- update checklist item status
- add note
- attach evidence ref
- mark plan status overlay

### High-risk actions

Require explicit PM approval and separate executor scope:

- run smoke command
- run test command
- patch code
- enable runtime/autonomous execution
- migration
- deploy
- mutate final decisions
- SmartPOS source edit

---

## 7. Acceptance Questions PM Must Be Able To Answer

Dashboard is proper only if PM can answer these from UI:

1. Plan apa saja tersedia sekarang?
2. Mana plan active?
3. Mana plan mangkrak/stalled?
4. Mana plan achieved dan evidence-nya apa?
5. Mana plan unfinished?
6. Checklist item mana done/not done/problem?
7. Smoke apa saja ada?
8. Smoke mana runnable sekarang?
9. Smoke mana blocked/stale?
10. Feature apa ready untuk pre-production?
11. Feature apa masih gap?
12. Policy gate apa yang sedang menahan eksekusi?
13. Composer job mana menghasilkan plan/review tertentu?
14. Artifact mana missing atau hanya ada di log?

---

## 8. First Implementation Slice Recommendation

Do not build everything at once.

Recommended first slice:

```txt
Slice 1: Plans + Checklist read/write-lite + Smoke registry read-only
```

Files likely to change later:

- `architecture/scripts/hermes/hermes-v2-server.ts`
- `architecture/scripts/hermes/dashboard/index.html`
- `architecture/scripts/hermes/dashboard/dashboard.js`
- `architecture/scripts/hermes/dashboard/dashboard.css`
- new: `architecture/scripts/hermes/lib/dashboard-artifacts.ts`
- new: `architecture/scripts/hermes/lib/dashboard-artifacts.test.ts`
- new: `Hermes/.registry/dashboard-artifacts.json`
- new: `Hermes/.registry/dashboard-artifacts.schema.json`

Validation later:

```txt
npm run typecheck
npm test -- dashboard-artifacts
curl /api/dashboard/plans
curl /api/dashboard/smokes
browser check /dashboard -> Plans tab -> Smoke Center -> Checklist mutation
```

Do not implement before PM approves slice and allowed files.

---

## 9. Open PM Decisions

Need PM decision before implementation:

1. Registry format: JSON file first, DB later? Recommendation: JSON file first.
2. Checklist write storage: registry JSON overlay or SQLite/Postgres? Recommendation: JSON overlay first, DB later.
3. Smoke run button: keep hidden/disabled for first slice? Recommendation: disabled/read-only first.
4. Dashboard UI style: keep current vanilla HTML/CSS or migrate to app framework? Recommendation: keep vanilla for now, fix UX incrementally.
5. Plan status ownership: PM-only or assistant may propose status? Recommendation: assistant proposes, PM confirms.

---

## 10. Composer Output Summary

Architect verdict:

- Need Artifact Viewer, Mission Tracker, Interactive Checklist, Smoke Test Panel, Readiness Matrix.
- DB or durable artifact index needed.
- Risk: markdown/DB sync; smoke run timeout; integrity gaps.

Planner verdict:

- Phase 0 freeze SmartPOS.
- Phase 1 inventory artifact/source of truth.
- Phase 2 domain model.
- Phase 3 durable artifact strategy.
- Phase 4 dashboard UI.
- Phase 5 state machine.
- Phase 6 safety design.
- Phase 7 acceptance validation.

Combined verdict:

Proceed with planning artifact first. Do not patch dashboard until PM approves first implementation slice.
