# BMAD Compatibility Decision

## Status

```txt
DRAFT / SANDBOX
```

## Purpose

This document defines how BMAD (Bulk Markdown Analysis/Discovery) concepts are adopted as **template/workflow inspiration only** within Hermes Phase 3.

## Core Rule

```txt
Hermes governance always wins over BMAD.
```

BMAD is not a replacement for Hermes. Hermes authority, risk management, phase gates, and memory remain the single source of truth.

## Adoption Scope

Allowed:
- Use BMAD as workflow inspiration for multi-agent handoffs.
- Adopt BMAD role definitions as Hermes sandbox templates.
- Map BMAD review concepts into Hermes Phase 3 audit gates.

Blocked:
- Do not replace Hermes core governance.
- Do not open raw RAG.
- Do not enable autonomous action.
- Do not change Phase 3 gates.
- Do not modify SmartPOS source code.
- Do not mutate `FINAL_DECISIONS`, `ACTIVE_STATE`, `PHASE_GATE_CHECKLIST`, `TASK_LEDGER`, or `AGENT_AUDIT_LEDGER` unless explicitly asked.
- Do not deploy, migrate, seed, stock cutover, or run production scripts.

## Conflict Resolution

If BMAD workflow conflicts with Hermes governance:
1. Hermes `FINAL_DECISIONS.md` wins.
2. Hermes `ACTIVE_STATE.md` phase enforcement wins.
3. Hermes `PHASE_GATE_CHECKLIST.md` blocks unauthorized progression.
4. Hermes `AGENT_AUDIT_LEDGER.md` records the drift.
5. PM/User provides final tie-breaker approval.

## Review Trigger

This sandbox compatibility layer must be reviewed before any attempt to promote BMAD concepts to Phase 4 or beyond.
