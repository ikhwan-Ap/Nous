# 12 — SmartPOS Adapter Example

## Project identity

```txt
Project: SmartPOS.id
Type: POS ERP SaaS
Target: UMKM–semi besar
Verticals:
- Retail / kiloan
- Restaurant / FnB
- Laundry / service
```

## Critical modules

```txt
tenant
branch
auth
subscription
entitlement
checkout
payment
refund
stock
accounting
cashier_session
restaurant_kds
laundry_notification
whatsapp_bootstrap
production_deploy
```

## Frozen scope example

```txt
- no Go/Rust rewrite yet
- no tax advanced correction yet
- no WA marketing broadcast
- no microservice split before metrics prove bottleneck
```

## SmartPOS risk rules

```txt
Tenant/branch risk:
- branch switch during active POS cart/session must be blocked
- tenant switch must reset branch context
- owner can own multiple tenants
- staff must be branch-bound

Refund/stock risk:
- partial refund must not restock all items
- item-level selectedItems required
- stock movement audit required

WhatsApp risk:
- WA bootstrap only event-based
- no cold broadcast
- laundry READY auto-send allowed as transactional event
- pickup reminder H+1 and H+3 only

n8n risk:
- n8n is automation/integration layer
- n8n must not handle checkout/refund/stock/accounting/tenant permission
```

## Agent routing example

```txt
frontend UI: Kimi
backend small: GLM
cheap refactor: DeepSeek/GLM
audit: Mimo
architecture/high-risk: GPT/Opus/high model
```

## Launch red team checklist

```txt
1. Tenant isolation regression
2. Plan entitlement mismatch between UI/API
3. WA notification duplicate send
4. Cashier session not closed before branch switch
5. Partial refund over-restock
6. Superadmin support mode bypass
7. Owner branch context leak
8. Staff branch-bound access
9. Payment/refund audit log
10. Production env/secrets exposure
```
