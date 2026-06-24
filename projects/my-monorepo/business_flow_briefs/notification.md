# Notification Brief

## Status

```txt
processed_reference_candidate
```

## Verdict Rules

```txt
Read-only notification explanation: allowed_read_only
Notification matrix plan/audit: allowed_planning_only
Runtime integration/send behavior change: needs_pm_review
```

## Current Understanding

```txt
Notification architecture is task-specific.
Event/channel scope must follow PM locks and notification matrix.
Telegram assistant is Hermes PM cockpit, not production notification executor.
Notification runtime integration must remain gated.
```

## Citations

```txt
final_decision/notification_architecture_review/PM_DECISION_LOCK.md
final_decision/notification_architecture_review/NOTIFICATION_MATRIX_SPREAD.md
final_decision/NOTIFICATION_SERVICE_ARCHITECTURE.md
registry_split/domains/notification.yaml
```

## Hard Blocks

```txt
- no runtime notification send behavior change without PM
- no production channel activation without review
- no token/secret exposure
- no Telegram PM assistant treated as notification runtime
```
