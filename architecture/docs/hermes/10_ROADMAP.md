# 10 — Hermes Roadmap

## Phase 0 — Markdown Hermes

```txt
- PROJECT_CONTEXT.md
- ACTIVE_STATE.md
- FINAL_DECISIONS.md
- TASK_LEDGER.md
- RISK_REGISTER.md
- AGENT_RULES.md
```

Target:

```txt
AI tidak amnesia.
```

## Phase 1 — Telegram Controller

```txt
/status
/task
/decide
/brief
/risk
```

Storage:

```txt
Markdown atau SQLite/Postgres ringan.
```

## Phase 2 — Event Store + Canonical State

```txt
- events table
- projector
- canonical state
- state version
- projection lag tracking
```

## Phase 3 — Noise Filter + Actual Brain

```txt
- git diff summary
- CI/test summary
- ignore lock/generated files
- critical file detector
```

## Phase 4 — Risk Brain + Policy Engine

```txt
- risk pattern DB
- module risk mapping
- high-risk detector
- approval requirement
```

## Phase 5 — CNS + Action Queue

```txt
- conflict resolver
- action queue
- approval gate
- audit log
```

## Phase 6 — Hot Projection / Incident Mode

```txt
- Redis hot state
- critical event lane
- incident escalation
- freeze action
```

## Phase 7 — Feedback Governance

```txt
- feedback classifier
- policy proposal queue
- eval dataset
- agent scoring
```

## Phase 8 — Multi-project Hermes

```txt
- project.config.yaml
- adapter per project
- reusable risk rules
- multi-project dashboard
```

## MVP recommendation

Untuk mulai setelah SmartPOS stabil:

```txt
1. Markdown memory
2. Telegram commands
3. Event table
4. Simple projector
5. Risk rules YAML
6. Git diff summarizer
7. Agent brief generator
8. Manual approval gate
```
