# Hermes Mapping Framework Bridge

## Status

```txt
BRIDGE_ACTIVE_CONTROL_LAYER
```

## Purpose

Dokumen ini menjembatani data mapping lama dengan `hermes-mapping/mapping` sebagai control layer aktif dan `hermes-mapping/framework` sebagai governance framework.

## Non-Negotiable Rule

```txt
hermes-mapping/mapping = active control layer for retrieval, authority, conflict, and action classification.
hermes-mapping/framework = governance framework for agent behavior.
Legacy/raw MD = source material only, loaded through allowlist and authority rules.
Do not raw-index 1k+ MD into RAG.
```

## Authority Order

```txt
1. PM/Admin latest explicit decision
2. Locked decisions / ADR / final contracts
3. Live project state
4. Verified code reality / dry-run reports
5. hermes-mapping/mapping authority + conflict control layer
6. Active verified docs loaded through allowlist
7. Hermes validation reports
8. historical/archive docs as context only
9. unverified agent output as lowest authority
```

## Adopt / Adapt / Reject Matrix

| Source | Decision | Target | Why | Risk |
|---|---|---|---|---|
| `framework/core/TASK_LIFECYCLE.md` | ADAPT | `TASK_LEDGER.md`, future `tasks/{id}` structure | Good state machine, but Hermes currently uses markdown ledger not per-task folders | medium |
| `framework/core/PM_GATE.md` | ADOPT | `PM_DECISION_QUEUE.md`, `PHASE_GATE_CHECKLIST.md`, Telegram approval UX | Tiered low/med/high escalation fits Hermes | low |
| `framework/core/FORBIDDEN.md` | ADAPT | `AGENT_RULES.md` | Useful but must add Hermes-specific forbidden actions | low |
| `framework/core/ANTI_DRIFT.md` | ADOPT | `AGENT_RULES.md`, `HERMES_RUNBOOK.md` | 30% drift halt rule prevents scope creep | low |
| `framework/core/EVENTS.md` | PENDING | Phase 2 Event Store | Valuable but Phase 2 is locked | high |
| `framework/core/LOCKS.md` | PENDING | Future multi-agent runtime | Wait for real multi-agent execution | medium |
| `framework/core/HEARTBEAT.md` | PENDING | Future runtime monitoring | Not needed while only one active opencode agent | low |
| `framework/roles/*.md` | PENDING | `MULTI_AGENT_REGISTRY.md` | PM still needs to define real agent roles | medium |
| `framework/templates/CONTEXT.md` | ADAPT | future agent brief template | Useful for controlled context loading | low |
| `framework/guides/*` | REFERENCE_ONLY | none | Useful background, not operational truth | low |

## Hermes-Specific Forbidden Additions

```txt
- Do not raw-index 1k+ MD into RAG.
- Do not import raw MD into Postgre canonical state.
- Do not execute stock cutover.
- Do not treat Product.stock migration as complete.
- Do not expose .env or token/secrets.
- Do not auto-commit without explicit PM request.
- Do not promote clean summary to canonical without PM approval.
- Do not create agent-N+1 identity.
```

## Recommended Adoption Sequence

```txt
Step 1: Use hermes-mapping/mapping as the active control layer.
Step 2: Route default boot through RETRIEVAL_ALLOWLIST, AUTHORITY_ORDER, and CONFLICT_MATRIX.
Step 3: Keep business flow briefs read-only and PM-gated for risky changes.
Step 4: Adopt PM_GATE and ANTI_DRIFT into Hermes docs.
Step 5: Adapt TASK_LIFECYCLE only after ledger design is stable.
Step 6: Defer EVENTS/LOCKS/HEARTBEAT until Phase 2.
```

## Current Verdict

```txt
Use hermes-mapping/mapping as the active control layer.
Use hermes-mapping/framework as the governance framework.
Do not use hermes-mapping/source or raw legacy MD as automatic source of truth.
```
