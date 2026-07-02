# Hermes Mission Boundary

## Purpose

Prevent Hermes framework work from drifting into SmartPOS domain execution.

## Current Hermes Position

```txt
Hermes phase: Phase 3 complete
Phase 4 Policy Matrix: APPROVED_WITH_CONDITIONS
Phase 4 Runtime: NOT_ENABLED
P-002 Raw RAG: ACTIVE with authority filter
Agent Control Layer: v0.2 READY
Autonomous execution: BLOCKED
```

## Mission Categories

| Category | Meaning | Agent May Do | Agent Must Not Do |
|---|---|---|---|
| Hermes framework | Build or validate Hermes itself | Update Hermes docs, guards, registries, command flow, RAG governance, phase gates, agent-control scaffolding | Implement SmartPOS product fixes unless PM explicitly opens a SmartPOS execution mission |
| SmartPOS analysis case | Use SmartPOS as evidence/test case for Hermes | Read-only audit, handoff, gap classification, risk tagging, runtime verification plan | Deep product redesign, code changes, migration, seed/reset, production action |
| SmartPOS execution | Actual app implementation | Only after explicit PM command, brief, scope, risk policy, and approval | Start from backlog labels alone |

## Existing Mission Classification

| Mission | Status | Classification | Notes |
|---|---|---|---|
| C-013 | PASS_WITH_FOLLOW_UPS | SmartPOS analysis case | Stock divergence analysis; not a cutover mission |
| C-014 | PM decision | SmartPOS analysis case | RBAC deep-dive audit; read-only/planning |
| C-015 | Done | SmartPOS analysis case that drifted too deep | RBAC redesign analysis; should not continue as default Hermes framework work |
| C-016 | Not started / deferred | SmartPOS execution backlog | Asisten owner + user creation fix; heavy; no mission brief/handoff found |

## C-016 Boundary

C-016 is not an active Hermes framework task.

```txt
Known source:
- HERMES_DASHBOARD: C-016: asisten owner + user creation fix (deferred, heavy)
- ACTIVE_STATE: C-016: Asisten owner + user creation fix (deferred, heavy)
```

Allowed now:
- Keep it as deferred backlog context.
- Reference it as proof that C-015 produced product follow-up.
- Do not implement it without explicit PM activation.

Blocked until explicit PM activation:
- Role/schema/API/service/UI changes for asisten owner.
- User creation enforcement changes.
- Database migration/seed/reset.
- Runtime smoke against modified SmartPOS behavior.

## Test Suite Clarification

SmartPOS already has test scripts and many existing tests.

| Area | Existing scripts | Evidence |
|---|---|---|
| Backend | `npm.cmd run test`, `npm.cmd run test:coverage` | `my-monorepo/apps/backend/package.json` |
| Admin | `npm.cmd run type-check`, `npm.cmd run test`, `npm.cmd run test:e2e` | `my-monorepo/apps/admin/package.json` |
| Root | `npm run agent:check` only | `my-monorepo/package.json` |

The deferred item is not "no test suite". The deferred item is browser/manual visual smoke and cache/runtime checks that require explicit frontend/admin runtime approval.

## Agent Rule

Before starting any mission, classify it first:

```txt
1. Is this Hermes framework work?
2. Is this SmartPOS read-only analysis used as Hermes evidence?
3. Is this SmartPOS execution requiring explicit PM activation?
```

If the answer is category 3 and there is no explicit PM activation, stop and ask for approval.

## PM Activation Semantics

`pmApproved=true` means the PM activation gate for a non-blocked mission is already satisfied.

Generic rule:
- `BLOCKED` remains blocked unless the specific boundary defines an activation path.
- `NEEDS_PM_ACTIVATION` + `pmApproved=true` may become `ALLOW` for the same classified scope.
- Approval must not change the mission category; it only satisfies the activation gate.
- SmartPOS execution still needs explicit scope/brief/risk policy before product code changes.
