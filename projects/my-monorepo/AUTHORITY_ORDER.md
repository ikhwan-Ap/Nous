# Authority Order — my-monorepo

Authority order ini menentukan dokumen mana yang lebih dipercaya ketika terjadi konflik.

## Current Authority Order

```txt
1. Explicit PM/Admin decision terbaru
2. final_decision/* locked contracts and decision locks
3. final_agent/project/state/* live state
4. md_mapping/HERMES_CONTEXT.md context loading strategy
5. md_mapping/ACTIVE.md active document list
6. Root foundation docs marked active by mapping
7. docs/* active stabilization contracts
8. agent-audit/module-flow-audit/* active audit/risk docs
9. md_mapping/TIMELINE.md and WHY.md evolution context
10. md_mapping/ARCHIVED.md archived references
11. Legacy snapshots and done task outputs
12. Unverified agent output
```

## High Authority Documents Identified

| Priority | Document/Group | Why |
|---:|---|---|
| 1 | PM/Admin latest explicit decisions | Highest human authority |
| 2 | `final_decision/FINANCIAL_FLOW_CONTRACT.md` | Locked financial contract |
| 2 | `final_decision/PLATFORM_MODULE_BOUNDARY_CONTRACT.md` | Locked platform boundary |
| 2 | `final_decision/TENANT_PLAN_VERTICAL_BOUNDARY_CONTRACT.md` | Locked tenant/plan boundary |
| 2 | `final_decision/OWNER_COMMERCIAL_PACKAGE_CONTRACT.md` | Locked owner package contract |
| 2 | `final_decision/COMMUNICATION_CHANNEL_SCOPE_POLICY.md` | Locked channel scope |
| 2 | `final_decision/STRICT_MODULE_CONTEXT_PERMISSION_UI_BOUNDARY.md` | Pre-prod freeze/boundary |
| 2 | `final_decision/notification_architecture_review/PM_DECISION_LOCK.md` | Notification decision lock |
| 3 | `final_agent/project/state/STATE.md` | Live source of truth according to mapping |
| 3 | `final_agent/project/state/FLOW_ARCHITECTURE.md` | Flow reference |
| 3 | `final_agent/project/state/PERMISSION_MATRIX.md` | Permission matrix |
| 3 | `final_agent/project/state/ENTITLEMENT_RULES.md` | Entitlement rules |
| 4 | `md_mapping/HERMES_CONTEXT.md` | Context loading strategy |
| 5 | `md_mapping/ACTIVE.md` | Active document list |
| 6 | `PONDASI_UTAMA.md`, `TENANT_CONCEPT.md`, `SYSTEM_MAP.md`, `Final.MD` | Foundation docs marked active |

## Lower Authority / Context Only

| Document/Group | Usage |
|---|---|
| `md_mapping/TIMELINE.md` | Evolution context, not direct final authority |
| `md_mapping/WHY.md` | Cause-effect explanation |
| `md_mapping/ARCHIVED.md` | Archive reference and exclusion guide |
| `final_agent/REFERENCE/legacy-snapshot-*` | Historical only |
| `agent/reviewer/experiment/*` | Concluded experiment |
| Done task specs | Historical implementation record |

## Pending PM Decisions From Mapping

These must not be resolved by agent assumption:

```txt
1. Login auto-session
2. Stock migration
3. serviceCharge
4. feeChargedToCustomer
5. TenantPaymentGateway
6. Bundle deduction
7. Auto-JE vs period lock
8. Payment feePayer
```

## Conflict Rule

If documents conflict:

```txt
- final_decision locked contract beats active mapping summary
- live state beats historical archive
- PM latest explicit decision beats all docs
- archived/superseded docs cannot become active without PM decision
- sensitive docs cannot be used in default retrieval until safety reviewed
```

## Hermes Trial Verdict

```txt
AUTHORITY_ORDER_READY_FOR_PHASE_0
```

But not yet ready for Phase 2 canonical state or RAG because safety and per-file metadata are incomplete.
