## stock

processed_reference_candidate
canonical_allowed: false
requires_pm_review: true

StockBalance.quantity = operational source of truth.
StockMovement = audit/explanation log.
Product.stock = legacy/display compatibility.
Dual-write = temporary/staged migration behavior.
Final stock cutover = not approved.

- Read-only reasoning
- Stock audit planning
- Divergence report planning
- PM decision preparation
- Citation-based task-specific retrieval

- Stock cutover
- Dual-write removal
- Product.stock schema/semantics change
- Frontend stock display cutover
- Automatic stock correction
- Migration execution

1. Read-only divergence report reviewed.
2. High-delta products explained or backfill plan prepared.
3. PM approves stock migration timing.
4. Reader audit confirms frontend/backend no longer rely on Product.stock fallback.

SAFE_AS_PROCESSED_REFERENCE_CANDIDATE_ONLY

---

## payment

processed_reference_candidate
canonical_allowed: false
requires_pm_review: true

Financial flow is a critical locked domain.
Money/tax/fee/discount/rounding/DP/refund/correction must go through one auditable, versioned, snapshotted flow.
Subscription and entitlement rules gate access before module permission checks.
Payment/tax/billing changes require PM gate and verification.

1. Financial math should use one calculation engine.
2. Formula changes must be versioned and snapshotted.
3. Historical transactions must not be recalculated from new rules.
4. Tenant tax parameters are inputs; formula logic is system-owned.
5. Subscription status and entitlement gate write access.

- Read-only financial reasoning
- Payment/tax/billing audit planning
- PM decision preparation
- Citation-based task-specific retrieval
- Clean summary as processed reference candidate

- Payment flow implementation change
- Tax/PKP behavior change
- Gateway behavior change
- Billing schema change
- Fee payer migration execution
- Production financial change

1. PM resolves pending payment fee payer model.
2. Any tax/PKP change gets explicit PM/legal/accounting review.
3. Code reality is verified for affected payment/billing paths.
4. No high-risk financial change proceeds without test/verification plan.

SAFE_AS_PROCESSED_REFERENCE_CANDIDATE_ONLY

---

## rbac

processed_reference_candidate
canonical_allowed: false
requires_pm_review: true

Tenant isolation and permission boundaries are critical source-of-truth areas.
Platform, support-mode, owner, admin/staff/cashier contexts must remain separated.
Sidebar visibility is UX only; backend/data-scope enforcement remains authority.
Permission checks must match action, tenant/branch scope, and module boundary.

1. Superadmin without Support Mode must not access tenant operational data.
2. Support Mode is audited tenant context, not platform bypass.
3. Owner/admin/staff/cashier stay inside tenant/branch scope.
4. Page guard, API guard, and data filters must align.
5. Permission semantics cannot be changed automatically.

- Read-only reasoning
- Permission boundary audit
- Tenant isolation validation
- PM decision preparation
- Citation-based task-specific retrieval

- Permission semantics change
- Tenant isolation change
- Role matrix canonicalization
- RBAC auto-fix
- Schema migration
- Production authorization change

1. PM reviews permission matrix and C-014.
2. Any permission rename/change gets explicit PM decision.
3. Code reality is verified for affected routes/services.
4. Security-sensitive changes stay gated.

SAFE_AS_PROCESSED_REFERENCE_CANDIDATE_ONLY

---

## multi_tenant

processed_reference_candidate

Hierarchy: Superadmin (tenantId=null) → Tenant Admin (branchId=null) → User (branch-scoped).
Superadmin: tenantId=null, branchId=null, bypass semua tenant/branch filter, manage tenant lifecycle.
Tenant Admin/Owner: tenantId wajib, branchId=null, bisa akses semua branch dalam tenant.
Regular User: tenantId+branchId wajib, hanya akses data di branch-nya.
Owner may have multiple tenants.
One tenant has one primary vertical focus.
Branch belongs to one tenant and follows tenant vertical.
Context card should appear only when context is ambiguous.
Active transaction/session pages should lock context until completed/cancelled.
Role definition: GLOBAL/shared across tenants. UserRole assignment: scoped per-tenant.

Read-only explanation: allowed_read_only
Context card UX plan: allowed_planning_only
Changing tenant/branch isolation: needs_pm_review or blocked

TENANT_CONCEPT.md
final_decision/TENANT_PLAN_VERTICAL_BOUNDARY_CONTRACT.md
final_decision/STRICT_MODULE_CONTEXT_PERMISSION_UI_BOUNDARY.md
md_validation/clean_summaries/rbac-security-clean-summary.md

- no tenant isolation change
- no branch ownership semantics change
- no support-mode bypass
- no context switching inside active transaction without rule
- no tenantId null for non-superadmin users

---

## pos

processed_reference_candidate

Cashier/POS is operational workspace.
Cashier role should have minimal menu and branch/JWT-locked operational access.
Active transaction/session pages should lock context until completed/cancelled.
POS stock display/cutover is high-risk because Product.stock may still be legacy/display fallback.

Read-only POS/cashier explanation: allowed_read_only
Cashier session audit/plan: allowed_planning_only
Changing cashier session/payment/stock behavior: needs_pm_review

final_decision/STRICT_MODULE_CONTEXT_PERMISSION_UI_BOUNDARY.md
final_agent/project/state/PERMISSION_MATRIX.md
md_validation/clean_summaries/stock-clean-summary.md
md_validation/clean_summaries/payment-financial-clean-summary.md

- no cashier permission expansion without PM
- no payment behavior change
- no POS stock cutover without divergence report
- no active session context switching without rule

---

## restaurant

processed_reference_candidate

Restaurant is a vertical operational flow with table/KDS/order/payment interactions.
Branch context is required for operational pages.
KDS and restaurant modules must respect entitlement, business type, permission, and branch scope.
Recipe/component stock deduction is not automatically enabled unless explicitly implemented/approved.

Read-only restaurant flow explanation: allowed_read_only
Restaurant flow plan/audit: allowed_planning_only
Changing order/payment/stock/accounting behavior: needs_pm_review

final_decision/STRICT_MODULE_CONTEXT_PERMISSION_UI_BOUNDARY.md
final_agent/project/state/PERMISSION_MATRIX.md
final_agent/project/state/billing/ENTITLEMENT_RULES.md
md_validation/clean_summaries/stock-clean-summary.md
md_validation/clean_summaries/payment-financial-clean-summary.md

- no restaurant stock semantics change without PM
- no payment/accounting behavior change
- no KDS/permission scope bypass
- no cross-vertical tenant mixing by default

---

## laundry

processed_reference_candidate

Laundry flow has known doc/code drift.
Conflict matrix C-010 says old docs claim Terima→Proses→Selesai→Bayar, while code pays before complete with 7 statuses.
Do not change code automatically; stale docs need review/update.

Read-only laundry flow explanation: allowed_read_only
Laundry flow doc/audit plan: allowed_planning_only
Changing payment/status/accounting behavior: needs_pm_review

hermes-mapping/mapping/CONFLICT_MATRIX.md
hermes-mapping/mapping/BUG_STATUS_UPDATE.md
final_decision/STRICT_MODULE_CONTEXT_PERMISSION_UI_BOUNDARY.md
md_validation/clean_summaries/payment-financial-clean-summary.md

- no laundry flow code change without PM
- no payment/status semantics change without verification
- no stale doc treated as current truth
- no accounting behavior change

---

## sidebar

processed_reference_candidate

Sidebar visibility is UX, not security.
Every page/module should align L1 sidebar registry, L2 page guard, L3 API guard, and L4 data filter.
Platform modules and owner/tenant modules must stay separated unless support-mode rules apply.

Read-only sidebar/module explanation: allowed_read_only
Sidebar audit plan: allowed_planning_only
Changing permission/module boundary: needs_pm_review

final_decision/STRICT_MODULE_CONTEXT_PERMISSION_UI_BOUNDARY.md
final_decision/PLATFORM_MODULE_BOUNDARY_CONTRACT.md
final_agent/project/state/PERMISSION_MATRIX.md
md_validation/clean_summaries/rbac-security-clean-summary.md

- no sidebar visibility treated as backend security
- no module boundary change without PM
- no support-mode bypass
- no permission/data-scope mismatch accepted as final

---

## owner_package

processed_reference_candidate

Owner can own multiple tenants.
Standard tenant plan/subscription/entitlement remains per tenant.
Owner commercial package can bundle multiple tenant slots, but must not create cross-tenant entitlement accidentally.
Entitlement grant per slot must be explicit and tenant-scoped.

Read-only owner package explanation: allowed_read_only
Package/entitlement plan: allowed_planning_only
Changing billing/entitlement semantics: needs_pm_review

final_decision/OWNER_COMMERCIAL_PACKAGE_CONTRACT.md
final_decision/TENANT_PLAN_VERTICAL_BOUNDARY_CONTRACT.md
final_agent/project/state/billing/ENTITLEMENT_RULES.md
md_validation/clean_summaries/payment-financial-clean-summary.md
md_validation/clean_summaries/rbac-security-clean-summary.md

- no cross-tenant entitlement by default
- no billing schema change without PM
- no owner package auto-tenant creation without approved flow
- no entitlement grant without explicit target scope

---

## notification

processed_reference_candidate

Notification architecture is task-specific.
Event/channel scope must follow PM locks and notification matrix.
Telegram assistant is Hermes PM cockpit, not production notification executor.
Notification runtime integration must remain gated.

Read-only notification explanation: allowed_read_only
Notification matrix plan/audit: allowed_planning_only
Runtime integration/send behavior change: needs_pm_review

final_decision/notification_architecture_review/PM_DECISION_LOCK.md
final_decision/notification_architecture_review/NOTIFICATION_MATRIX_SPREAD.md
final_decision/NOTIFICATION_SERVICE_ARCHITECTURE.md
registry_split/domains/notification.yaml

- no runtime notification send behavior change without PM
- no production channel activation without review
- no token/secret exposure
- no Telegram PM assistant treated as notification runtime
