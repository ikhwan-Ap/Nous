# Hermes Documentation

> **Updated**: 2026-07-01

Documentation organized by purpose. Active state and live ledgers stay at repo root because code reads them; everything else lives here.

## Structure

| Folder | Contents |
|---|---|
| `archive/` | Superseded docs and old mappings |
| `audits/` | Audit reports and command audit logs |
| `blueprints/` | Phase gate specs, activation criteria, policy matrices |
| `composer/` | Composer/orchestration layer design specs |
| `governance/` | Agent rules, templates, mission boundary, security policies |
| `guides/` | User guides, runbooks, n8n workflows |
| `handoffs/` | Session handoff snapshots (consolidated by date) |
| `hermes-learning/` | Learning system plans and casebook |
| `plans/` | Implementation plans (achieved/, partial/, active) |
| `reports/` | Checkpoint reports and ingestion logs |
| `test/` | Test plans and experimental docs |

## Files Kept at Root (Code-Referenced)

These are read by `architecture/scripts/hermes/**` at runtime and must stay at root:

- `ACTIVE_STATE.md` — current system state
- `AGENT_CONTROL_LEDGER.md` — agent control log
- `AGENTS.md` — agent definitions + hard rules
- `CLAUDE.md` — Claude-specific instructions
- `FINAL_DECISIONS.md` — canonical PM decisions
- `HERMES_DASHBOARD.md` — status dashboard
- `NOUS-GATEWAY-README.md` — Nous gateway docs
- `PM_DECISION_QUEUE.md` — pending PM decisions
- `RISK_REGISTER.md` — risk register
- `TASK_LEDGER.md` — task tracking ledger

## Quick Links

**Start here:**
- Dashboard: `../HERMES_DASHBOARD.md` (root)
- User guide: `guides/HERMES_USER_GUIDE.md`
- Ops checklist: `guides/HERMES_V2_OPS_CHECKLIST.md`

**Governance:**
- Mission boundary: `governance/HERMES_MISSION_BOUNDARY.md`
- Agent rules: `governance/AGENT_RULES.md`
- Policy matrix: `blueprints/PHASE_4_RISK_POLICY_MATRIX_DRAFT.md`

**Plans:**
- Achieved: `plans/achieved/` (16 plans)
- Partial: `plans/partial/` (6 plans)
- Active: `plans/` root

**Handoffs:**
- Master index: `handoffs/HANDOFF.md`
- Consolidated: `handoffs/HANDOFF_2026-06-0X_CONSOLIDATED.md`
- Archive: `handoffs/archive/` (22 original files)
