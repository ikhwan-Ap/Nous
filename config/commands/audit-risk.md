---
name: Audit Risk
description: Run full risk audit pipeline on a project or topic
triggers: [audit, risk, assess, threat, security-review]
risk: high
pipeline:
  - role: architect
    timeoutMs: 60000
    required: true
    fallback: escalate
  - role: planner
    timeoutMs: 30000
    required: true
    fallback: escalate
  - role: reviewer
    timeoutMs: 30000
    required: true
    fallback: escalate
  - role: audit
    timeoutMs: 30000
    required: false
    fallback: skip
---
# Risk Audit

Triggers a full risk assessment pipeline:
1. **Architect** — structure analysis
2. **Planner** — scope & plan
3. **Reviewer** — evidence review
4. **Audit** — compliance check

Use when PM asks for risk assessment, audit, or security review of any subject.
