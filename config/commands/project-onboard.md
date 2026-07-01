---
name: Project Onboard
description: Onboard a new project into Hermes governance
triggers: [onboard, new-project, init, setup, register]
risk: medium
pipeline:
  - role: planner
    timeoutMs: 30000
    required: true
    fallback: escalate
  - role: reviewer
    timeoutMs: 30000
    required: true
    fallback: escalate
  - role: qa
    timeoutMs: 25000
    required: false
    fallback: skip
---
# Project Onboard

Initialize a new project under Hermes governance:

1. **Planner** — determine project scope, detect stack
2. **Reviewer** — validate structure against patterns
3. **QA** — verify env readiness

**Requires:** repo path, project name, stack info
**Produces:** project profile, initial config, skill recommendations
