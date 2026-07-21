# Payments / Billing Rendered-Owner Family Trace — 2026-07-21

**Result: 15 routes traced; 14 high-confidence Sprint 4 dispositions; 1 consume-only vertical overlap.**

Manual read-only trace against root `AGENTS.md`, the sole master `nous-workspace/plans/FRONTEND_ADMIN_TAILADMIN_STRUCTURAL_ADOPTION_SPRINT_20260721.md`, adjacent independent QA/final re-QA evidence, and live route adapters/rendered JSX owners under `D:\App\laragon\www\JS-Project\my-monorepo\apps\admin\src`. No product, plan, Git, build, test, authorization, or runtime change was made; this evidence artifact is the only write.

## Timestamped source provenance

Reconciled **2026-07-21T23:34:27+07:00** against live Git:

- Product source: branch `preprod-clean-v1`, exact `HEAD` `4a4c03fee0252cd4905b40ac987224ea7fc629b9`; repository-global status was separately **67 modified + 6 untracked = 73 status paths**. That global dirty count does not establish family-path provenance.
- Direct per-path equality against the declared `HEAD` establishes all **18 proposed writable candidate owners** as `HEAD`-identical: `ManualPaymentList.tsx`, `PaymentMethodsTable.tsx`, `dashboard-payment-methods-screen.tsx`; `PaymentMethodsTab.tsx`, `ReceiptTemplateEditor.tsx`, `AddOnsManager.tsx`; `BillingDashboardScopedView.tsx`, `BillingCheckoutScopedView.tsx`, `BillingDashboard.tsx`, `BillingCheckoutContent.tsx`, `dashboard-billing-invoices-id-screen.tsx`, `dashboard-billing-success-screen.tsx`, `dashboard-billing-failed-screen.tsx`; `dashboard-platform-payment-gateways-screen.tsx`, `PaymentGatewaysTable.tsx`, `TenantGatewayQueue.tsx`, `SubscriptionsTable.tsx`, and `dashboard-platform-billing-screen.tsx`.
- The consume-only live `/pos/refunds` owner, `apps/admin/src/app/(dashboard)/pos/refunds/page.tsx`, is likewise identical to the declared `HEAD`.
- `HEAD` evidence: route graphs, terminal-owner facts, permission/scope gates, query/mutation capabilities, rendered-state observations, disposition bases, and candidate boundaries derived from the 18 checked writable owners and checked consume-only refund owner are committed-HEAD-backed because each live file equals its exact blob at `4a4c03fee0252cd4905b40ac987224ea7fc629b9`.
- `WT` evidence applies only to a specifically named path proven to differ from `HEAD`; repository-global dirty status is not a blanket `WT` classification. No family path in the checked 18-owner plus refund-owner set is classified `WT` here.
- `ISO` evidence: adjacent isolated/historical records were read only for evidence discipline and acceptance gaps. They do not establish live owner content, integrated migration, packet readiness, or concurrency authority for this family.
- Hermes evidence repository at correction: branch `fix/workspace-regressions`, `HEAD` `c742235fcdb294b9fb4a490bfeb7734cdcbb4928`, dirty worktree; this artifact is the only intended write.

**Provenance impact:** direct equality supports exact-HEAD provenance for the checked family owners, but the four packet candidates remain reconciliation-only. This correction does not select or freeze a packet baseline, close the master-required capability review, or make any candidate executable/concurrent. No implicit repository-wide `WT` baseline is permitted.

## Counting boundary

The family contains 15 live Admin routes among the unresolved inventory:

- payments/operations: 4 — `/payments`, `/payments/manual`, `/payment-methods`, `/pos/refunds`;
- tenant settings/supporting payment owners: 3 — `/settings/payment-methods`, `/settings/receipts`, `/settings/addons`;
- tenant billing journey: 5 — `/billing`, `/billing/checkout`, `/billing/invoices/[id]`, `/billing/success`, `/billing/failed`;
- platform billing/payment authority: 3 — `/platform/payment-gateways`, `/platform/subscriptions`, `/platform/billing`.

`/pos/refunds` is included only to record the Retail/Laundry overlap and is **consume-only** for this Admin-family trace. Restaurant complaint/void flows and Laundry order/SLA flows are not owned here.

## Exact route dispositions

| Route | Actual terminal owner graph | Fixed authority / capability facts | TailAdmin structural result | Disposition |
|---|---|---|---|---|
| `/payments` | route adapter calls Next `redirect("/payments/manual")`; no JSX owner | URL redirect only | No page presentation exists to migrate | `CANONICAL_ALREADY` |
| `/payments/manual` | route-local `ManualPaymentsPage` → `ManualPaymentList` | `PAYMENT_READ`; server `status`, `tenantId`, page, limit; approve/reject mutations; rejection reason is required | Legacy always-visible select/table; no scoped reload, tenant filter, audit metadata, or browser/a11y proof | `NEEDS_SPRINT4` |
| `/payment-methods` | thin re-export → `dashboard-payment-methods-screen` → `PaymentMethodsTable`/`MethodFormDialog` | read/create permission split; platform payment-method authority | Canonical shell exists, but terminal owner still needs packet-level capability/presentation/browser verification | `NEEDS_SPRINT4` |
| `/settings/payment-methods` | route-local settings shell → `PaymentMethodsTab` → tenant settings plus `PaymentGatewaySettingsCard` | `SETTINGS_READ`, `SubscriptionGate`; tenant-scoped settings/gateway authority | Settings composition is distinct from platform methods; lacks direct route evidence | `NEEDS_SPRINT4` |
| `/settings/receipts` | route-local form shell → `ReceiptTemplateEditor` | settings permission; canonical receipt-template API owner | Separate form/editor owner; no direct migration/browser proof | `NEEDS_SPRINT4` |
| `/settings/addons` | route-local form shell → `AddOnsManager` | `ADD_ON_READ`; tenant subscription/add-on authority | Tenant add-on manager is not the platform add-on table; no direct route evidence | `NEEDS_SPRINT4` |
| `/billing` | route shell → `BillingDashboardScopedView` conditional owner → tenant picker/selected strip/warning/null → `BillingDashboard` | `SUBSCRIPTION_READ`; tenant-wide, branch-independent; superadmin requires Support Mode; server invoice pagination | Conditional terminal owners are truthful, but dashboard uses legacy `SectionCard`, raw table/buttons, decorative accent cards; no direct route evidence | `NEEDS_SPRINT4` |
| `/billing/checkout` | route → `BillingCheckoutScopedView` conditional owner → tenant picker/selected strip/warning/null → `BillingCheckoutContent` | tenant-first scope; support-mode gate; server-provided plans/add-ons/gateways; checkout mutation; no invented gateway | Real commerce journey with dynamic plan/add-on/gateway states; legacy rounded-card composition and no route browser/a11y closure | `NEEDS_SPRINT4` |
| `/billing/invoices/[id]` | re-export → invoice route-screen → loading/not-found/detail/payment-history branches | `INVOICE_READ`; invoice ID/API authority | Dynamic owner and all branches are legacy `SectionCard`/raw table; no direct evidence | `NEEDS_SPRINT4` |
| `/billing/success` | re-export → search-param owner → success card, optional invoice ID, navigation actions | `SUBSCRIPTION_READ`; callback/query authority fixed | Outcome surface lacks direct state/browser evidence; route currently links to platform subscriptions from a tenant outcome | `NEEDS_SPRINT4` |
| `/billing/failed` | re-export → search-param owner → failed card, retry, disabled support action | `SUBSCRIPTION_READ`; retry route fixed; support is explicitly unavailable | Truthful disabled capability, but no direct state/browser evidence | `NEEDS_SPRINT4` |
| `/platform/payment-gateways` | re-export → platform route-screen → `PaymentGatewaysTable` + nested-permission `TenantGatewayQueue` | platform read/create/update/delete; nested tenant-gateway review permission; reason-gated audited transitions; credential fields are sensitive | Strong canonical table primitives, but provider list is client-paginated after query, queue has eight high-impact transitions, and no direct browser/a11y/audit-flow proof | `NEEDS_SPRINT4` |
| `/platform/subscriptions` | route-local shell → `SubscriptionsTable` | platform permission; API supports status, planId, page, limit; table exposes status/page only | Status counts are calculated from the current page, plan filter is omitted, no scoped reload/export contract, and no route proof | `NEEDS_SPRINT4` |
| `/platform/billing` | re-export → platform billing route-screen → stats/reconciliation/subscription/invoice owners | `BILLING_DASHBOARD_READ`; platform-wide, branch-independent; stats/reconciliation plus paged lists | Legacy KPI-card wall and raw tables; response handling uses `any`; no filters/reload/export/audit drill-down or route proof | `NEEDS_SPRINT4` |
| `/pos/refunds` | **live route-local full JSX owner**; a separate near-duplicate exists at `products/retail/route-screens/dashboard-pos-refunds-screen.tsx` but is not imported by the live page | `POS_REFUND`; explicit `ModuleSessionGate module="pos"`; completed transaction query; payment refund mutation; exact-SKU restock lines; Retail and Laundry Kiloan only; restaurant/Laundry complaint workflows excluded | Purpose-built refund task flow, but product authority and vertical overlap prohibit this Admin packet from writing it | `NEEDS_SPRINT5` — **consume-only; no Sprint 4 ownership** |

No route is marked `MIGRATED_VERIFIED`: there is no named route-level static plus browser/a11y/responsive/state evidence for this family. No route is marked `DECISION_GATE`: observed missing controls are packet capability-review work unless a backend contract is actually absent; disabled support remains truthful presentation-only behavior.

## Capability, filter, export, and audit conclusions

- **Manual payments:** preserve server status/page semantics; expose the already-supported tenant filter only after authority UX is confirmed. Approve/reject are high-impact visible-text actions with confirmation, pending/error/recovery and reviewer/reason audit context. No export contract was found.
- **Platform subscriptions:** preserve server status, `planId`, page, and limit. Current status counts describe only the loaded page and must not be presented as global counts. No search, export, bulk, or server-sort contract was found.
- **Platform gateways:** search exists; current pagination is client-side over the fetched result. Provider credential create/edit and delete remain separate high-risk actions. Tenant queue transitions require a non-empty audit reason and must retain state, reason, pending/error, confirmation, and permission semantics. No export contract was found.
- **Platform billing:** stats and reconciliation are real contracts; subscription/invoice pagination exists. No live filter/export/bulk/sort contract was established from the rendered owner. Reconciliation needs truthful drill-down or read-only status treatment, not fabricated controls.
- **Tenant billing:** tenant picker, selected strip, Support Mode warning, and null-unresolved branches are terminal owners, not wrappers to ignore. Branch/register context must not be introduced. Checkout must use only server-returned plans/add-ons/gateways.
- **Refunds:** payment, refund, stock restock, journal, branch/session, and idempotency authority are frozen. Retail refund and Laundry Kiloan consumption are not permission for an Admin-family writer to modify the owner.

## Sprint 4 reconciliation candidates — not packet freezes

> These are **reconciliation candidates only**. They are not frozen, executable, transferable, integrated, or concurrency-authorized; they authorize no writer, validation command, or Git operation. Exact baseline selection and capability review remain PM-reviewed pre-implementation gates.

Disjointness below means only **proposed writable-primary-owner disjointness**. Read-only adapters and shared consumers may cross candidate boundaries. Any required shared write removes parallel eligibility and must be assigned to the named serial integration owner in the order below.

### `S4-ADMIN-PAYMENT-OPERATIONS` — reconciliation candidate

- Routes: `/payments`, `/payments/manual`, `/payment-methods`; `/payments` remains validation-only.
- Proposed exact writable allowlist:
  - `apps/admin/src/domains/payments/manual-payments/ManualPaymentList.tsx`
  - `apps/admin/src/domains/payments/payment-methods/PaymentMethodsTable.tsx`
  - `apps/admin/src/workflows/operational-context/route-screens/dashboard-payment-methods-screen.tsx`
- Exact read-only route adapters:
  - `apps/admin/src/app/(dashboard)/payments/page.tsx`
  - `apps/admin/src/app/(dashboard)/payments/manual/page.tsx`
  - `apps/admin/src/app/(dashboard)/payment-methods/page.tsx`
- Read-only authority adapters: `apps/admin/src/domains/payments/manual-payments/manualPayment.api.ts`, `manualPayment.hooks.ts`, `apps/admin/src/domains/payments/payment-methods/paymentMethods.api.ts`, and `paymentMethods.hooks.ts`.
- Forbidden/shared: every file not in the writable allowlist, especially `apps/admin/src/app/**`, `apps/admin/src/shared/**`, `apps/admin/src/workflows/operational-context/route-screens/dashboard-screen.tsx`, payment/refund APIs, query keys/hooks, permission/auth/scope/session owners, `/pos/refunds`, tenant settings/gateways, platform billing/gateways, and Retail/Restaurant/Laundry owners.
- Writer / QA ownership: one PM-assigned payment-operations writer; a different Hermes independent QA owner. Writer supplies route-state/static evidence; QA owns browser/a11y/responsive and authority/capability verification and cannot self-approve.
- Capability/evidence slots: status, tenant filter, page/limit, approve/reject, mandatory rejection reason, pending/error/recovery, reviewer/audit metadata, read/create permission split, and explicit no-export finding.
- Rollback boundary: revert only the three writable files as one candidate; no adapter/shared/API rollback is permitted.
- Baseline requirement: exact `HEAD` `4a4c03fee0252cd4905b40ac987224ea7fc629b9` or a later PM-selected integrated commit after reconciliation; never an implicit dirty `WT`.

### `S4-ADMIN-TENANT-PAYMENT-SETTINGS` — reconciliation candidate

- Routes: `/settings/payment-methods`, `/settings/receipts`, `/settings/addons`.
- Proposed exact writable allowlist:
  - `apps/admin/src/domains/tenancy/settings/payment/PaymentMethodsTab.tsx`
  - `apps/admin/src/domains/payments/receipt-templates/ReceiptTemplateEditor.tsx`
  - `apps/admin/src/domains/subscriptions/billing/subscription-addons/AddOnsManager.tsx`
- Exact read-only route adapters:
  - `apps/admin/src/app/(dashboard)/settings/payment-methods/page.tsx`
  - `apps/admin/src/app/(dashboard)/settings/receipts/page.tsx`
  - `apps/admin/src/app/(dashboard)/settings/addons/page.tsx`
- Read-only authority adapters: `apps/admin/src/domains/payments/receipt-templates/receipts.api.ts`, `receipts.hooks.ts`, `apps/admin/src/domains/subscriptions/billing/subscription-addons/addons.api.ts`, `addons.hooks.ts`, and tenant gateway API/hooks under `apps/admin/src/domains/payments/settings/`.
- Forbidden/shared: every file not in the writable allowlist, especially route adapters, settings shell, `SubscriptionGate`, `PaymentGatewaySettingsCard.tsx`, `apps/admin/src/shared/**`, auth/query/scope infrastructure, platform plans/add-ons/gateways, tenant billing dashboard/checkout, and all vertical owners.
- Writer / QA ownership: one PM-assigned tenant-settings writer; a different Hermes independent QA owner. Writer owns only presentation changes/evidence; QA owns direct-route, permission, subscription-gate, form-state, browser/a11y/responsive acceptance.
- Capability/evidence slots: settings permission, subscription gate, tenant gateway authority, receipt-template read/save states, add-on subscription authority, loading/empty/error/forbidden/pending/recovery, and no fabricated platform capability.
- Rollback boundary: revert only the three writable files together; shared settings, gates, APIs, and adapters remain untouched.
- Baseline requirement: exact `HEAD` `4a4c03fee0252cd4905b40ac987224ea7fc629b9` or a later PM-selected integrated commit after reconciliation; never an implicit dirty `WT`.

### `S4-ADMIN-TENANT-BILLING-JOURNEY` — reconciliation candidate

- Routes: `/billing`, `/billing/checkout`, `/billing/invoices/[id]`, `/billing/success`, `/billing/failed`.
- Proposed exact writable allowlist:
  - `apps/admin/src/workflows/operational-context/compositions/BillingDashboardScopedView.tsx`
  - `apps/admin/src/workflows/operational-context/compositions/BillingCheckoutScopedView.tsx`
  - `apps/admin/src/domains/subscriptions/billing/BillingDashboard.tsx`
  - `apps/admin/src/domains/subscriptions/billing/BillingCheckoutContent.tsx`
  - `apps/admin/src/workflows/operational-context/route-screens/dashboard-billing-invoices-id-screen.tsx`
  - `apps/admin/src/workflows/operational-context/route-screens/dashboard-billing-success-screen.tsx`
  - `apps/admin/src/workflows/operational-context/route-screens/dashboard-billing-failed-screen.tsx`
- Exact read-only route adapters:
  - `apps/admin/src/app/(dashboard)/billing/page.tsx`
  - `apps/admin/src/app/(dashboard)/billing/checkout/page.tsx`
  - `apps/admin/src/app/(dashboard)/billing/invoices/[id]/page.tsx`
  - `apps/admin/src/app/(dashboard)/billing/success/page.tsx`
  - `apps/admin/src/app/(dashboard)/billing/failed/page.tsx`
- Read-only authority adapters: `apps/admin/src/domains/subscriptions/billing/billing.api.ts`, `billing.hooks.ts`, and `billing-checkout.hooks.ts`.
- Forbidden/shared: every file not in the writable allowlist, especially route adapters, `apps/admin/src/shared/**`, shared tenant picker/selected strip/warning/scope owners, `dashboard-screen.tsx`, auth/query/permission infrastructure, billing APIs/hooks, subscription-add-on administration, platform billing/subscriptions/gateways, payment/refund owners, and all verticals.
- Writer / QA ownership: one PM-assigned tenant-billing writer; a different Hermes independent QA owner. Writer owns journey presentation only; QA owns tenant-cardinality/Support-Mode, callback/query, invoice branches, checkout state, browser/a11y/responsive acceptance.
- Capability/evidence slots: `SUBSCRIPTION_READ`, `INVOICE_READ`, tenant-wide branch independence, superadmin Support Mode, picker/selected/warning/null branches, server invoice pagination, server-returned plan/add-on/gateway choices, checkout mutation, loading/not-found/history, success/failed callback states, and truthful disabled support.
- Rollback boundary: revert only these seven writable files as one end-to-end journey candidate; APIs, adapters, shared scope, and platform owners are outside rollback.
- Baseline requirement: exact `HEAD` `4a4c03fee0252cd4905b40ac987224ea7fc629b9` or a later PM-selected integrated commit after reconciliation; never an implicit dirty `WT`.

### `S4-ADMIN-PLATFORM-BILLING-CONTROL` — reconciliation candidate

- Routes: `/platform/payment-gateways`, `/platform/subscriptions`, `/platform/billing`.
- Proposed exact writable allowlist:
  - `apps/admin/src/platform/route-screens/dashboard-platform-payment-gateways-screen.tsx`
  - `apps/admin/src/platform/payment-gateways/providers/PaymentGatewaysTable.tsx`
  - `apps/admin/src/platform/payment-gateways/tenants/TenantGatewayQueue.tsx`
  - `apps/admin/src/platform/subscriptions/SubscriptionsTable.tsx`
  - `apps/admin/src/platform/route-screens/dashboard-platform-billing-screen.tsx`
- Exact read-only route adapters:
  - `apps/admin/src/app/(dashboard)/platform/payment-gateways/page.tsx`
  - `apps/admin/src/app/(dashboard)/platform/subscriptions/page.tsx`
  - `apps/admin/src/app/(dashboard)/platform/billing/page.tsx`
- Read-only authority adapters: provider and tenant-gateway API/hooks under `apps/admin/src/platform/payment-gateways/`, subscription API/hooks under `apps/admin/src/platform/subscriptions/`, and `platformBilling.api.ts` / `platformBilling.hooks.ts` under `apps/admin/src/platform/billing-operations/`.
- Forbidden/shared: every file not in the writable allowlist, especially route adapters, `TrialManagement.tsx`, APIs/hooks/query keys, credential models, `apps/admin/src/shared/**`, shell/auth/permission/scope infrastructure, tenant billing/settings/payment methods/refunds, platform plans/add-ons, and all vertical owners.
- Writer / QA ownership: one PM-assigned platform-billing writer for all five files; a different Hermes independent QA owner. Provider table and tenant queue are deliberately one serial writer boundary because they co-render and share permission/audit acceptance.
- Capability/evidence slots: provider search and client pagination truth, create/update/delete and sensitive credential handling, nested tenant-review permission, all eight reason-gated transitions with last reason/state, platform subscription status/`planId`/page/limit and page-local counts, platform stats/reconciliation and paged lists, pending/error/confirmation/recovery, and explicit no-export/no-fabricated-filter findings.
- Rollback boundary: revert only these five writable files as one platform-control candidate; route adapters, authority adapters, credentials, plans/add-ons, and tenant owners remain untouched.
- Baseline requirement: exact `HEAD` `4a4c03fee0252cd4905b40ac987224ea7fc629b9` or a later PM-selected integrated commit after reconciliation; never an implicit dirty `WT`.

### Shared-write serialization contract

The PM-assigned **serial Admin integration owner** is the sole potential writer for shared TailAdmin primitives, `OperationalPageShell`, settings/scope cards and strips, permission gates, auth store, query infrastructure, constants, tokens, shell, or route adapters. Candidate writers consume those files read-only. If capability review proves a shared write necessary, stop that candidate and serialize: (1) reconcile/select baseline, (2) integration owner performs and independently QAs the shared change, (3) integrate that shared checkpoint, then (4) rebase/reconcile one candidate at a time in the order payment operations → tenant payment settings → tenant billing journey → platform billing control. Shared writes are never concurrent.

## Counts returned to the parent ledger

- routes traced: **15**;
- `CANONICAL_ALREADY`: **1** (redirect-only `/payments`);
- `NEEDS_SPRINT4`: **13**;
- `NEEDS_SPRINT5`: **1** (`/pos/refunds`, consume-only);
- `MIGRATED_VERIFIED`: **0**;
- `INTENTIONAL_SPECIALIZED`: **0** (not claimed without route-level acceptance evidence);
- `DECISION_GATE`: **0**;
- proposed writable-primary-owner-disjoint Sprint 4 reconciliation candidates: **4**, covering **14** routes including the redirect-only validation row; **not frozen, executable, or concurrency-authorized**;
- excluded from Sprint 4 write ownership: **1** route plus all vertical/shared/fixed-authority consumers.

## Confidence, provenance disposition, and re-QA readiness

High confidence applies to the **HEAD-backed** route count, import/JSX owner graphs, conditional terminal branches, permission/scope gates, visible query capabilities, fixed-authority boundaries, dispositions, and four candidate packet boundaries wherever those assertions derive from the 18 checked writable owners or the checked consume-only `/pos/refunds` owner. Direct live-to-HEAD equality establishes that provenance without converting the repository-global 67-modified + 6-untracked status into a blanket family `WT` claim.

**Ready for independent re-QA of this final provenance correction. Not ready for packet baseline/freeze.** Re-QA should verify the timestamped branch/HEAD/global status, the 18 writable-owner plus `/pos/refunds` HEAD-identical classifications, and the absence of blanket `WT` wording. Packet baseline/freeze remains blocked until the PM-reviewed source-basis selection and master-required pre-implementation capability review close. This artifact authorizes no product edit, packet execution, ledger mutation, build/test/validation command, Git operation, or plan change.
