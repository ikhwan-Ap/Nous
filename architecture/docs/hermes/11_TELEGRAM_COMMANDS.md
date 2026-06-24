# 11 — Telegram Commands

## Core commands

```txt
/status
/task <task>
/decide <decision>
/brief executor
/brief auditor
/risk task <id>
/redteam launch
/forecast sprint
/architecture-check <question>
/approve <id>
/reject <id> <reason>
/clarify <id> <answer>
```

## Incident commands

```txt
/incidents
/incident open <type>
/incident close <id>
/freeze <module>
/unfreeze <module>
```

## Policy commands

```txt
/policy list
/policy proposals
/policy approve <id>
/policy reject <id>
```

## Example `/status`

```txt
Hermes Status:
- Active sprint: Stabilization Gate
- Projection: caught_up
- Active risks: 3
- Pending approvals: 1
- Frozen modules: payment, tax-advanced
- Current mode: NORMAL
```

## Example `/brief executor`

```txt
Hermes generates:
- project context
- active state
- final decisions
- relevant risks
- allowed scope
- forbidden scope
- verification checklist
```

## Example `/risk task T-102`

```txt
Risk: HIGH
Reason:
- touches tenant/branch context
- possible active POS session corruption
- previous bug found in branch selector

Required:
- MAP
- auditor review
- targeted test
```

## Example `/decide`

```txt
/decide Laundry READY boleh auto-send WA karena event transaksi. Reminder pickup H+1 dan H+3 saja, setelah itu manual follow-up.
```

Hermes creates:

```txt
PM_DECISION_RECORDED
```
