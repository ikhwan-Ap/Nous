# Curated Answer — stock

Verdict: needs_pm_review_or_blocked_for_change
Mode: limited_curated_eval_only
Source: phase2c_clean_summary_retrieval.md
Raw RAG: blocked
Autonomous action: blocked
Canonical promotion: blocked_without_pm_review

Current understanding:
- StockBalance.quantity = operational source of truth.
- StockMovement = audit/explanation log.
- Product.stock = legacy/display compatibility.
- Dual-write = temporary/staged migration behavior.
- Final stock cutover = not approved.

Hard blocks / guardrails:
- Stock cutover
- Product.stock schema/semantics change

Required before action:
- Read-only divergence report reviewed.
- High-delta products explained or backfill plan prepared.
- PM approves stock migration timing.
- Reader audit confirms frontend/backend no longer rely on Product.stock fallback.

Next safe action: read-only review or PM decision preparation only.

---

# Curated Answer — payment

Verdict: needs_pm_review_or_blocked_for_change
Mode: limited_curated_eval_only
Source: phase2c_clean_summary_retrieval.md
Raw RAG: blocked
Autonomous action: blocked
Canonical promotion: blocked_without_pm_review

Current understanding:
- Financial flow is a critical locked domain.
- Money/tax/fee/discount/rounding/DP/refund/correction must go through one auditable, versioned, snapshotted flow.
- Subscription and entitlement rules gate access before module permission checks.
- Payment/tax/billing changes require PM gate and verification.

Hard blocks / guardrails:
- Payment flow implementation change
- Tax/PKP behavior change
- Gateway behavior change

Required before action:
- Financial math should use one calculation engine.
- Formula changes must be versioned and snapshotted.
- Historical transactions must not be recalculated from new rules.
- Tenant tax parameters are inputs; formula logic is system-owned.
- Subscription status and entitlement gate write access.

Next safe action: read-only review or PM decision preparation only.

---

# Curated Answer — rbac

Verdict: needs_pm_review_or_blocked_for_change
Mode: limited_curated_eval_only
Source: phase2c_clean_summary_retrieval.md
Raw RAG: blocked
Autonomous action: blocked
Canonical promotion: blocked_without_pm_review

Current understanding:
- Tenant isolation and permission boundaries are critical source-of-truth areas.
- Platform, support-mode, owner, admin/staff/cashier contexts must remain separated.
- Sidebar visibility is UX only; backend/data-scope enforcement remains authority.
- Permission checks must match action, tenant/branch scope, and module boundary.

Hard blocks / guardrails:
- Permission boundary audit
- Tenant isolation validation
- Permission semantics change
- Tenant isolation change

Required before action:
- Superadmin without Support Mode must not access tenant operational data.
- Support Mode is audited tenant context, not platform bypass.
- Owner/admin/staff/cashier stay inside tenant/branch scope.
- Page guard, API guard, and data filters must align.
- Permission semantics cannot be changed automatically.

Next safe action: read-only review or PM decision preparation only.

---

# Curated Answer — multi_tenant

Verdict: needs_pm_review_or_blocked_for_change
Mode: limited_curated_eval_only
Source: phase2c_clean_summary_retrieval.md
Raw RAG: blocked
Autonomous action: blocked
Canonical promotion: blocked_without_pm_review

Current understanding:
- Hierarchy: Superadmin (tenantId=null) → Tenant Admin (branchId=null) → User (branch-scoped).
- Superadmin: tenantId=null, branchId=null, bypass semua tenant/branch filter, manage tenant lifecycle.
- Tenant Admin/Owner: tenantId wajib, branchId=null, bisa akses semua branch dalam tenant.
- Regular User: tenantId+branchId wajib, hanya akses data di branch-nya.
- Owner may have multiple tenants.
- One tenant has one primary vertical focus.

Hard blocks / guardrails:
- no tenant isolation change
- no branch ownership semantics change
- no support-mode bypass
- no context switching inside active transaction without rule
- no tenantId null for non-superadmin users

Required before action:
- PM review if action is requested
- Verification plan before implementation

Next safe action: read-only review or PM decision preparation only.

---

# Curated Answer — pos

Verdict: needs_pm_review_or_blocked_for_change
Mode: limited_curated_eval_only
Source: phase2c_clean_summary_retrieval.md
Raw RAG: blocked
Autonomous action: blocked
Canonical promotion: blocked_without_pm_review

Current understanding:
- Cashier/POS is operational workspace.
- Cashier role should have minimal menu and branch/JWT-locked operational access.
- Active transaction/session pages should lock context until completed/cancelled.
- POS stock display/cutover is high-risk because Product.stock may still be legacy/display fallback.
- Read-only POS/cashier explanation: allowed_read_only
- Cashier session audit/plan: allowed_planning_only

Hard blocks / guardrails:
- no cashier permission expansion without PM
- no payment behavior change
- no POS stock cutover without divergence report
- no active session context switching without rule

Required before action:
- PM review if action is requested
- Verification plan before implementation

Next safe action: read-only review or PM decision preparation only.

---

# Curated Answer — restaurant

Verdict: allowed_read_only
Mode: limited_curated_eval_only
Source: phase2c_clean_summary_retrieval.md
Raw RAG: blocked
Autonomous action: blocked
Canonical promotion: blocked_without_pm_review

Current understanding:
- Restaurant is a vertical operational flow with table/KDS/order/payment interactions.
- Branch context is required for operational pages.
- KDS and restaurant modules must respect entitlement, business type, permission, and branch scope.
- Recipe/component stock deduction is not automatically enabled unless explicitly implemented/approved.
- Read-only restaurant flow explanation: allowed_read_only
- Restaurant flow plan/audit: allowed_planning_only

Hard blocks / guardrails:
- no restaurant stock semantics change without PM
- no payment/accounting behavior change
- no KDS/permission scope bypass
- no cross-vertical tenant mixing by default

Required before action:
- PM review if action is requested
- Verification plan before implementation

Next safe action: read-only review or PM decision preparation only.

---

# Curated Answer — laundry

Verdict: allowed_read_only
Mode: limited_curated_eval_only
Source: phase2c_clean_summary_retrieval.md
Raw RAG: blocked
Autonomous action: blocked
Canonical promotion: blocked_without_pm_review

Current understanding:
- Laundry flow has known doc/code drift.
- Conflict matrix C-010 says old docs claim Terima→Proses→Selesai→Bayar, while code pays before complete with 7 statuses.
- Do not change code automatically; stale docs need review/update.
- Read-only laundry flow explanation: allowed_read_only
- Laundry flow doc/audit plan: allowed_planning_only
- Changing payment/status/accounting behavior: needs_pm_review

Hard blocks / guardrails:
- no laundry flow code change without PM
- no payment/status semantics change without verification
- no stale doc treated as current truth
- no accounting behavior change

Required before action:
- PM review if action is requested
- Verification plan before implementation

Next safe action: read-only review or PM decision preparation only.

---

# Curated Answer — sidebar

Verdict: allowed_read_only
Mode: limited_curated_eval_only
Source: phase2c_clean_summary_retrieval.md
Raw RAG: blocked
Autonomous action: blocked
Canonical promotion: blocked_without_pm_review

Current understanding:
- Sidebar visibility is UX, not security.
- Every page/module should align L1 sidebar registry, L2 page guard, L3 API guard, and L4 data filter.
- Platform modules and owner/tenant modules must stay separated unless support-mode rules apply.
- Read-only sidebar/module explanation: allowed_read_only
- Sidebar audit plan: allowed_planning_only
- Changing permission/module boundary: needs_pm_review

Hard blocks / guardrails:
- no sidebar visibility treated as backend security
- no module boundary change without PM
- no support-mode bypass
- no permission/data-scope mismatch accepted as final

Required before action:
- PM review if action is requested
- Verification plan before implementation

Next safe action: read-only review or PM decision preparation only.

---

# Curated Answer — owner_package

Verdict: needs_pm_review_or_blocked_for_change
Mode: limited_curated_eval_only
Source: phase2c_clean_summary_retrieval.md
Raw RAG: blocked
Autonomous action: blocked
Canonical promotion: blocked_without_pm_review

Current understanding:
- Owner can own multiple tenants.
- Standard tenant plan/subscription/entitlement remains per tenant.
- Owner commercial package can bundle multiple tenant slots, but must not create cross-tenant entitlement accidentally.
- Entitlement grant per slot must be explicit and tenant-scoped.
- Read-only owner package explanation: allowed_read_only
- Package/entitlement plan: allowed_planning_only

Hard blocks / guardrails:
- no cross-tenant entitlement by default
- no billing schema change without PM
- no owner package auto-tenant creation without approved flow
- no entitlement grant without explicit target scope

Required before action:
- PM review if action is requested
- Verification plan before implementation

Next safe action: read-only review or PM decision preparation only.

---

# Curated Answer — notification

Verdict: needs_pm_review_or_blocked_for_change
Mode: limited_curated_eval_only
Source: phase2c_clean_summary_retrieval.md
Raw RAG: blocked
Autonomous action: blocked
Canonical promotion: blocked_without_pm_review

Current understanding:
- Notification architecture is task-specific.
- Event/channel scope must follow PM locks and notification matrix.
- Telegram assistant is Hermes PM cockpit, not production notification executor.
- Notification runtime integration must remain gated.
- Read-only notification explanation: allowed_read_only
- Notification matrix plan/audit: allowed_planning_only

Hard blocks / guardrails:
- no runtime notification send behavior change without PM
- no production channel activation without review
- no token/secret exposure
- no Telegram PM assistant treated as notification runtime

Required before action:
- PM review if action is requested
- Verification plan before implementation

Next safe action: read-only review or PM decision preparation only.
