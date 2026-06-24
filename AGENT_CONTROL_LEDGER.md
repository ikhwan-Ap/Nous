# Agent Control Ledger

Hermes conductor writes exclusively. Agents propose, Hermes commits.

## Status

```txt
LEDGER_TYPE: AGENT_CONTROL_LEDGER
VERSION: 0.2
UPDATE_AUTHORITY: Hermes (exclusive write)
PHASE_4_RUNTIME: NOT_ENABLED
```

## Mission State

| ID | Mission | Risk | Agents | Status |
|---|---|---|---|---|
| C-013 | Stock divergence analysis | medium | Planner, Reviewer, QA | ✅ closed (PASS_WITH_FOLLOW_UPS) |
| C-014 | RBAC deep-dive audit | high | Planner, Reviewer | ✅ closed (PM decision) |
| C-015 | RBAC redesign analysis | high | Planner | ✅ done |
| C-016 | Asisten owner + user creation fix | high | — | ⏸ NOT STARTED — PM deferred (heavy, needs explicit activation) |

## Agent State

| Role | Status |
|---|---|
| Planner | idle |
| Reviewer | idle |
| QA | idle |
| Risk | idle |
| Cockpit (Telegram) | active |

## Mission State Values

```txt
planned → assigned → executing → reviewing → closed | blocked | aborted
```

## Work Locks

| Lock | Scope | Status |
|---|---|---|
| L-C013-001 | Stock docs (Planner) | released |
| L-C014-001 | RBAC docs (Planner) | released |

## Corrections

| ID | Mission | Description | Status |
|---|---|---|---|
| C-C013-001 | C-013 | "14 policy checks" → "13" | applied |
| C-C013-002 | C-013 | "Verified by schema" overclaim | applied |
| C-C013-003 | C-013 | Brief path fix | applied |
| C-C013-004 | C-013 | Line convention standardization | tracked |

## Collision / Escalation

```txt
Collisions: none
Escalations: none
```

## Audit Notes (2026-06-07)

```txt
Gap audit completed: 10 reported + 5 Hermes-side gaps catalogued in docs/hermes-learning/HERMES_RUNTIME_GAP_AUDIT_AND_EXECUTION_PLAN.md
15 baseline fixes applied (critical + high severity)
Dashboard redesigned: modern CSS, semantic HTML, Chart.js enhanced, 224 tests PASS
Execution plan: Phase 1-5 defined, each with verify + commit + handoff
Next: Phase 1 synthesis/leak hardening when PM or next agent starts
```

## Hermes Verdict

```txt
AGENT_CONTROL_LEDGER_V0_2_ACTIVE
ALL_MISSIONS_CLOSED
PHASE_4_RUNTIME_PM_APPROVED (awaiting HERMES_RUNTIME_ENABLED=true)
P002_RAW_RAG_ACTIVE (108 files)
```
