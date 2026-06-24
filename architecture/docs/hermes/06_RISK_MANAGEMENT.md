# 06 — Risk Management

## Risk Brain position

Risk Brain bukan raw sensor. Risk Brain adalah analyzer.

Alur benar:

```txt
Raw Sensors → Event Store → Canonical State → Risk Brain → Risk Insight Event → Event Store → CNS
```

Risk Brain membaca data yang sudah distandarkan, bukan raw chaos.

## Risk dimensions

```txt
1. Business Risk
2. Data Risk
3. Security Risk
4. Architecture Risk
5. Operational Risk
6. UX Risk
7. Compliance Risk
8. Scope Risk
9. Agent Risk
10. Timeline Risk
```

## Example risk output

```txt
Task: Owner branch selector fix

Business Risk: Medium
Data Risk: High
Security Risk: High
Architecture Risk: Medium
UX Risk: High
Scope Risk: Medium
Timeline Risk: Medium

Final Risk: HIGH

Reason:
Branch/tenant context can cause cross-tenant data exposure and wrong transaction branch.
```

## Risk statuses

```txt
DETECTED
TRIAGED
ACTION_PLANNED
APPROVAL_PENDING
IN_PROGRESS
VERIFIED
CLOSED
SUPPRESSED_DUPLICATE
```

## Risk Brain responsibilities

```txt
- classify risk
- detect scope drift
- detect architecture drift
- detect documentation drift
- detect code drift
- detect verification gap
- detect blast radius
- detect high-risk module touch
```

## Verification gap example

```txt
Agent modifies refund and stock movement.
No test added.

Risk Brain:
VERIFICATION_GAP_DETECTED
Risk: HIGH
Required: add partial refund stock movement test.
```

## Red Team Mode

Commands:

```txt
/redteam architecture
/redteam sprint
/redteam task <id>
/redteam launch
```

Purpose:

```txt
- cari blind spot
- cek asumsi lemah
- cek overengineering
- cek missing approval
- cek launch risk
```

## Risk rule example

```yaml
- name: refund_stock_integrity
  when:
    touched_modules:
      any:
        - refund
        - inventory
        - stock_movement
        - transaction
  then:
    risk: HIGH
    require_map: true
    require_auditor: true
    required_tests:
      - partial_refund_restock_selected_items_only
      - stock_movement_audit_created
```
