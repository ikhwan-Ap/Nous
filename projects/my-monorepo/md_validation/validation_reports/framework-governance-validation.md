# Framework Governance Raw-to-Clean Validation

## Status

```txt
INITIAL_VALIDATION_REPORT_DRAFT
```

## Pair

```txt
id: framework-001
domain: hermes_framework_governance
risk_level: medium
```

## Raw Evidence

| Source | Role |
|---|---|
| `my-monorepo/md_mapping/AUTHORITY_ORDER.md` | Actual authority source |
| `my-monorepo/md_mapping/RETRIEVAL_GOVERNANCE.md` | Actual retrieval governance |
| `my-monorepo/md_mapping/MD_REGISTRY.yaml` | Actual metadata staging registry |
| `hermes-mapping/framework/core/TASK_LIFECYCLE.md` | Candidate task state machine |
| `hermes-mapping/framework/core/PM_GATE.md` | Candidate approval/escalation model |
| `hermes-mapping/framework/core/FORBIDDEN.md` | Candidate forbidden action list |
| `hermes-mapping/framework/core/ANTI_DRIFT.md` | Candidate anti-drift rule |

## Validation

| Check | Verdict | Notes |
|---|---|---|
| Coverage | MATCH | Clean summary captures task ledger buckets, PM approval gate, no auto-canonical, and framework usefulness. |
| Faithfulness | MATCH | Treats hermes-mapping as candidate improvement, not replacement. |
| Conflict | MATCH | Aligns with authority order: md_mapping remains actual project source of truth. |
| Staleness | MATCH | Framework v2 is newer but not automatically canonical. |
| Authority | MATCH | Adoption requires PM/process decision if rules become binding. |
| Risk | MATCH | Governance-only adoption is medium risk if kept metadata/doc-only. |

## Adopt / Adapt / Reject Draft

| Framework Item | Decision | Hermes Target | Reason |
|---|---|---|---|
| `TASK_LIFECYCLE.md` | ADAPT | `TASK_LEDGER.md` / future task folders | Useful state machine, but Hermes currently uses markdown table ledger. |
| `PM_GATE.md` | ADOPT | `PM_DECISION_QUEUE.md` / `PHASE_GATE_CHECKLIST.md` | Good tiered approval model. |
| `FORBIDDEN.md` | ADAPT | `AGENT_RULES.md` | Useful, but must include Hermes-specific blocks: raw RAG, Postgre raw import, stock cutover. |
| `ANTI_DRIFT.md` | ADOPT | `AGENT_RULES.md` / runbook | 30% drift halt rule is useful and low-risk. |
| Role files | PENDING | `MULTI_AGENT_REGISTRY.md` | Wait until PM defines real 3-agent roles. |
| Runtime locks/heartbeat/events | PENDING | Phase 2 | Do not adopt before Event Store phase. |

## Verdict

```txt
MATCH
```

## Required Next Step

```txt
Create bridge document and use it as adoption plan.
Do not overwrite md_mapping with hermes-mapping.
```
