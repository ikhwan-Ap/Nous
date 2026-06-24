# Hermes Documentation

Documentation organized by purpose. Active state and live ledgers stay at repo root because code reads them; everything else lives here.

## Structure

| Folder | Contents |
|--------|----------|
| `docs/handoffs/` | Time-stamped handoff snapshots between sessions |
| `docs/blueprints/` | Phase blueprints, policy matrices, gate specs |
| `docs/guides/` | User guides, runbooks, progress maps, LLM policy |
| `docs/governance/` | Agent rules, templates, mission boundary, intake |
| `docs/reports/` | Audit/checkpoint reports and ingestion logs |

## Files Kept at Root (Code-Referenced)

These are read by `architecture/scripts/hermes/**` at runtime and must stay at root:

- `ACTIVE_STATE.md`
- `AGENT_CONTROL_LEDGER.md`
- `FINAL_DECISIONS.md`
- `FINAL_MISSION_PACKAGE_C013.md`
- `HERMES_COMMAND_AUDIT.md`
- `HERMES_DASHBOARD.md`
- `PM_DECISION_QUEUE.md`
- `RISK_REGISTER.md`
- `TASK_LEDGER.md`

## Quick Links

- Phase 4 runtime gate: `docs/blueprints/PHASE_4_RUNTIME_EXIT_CRITERIA.md`
- Mission boundary: `docs/governance/HERMES_MISSION_BOUNDARY.md`
- LLM usage policy: `docs/guides/LLM_USAGE_POLICY.md`
- Progress map: `docs/guides/HERMES_PROGRESS_MAP.md`
- User guide: `docs/guides/HERMES_USER_GUIDE.md`
- Runbook: `docs/guides/HERMES_RUNBOOK.md`
- Hermes ⇄ Neus + n8n integration plan: `docs/plans/HERMES_NEUS_N8N_INTEGRATION_PLAN.md`
- Hermes ⇄ Neus + n8n integration handoff: `docs/handoffs/HANDOFF_2026-06-08_HERMES_NEUS_N8N_INTEGRATION.md`
- Local Control Room workflow: `docs/guides/hermes-n8n-local-chat.json`
- Control Room v2 (security-gated) plan: `docs/plans/HERMES_CONTROL_ROOM_V2_SECURITY_GATED_PLAN.md`
- Learning Loop n8n -> Hermes plan: `docs/plans/HERMES_LEARNING_LOOP_N8N_INTEGRATION_PLAN.md`
- Learning Loop n8n -> Hermes handoff: `docs/handoffs/HANDOFF_2026-06-09_LEARNING_LOOP_N8N.md`
- Hermes v2 Ops Checklist: `docs/guides/HERMES_V2_OPS_CHECKLIST.md`
