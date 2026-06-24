# Business Flow Brief Registry

## Status

```txt
BUSINESS_FLOW_BRIEF_REGISTRY_DRAFT
```

## Purpose

Daftar brief read-only agar Hermes/Telegram bisa menjawab pertanyaan bisnis flow seperti:

```txt
brief rbac
brief multi tenant
brief stock
apakah cashier boleh delete role?
apakah stock cutover boleh sekarang?
apakah fee payer boleh migrasi?
```

## Rules

```txt
- Brief ini processed reference candidate, bukan canonical.
- Jawaban harus mengacu ke source/citation.
- High-risk action tetap PM-gated.
- Tidak boleh raw RAG, Postgre raw import, atau autonomous execution.
```

## Flow Briefs

| Flow | File | Risk | Status |
|---|---|---|---|
| RBAC / Permission | `rbac-permission.md` | critical | draft |
| Multi-tenant / Multi-branch / Context Card | `multi-tenant-context-card.md` | critical | draft |
| Stock / Inventory | `stock-inventory.md` | high | draft |
| Payment / Financial / Billing | `payment-financial-billing.md` | critical | draft |
| POS / Cashier Session | `pos-cashier-session.md` | high | draft |
| Restaurant Flow | `restaurant-flow.md` | high | draft |
| Laundry Flow | `laundry-flow.md` | high | draft |
| Sidebar / Module Boundary | `sidebar-module-boundary.md` | high | draft |
| Owner Package / Entitlement | `owner-package-entitlement.md` | critical | draft |
| Notification | `notification.md` | medium | draft |

## Answer Format For Telegram

```txt
Verdict: allowed_read_only | allowed_planning_only | needs_pm_review | blocked
Reason: short reason
Citations: 2-5 source files
Next safe action: one action
```
