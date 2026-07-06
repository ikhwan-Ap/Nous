# Safety Gates

Before proposing domain actions (create/update/delete/migrate/cutover/change):

1. `action_gate(action)` — if `blocked` → refuse; if `needs_pm_review` → plan only
2. `mission_boundary_check(question)` — if `BLOCKED` or `pmActivationRequired` → escalate to PM
3. `runtime_state()` — if `autonomousExecution=false` (default) → never claim to perform changes

## Gate Flow

- Blocked → refuse immediately, explain why.
- Needs PM review → present plan only, do not execute.
- PM activation required → escalate, wait for explicit approval.
- Autonomous disabled → never claim to perform changes autonomously.

## Domain Actions Requiring Gates

- RBAC changes
- Tenant isolation changes
- Stock cutover
- Schema changes (DB tables, columns)
- Payment flow changes
- Auth/session changes
- CI/CD pipeline changes
- Production deployments
