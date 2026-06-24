# Payment / Financial / Billing Brief

## Status

```txt
processed_reference_candidate
```

## Verdict Rules

```txt
Read-only financial explanation: allowed_read_only
Payment/tax/billing plan: allowed_planning_only
Payment/tax/gateway/billing implementation: needs_pm_review or blocked
```

## Current Understanding

```txt
Financial flow is critical and locked.
Money/tax/fee/discount/rounding/DP/refund/correction should use one auditable, versioned, snapshotted flow.
Subscription and entitlement gates affect access before module permissions.
Fee payer behavior remains pending.
```

## Citations

```txt
md_validation/clean_summaries/payment-financial-clean-summary.md
final_decision/FINANCIAL_FLOW_CONTRACT.md
final_agent/project/state/billing/SUBSCRIPTION_CONTRACT.md
final_agent/project/state/billing/ENTITLEMENT_RULES.md
hermes-mapping/mapping/DECISION_LOG_ADR.md
PM_DECISION_QUEUE.md
```

## Hard Blocks

```txt
- no payment flow change
- no tax/PKP behavior change
- no gateway behavior change
- no billing schema change
- no fee payer migration without PM
```
