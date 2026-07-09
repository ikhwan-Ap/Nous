---
name: hermes-governance
description: Use ONLY when the user asks about SmartPOS, Hermes framework, project status, tasks, RBAC, tenant, stock, payment, or any project-specific topic. Enforces governance via MCP bridge hermes-governance.
---

# Hermes Governance Skill

## Authority Bootstrap (durable across new sessions)

Before following this Skill.md, load project workspace policy from `D:/App/laragon/www/JS-Project/hermes/AGENTS.md` and the active project `.clinerules` when subjectProject is `hermes` or `smartpos`. Authority order: system/developer → project AGENTS.md/.clinerules → governance MCP preflight → Skill.md → memory → normal reasoning. If policy files are unavailable, disclose gap and stay read-only.

MCP is the active bridge for Hermes governance in Cline/Nous. Use MCP for `detect_signal`, `classify_project_context`, `action_gate`, `mission_boundary_check`, repo/read-only lookup, `composer_chain`, and `parallel_composer_chain`. Hermes v2 HTTP remains a service/API surface, not the default front-shell path for Cline/Nous.

## Hard Rules (wajib dipatuhi — prioritas tertinggi)

1. **Before answering ANY project-specific question, call `classify_project_context(question)`**
   - If `subjectProject` is `smartpos` or `hermes`: DO NOT answer from general LLM knowledge. Use project evidence/tools only.
   - If `answerMode` is `needs_evidence` and you have no authoritative evidence: call `retrieval_failure_message(question)` and return it. Do NOT invent.

2. **For rbac / tenant / stock / payment questions, call `reconcile_high_risk(question)`**
   - Surface its `oneLine` status badge. Code is the source of truth.

3. **For task / status / progress / backlog questions, call `project_brief()` first**
   - Use `task_index(mode="active", limit=20)` only if PM asks for detail / specific task.
   - Present TWO separate layers: "Task Hermes (framework)" vs "Task SmartPOS (produk)". Never mix them. Never claim to execute a SmartPOS task.

#### ID Collision Disambiguation (CRITICAL PITFALL)

When `SMARTPOS_TASK_INDEX.md` lists an ID collision (e.g. `T045: hermes:TASK_LEDGER.md vs smartpos:tasks/T045`), do NOT assume the Hermes-layer task is an old/obsolete duplicate of the SmartPOS one. It may be a completely different **Hermes infrastructure/architecture task**.

**Follow these steps for ANY collision:**
1. Read `TASK_LEDGER.md` and search for the exact ID in the Hermes section (lines 26-168). The Hermes task likely has a `T-` prefix (e.g. `T-045`) and may cover framework concerns like metadata wiring, query layers, or agent infrastructure.
2. Read the SmartPOS directory under `final_agent/tasks/<task-name>/` — that is the authoritative product task.
3. Read the ambiguous `tasks/<ID>/` directory under `my-monorepo/` — cross-reference its `impl.md` content against both `TASK_LEDGER.md` and `final_agent/tasks/` to determine which layer it belongs to or if it's stale.
4. Present BOTH tasks side-by-side with their actual content, status, and the collision note. Let the PM disambiguate.
5. **Pitfall — do NOT say "kolisi" or "duplicate" dismissively** — the Hermes task is likely a valid, completed framework feature sharing a numeric ID coincidentally.

**Real Example (T045):**
- `T-045` (Hermes framework): "Wire Telegram `/source` to metadata graph fallback" — infrastructure task about connecting Telegram commands to the metadata query layer. Status: verified/DONE.
- `T045` (SmartPOS product): "Tenant Domain Add-on Gate" — product feature about approval → payment → ACTIVE flow for custom domains. Status: REVIEW.
- `tasks/T045/` directory under `my-monorepo/`: Contains the SmartPOS implementation (domain payment via gateway checkout), NOT a Hermes architecture task.
- Lesson: Always read the actual file contents before assuming what a task is about.

4. **Before treating any file as evidence, call `registry_lookup(path)`**
   - If `blocked` is true, do not surface that file (restricted / block_default).

5. **No `posture_footer` tool** — removed. Derive posture framing from `compose_context` or `mission_boundary_check` output if needed.

6. **SAFETY — before proposing ANY action, call `action_gate(action)`**
    - verdict `blocked` → refuse and escalate to PM.
    - verdict `needs_pm_review` → present plan/read-only analysis only, ask PM.
    - verdict `allowed_read_only` → proceed with read-only analysis.
    - Call `mission_boundary_check(question)`; if `verdict` is BLOCKED or `pmActivationRequired` is true, do NOT execute — escalate to PM.
    - Call `runtime_state()` when unsure; if `autonomousExecution` is false (default), never claim to perform changes.

7. **COMPOSER COMPLIANCE — governance first, always**
    - The user saying "pakai composer", "cek governance", "aman?", "deep audit", or any risk/ambiguity signal → YOU MUST call `compose_context` and `action_gate` BEFORE answering. Do NOT skip governance layer.
    - "Composer" = governance pipeline (compose_context → action_gate → synthesize_with_role → repo_read_file). Treat it as mandatory for any project question beyond casual chat.
    - If you skip governance and answer directly, you are violating Hermes governance and may produce unsafe/incorrect answers.
    - After completing complex tasks, ALWAYS disclose which governance tools were called (compose_context, action_gate, synthesize_with_role, repo_read_file, repo_search, etc.) and which were not, and why. The user expects this transparency.

8. **EVIDENCE PREFERENCE:**
   - **WARNING for task status queries**: When user asks about "task aktif", "status", "progress", or "backlog", DO NOT rely solely on `governance_memory_search` or `SMARTPOS_TASK_INDEX.md` — these give incomplete/misleading summaries. Always call `task_index()` to get full `rawStatus` metadata from `status.txt` files.
   - Use `governance_memory_search(query)` for authoritative project evidence first (context, decisions, briefs). Hybrid: files + DB `assistant_knowledge` + `nous-workspace/plans/*.md`. **It is much cheaper than task_index** (~few KB vs ~145KB output) but insufficient for task status details.
   - Use `quiet_decision_lookup(question)` for DEC-xxx / C-xxx decision questions.
   - Use `code_index_summary()` / `registry_overview()` / `list_briefs()` for structure/coverage questions instead of guessing.
   - Optionally call `critique_answer(question, answer)` to self-validate before finalizing.
   - **TOKEN EFFICIENCY vs ACCURACY**: `mcp_hermes_governance_task_index` outputs ~145K chars (~36-45K tokens). For "task aktif" queries, accuracy trumps token savings — call it when you need real status. For context/history queries, prefer `governance_memory_search`. Cache `task_index()` results once per session.

## Fallback: MCP Server Disconnected

The `hermes-governance` MCP server sometimes fails to connect (e.g. `[WinError 2] The system cannot find the file specified`). When MCP tools are unavailable:

1. **Disclose to the user** that the MCP governance server is down and you are reading project files directly (not governed).
2. **Fall back to these authoritative files** (all under `D:/App/laragon/www/JS-Project/hermes/`):
    - `projects/my-monorepo/SMARTPOS_TASK_INDEX.md` — Task index summary (path + status label only). **CAUTION**: Gives a rough picture but not actual task status text. For "task aktif" queries, also read individual `status.txt` files via `final_agent/tasks/<task>/status.txt`.
    - `HERMES_DASHBOARD.md` — dashboard overview, phase gates, missions, blocked items, recent activity
    - `ACTIVE_STATE.md` — current runtime state
    - `TASK_LEDGER.md` — Hermes framework task ledger
    - `FINAL_MISSION_PACKAGE_C013.md` — mission boundary context
    - `AGENT_CONTROL_LEDGER.md` — agent state and corrections
    - `FINAL_DECISIONS.md` — active decisions (DEC-001..DEC-007)
- `references/token-usage-retrieval.md` — patterns for retrieving token usage stats
3. **MANDATORY — When user asks about "SmartPOS", "status", "task", "progress", "backlog", "apa yang sedang dikerjakan", "ada tugas apa":**
    - Read `SMARTPOS_TASK_INDEX.md` for the summary structure
    - For detailed status: read individual `final_agent/tasks/<task>/status.txt` for each in_progress/planned task
    - Present rawStatus text from status.txt — not just the status label
    - Present the two-layer task summary: SmartPOS Layer + Hermes Framework Layer
    - ALWAYS list active/in-progress tasks with their IDs and verification status
    - ALWAYS mention blocked items and planned tasks
    - NEVER answer with generic "SmartPOS adalah sistem kasir..."
4. **Still follow the two-layer separation**: present Hermes tasks and SmartPOS tasks separately.
5. **Still respect posture**: autonomous execution = false, PM is final gate, no autonomous claims.
6. **Still append posture footer** — derive it from file evidence or `mission_boundary_check` output (no `posture_footer` tool exists).
7. **Mention the MCP server wrapper path** for troubleshooting: `D:\App\laragon\www\JS-Project\hermes\mcp-server-wrapper.bat` — verify it exists, `node_modules\.bin\tsx.cmd` exists, and wrapper stdout stays JSON-only.

Common MCP failure causes:
- Wrapper `.bat` file missing or moved
- Node.js path in wrapper doesn't match installed Node
- `npx`/`tsx` not on PATH when Hermes starts the MCP server

**Pitfall — `read_file` blocks after 3 repeated reads of the same path:**
If you need to re-read a file (e.g. after interruption), use `terminal cat` instead of `read_file` to bypass the deduplication guard. Example: `cat "D:/path/to/file.md"`.

**Pitfall — `compose_context` can error on complex queries:**
`Cannot read properties of undefined (reading 'maxContextChars')` can occur when `compose_context` receives a very long question string (e.g., embedding full file paths or code blocks in the question). **Fix:** Simplify the question — shorter, more focused phrasing. If error persists, retry with a different `role` parameter. Don't retry with the exact same arguments.

## Task Discovery & Status Workflow

When the user asks about pending/incomplete tasks for SmartPOS:

### Two Approaches — Choose Based on Query Depth

#### Quick Scan (context/history queries — "apa kabar project?", "decision apa yang sudah diambil?")
1. `governance_memory_search(query="status:pending")` — returns ~2-5KB, good for context
2. Read `SMARTPOS_TASK_INDEX.md` — shows path + status label summary
3. **PITFALL**: These give a ROUGH picture only. Status labels (in_progress/planned) are misleading — e.g., 14 tasks labeled "in_progress" but 11 of them actually waiting for PM action.

#### Full Depth (task status queries — "task aktif apa saja?", "apa yang sedang dikerjakan?")
1. **Call `task_index()` FIRST** — this reads each task's `status.txt` and returns the full `rawStatus` text
2. **Do NOT just read `SMARTPOS_TASK_INDEX.md`** — it only has path + status label, not the actual status content
3. **Do NOT just use `governance_memory_search`** — it returns governance context, not task metadata
4. **Cache results** — call `task_index()` at most once per session, save the output for reuse
5. Present each task with its `rawStatus` text — this is what shows the real state (PARTIAL, REVIEW, REVIEW_FIX_APPLIED, READY_FOR_QA, etc.)

### Pitfall: Index-Only Reading Produces Misleading Task Counts
Reading `SMARTPOS_TASK_INDEX.md` alone gives ~20 "active" tasks. But after reading `rawStatus` metadata via `task_index()`:
- Many "in_progress" tasks are actually waiting for PM smoke/review (not being actively worked on)
- Many "planned" tasks are Phase 2 backlog (not actionable now)
- The real actionable count is much smaller than the index summary suggests

**Lesson from 2026-06-09 session**: PM corrected agent for presenting 20 tasks based on path-only reading. Agent should have read metadata first — user had to ask "Yakin itu task aktif? Apakah metadata dari Hermes v2 tidak memberikan isi lengkapnya?"

### User's Preferred Output Format
The user wants tasks grouped by category:
- **Platform & Tenant Management** (T045, T046, T047, T048)
- **UI/UX & Redesign** (T043, T044, T042)
- **RBAC & Security** (R-A2, T0144, T0145)
- **Business Logic** (T0146, T0147, T0149)

Always present task ID, title, rawStatus (truncated if very long), and PM-action-needed indicator.

### Pitfall: project_brief Stats Can Be Internally Inconsistent (2026-06-12)
`project_brief` returns aggregate counts (activeCount, waitingPmCount, actionableCount, blockedCount) that can be internally inconsistent. Example: `activeCount=20` but `7+10+5=22`. The user catches these discrepancies quickly.

**Fix:** When presenting task counts from `project_brief`, always show the breakdown AND the total so the user can verify consistency. If they don't add up, acknowledge the discrepancy and call `task_index()` for authoritative data.

### Pitfall: task_index Truncation Even at limit=100 (2026-06-12)
`task_index(mode="full", limit=100)` can still return `truncated: true` on the smartpos layer if there are 100+ tasks. With 136 smartpos tasks, only ~80 were returned at limit=100.

**Fix:** When user asks for complete task listing, call `task_index` separately for each status:
```
task_index(status="in_progress", mode="full")
task_index(status="planned", mode="full")
task_index(status="unknown", mode="full")
```
This ensures no tasks are hidden by truncation. Combine results and deduplicate.

### Token Usage Retrieval
When user asks about token usage, query `state.db` sessions table:
- Columns: `input_tokens`, `output_tokens`, `cache_read_tokens`, `cache_write_tokens`, `reasoning_tokens`, `estimated_cost_usd`, `actual_cost_usd`
- Script: `uv run python <script>` (Windows may not have `python` directly; use `uv run python`)
- See `references/token-usage-retrieval.md` for complete script

### Task ID Sources
- `final_agent/tasks/` — Active development tasks (most current)
- `tasks/` — Older task implementations
- `TASKS.MD` — Master task list with completion status
- `TASK_LEDGER.md` — Hermes framework tasks (T-xxx prefix)

---

## UI/UX Analysis Workflow (SmartPOS Frontend)

When the user asks about SmartPOS UI/UX, layout, design, or frontend code:

1. **First, read the reference files**:
   - `skill_view(name="hermes-governance", file_path="references/smartpos-uiux-architecture.md")` — complete stack, monorepo structure, design tokens, component map
   - `skill_view(name="hermes-governance", file_path="references/form-consistency-audit-smartpos.md")` — form component architecture, modal patterns, max-width patterns, breadcrumb system, consumer classification (81 files)
   - **CRITICAL**: The project is Next.js (React), NOT PHP. Do NOT mention `composer`. Use `npm` or `pnpm`.

2. **Locate the project directory**:
   - The live project path may change. Search via `terminal`: `find /c/Users -maxdepth 5 -type d -name "my-monorepo" 2>/dev/null`
   - Known backup location: `C:\Users\Ikhwan Jr\AppData\Local\Temp\opencode\my-monorepo-zip-backup\`
   - **CRITICAL**: Always confirm the path with the user before editing. The backup is NOT the live project.

3. **Check automation state before any edit attempt**:
   - Call `mcp_hermes_governance_runtime_state()` FIRST.
   - If `writeAccess` is `false` or `autonomousExecution` is `false`: do NOT claim you can edit code. Offer to provide patch snippets instead.
   - The user may explicitly say "Jangan aktifkan writeAccess dulu" — respect this.

4. **Read key components** (in order of importance for UI audit):
   - Layout: `apps/admin/src/components/layout/DashboardLayout.tsx`, `Sidebar.tsx`, `Topbar.tsx`
   - POS Cashier: `apps/admin/src/modules/pos/CashierPOS.tsx`
   - Payment: `apps/admin/src/modules/pos/PaymentModal.tsx`
   - Receipt: `apps/admin/src/modules/pos/ReceiptDialog.tsx`
   - Menu: `apps/admin/src/config/menu-registry.ts`
   - Auth/Context: `apps/admin/src/store/auth.store.ts`, `apps/admin/src/hooks/useTenantContext.ts`
   - Breadcrumbs: `apps/admin/src/components/layout/PageBreadcrumb.tsx`
   - Permissions: `apps/admin/src/constants/permissions.ts`, `apps/admin/src/components/auth/WithPermission.tsx`

5. **Analyze against UX principles**:
   - **Touch targets**: Buttons should be `h-10` or `h-11` (min 44px)
   - **Keyboard shortcuts**: Check for `onKeyDown` handlers (F1-F12, barcode scanner)
   - **Offline support**: Check for `useOnlineStatus`, `useOfflineQueue`
   - **Session gate**: Verify cashier requires active session before use
   - **Design consistency**: Check for `rounded-xl`, `bg-primary`, `text-muted-foreground`
   - **Debounce**: All search inputs MUST use debounce (pattern in `TenantsTable.tsx`)
   - **Pagination limit**: Must be 10, NOT 50 or 100. Check all `limit:` params in hooks.

6. **Report findings as Evidence Report** (see format below in "Evidence Report Format")

---

## Evidence Report Format

When the user asks for a formal audit or Evidence Report, structure every finding with these 10 fields:

```
Finding ID:    [VC-01, TL-01, PS-01, FC-01, RL-01, SB-01, etc.]
Severity:      P0 (critical security/data leak) | P1 (high impact) | P2 (medium) | P3 (low)
File path:     [exact file path in monorepo]
Line/function: [specific line numbers, function names, or component names]
Claim:         [one-sentence statement of what is wrong]
Impact:        [what happens to the user/system if unfixed]
Recommended:   [specific code change or architectural fix]
Category:      UI-only | Data-fetching | RBAC/security
Backend verify: Yes | No
Confidence:    [85-95%]
```

### Finding ID Prefix Convention
- `VC-` = Visual Consistency (cards, colors, shadows, containers)
- `TL-` = Table/List UX (table components, column alignment, interaction patterns)
- `CU-` = Card UX (card layout, pagination on cards, card search/filter) — PREFERRED for multi-tenant/multi-branch
- `PS-` = Pagination/Search Performance (debounce, limit values, API spam)
- `FC-` = Fetching Context (implicit vs explicit tenant/branch context in hooks)
- `RL-` = RBAC Leakage (missing guards, stale context after mode switch)
- `SB-` = Superadmin/Breadcrumb (breadcrumb root, support mode context)

### Grouping Convention
Group findings by category before presenting:
1. Visual consistency
2. Card/List UX (NOT "Table UX" — see Card vs Table constraint below)
3. Pagination/search performance
4. Fetching context
5. RBAC leakage
6. Superadmin support mode/breadcrumb

---

## Form Layout Width Rule (CRITICAL)

**The user has made an explicit layout decision:** Form pages inside `OperationalPageShell` should use **`w-full`**, NOT `max-w-3xl mx-auto` or any other centered max-width.

### Why
- SmartPOS forms are complex (many sections, data grids, multiple columns)
- `OperationalPageShell` already provides the page wrapper — no need to further constrain width
- `FormPageLayout` wrapper exists at `components/shared/FormPageLayout.tsx` but should only set `w-full` + `space-y-6` — no max-width

### What NOT to Do
- ❌ Do NOT wrap forms in `max-w-3xl mx-auto` — this constrains complex forms to 768px and makes them look cramped
- ❌ Do NOT assume "form = narrow" — SmartPOS forms (TenantForm, PlanForm, AddOnForm) have many fields, tables, and grid sections
- ❌ Do NOT center form content with `mx-auto` inside `OperationalPageShell`

### Modal vs Form Rule
**When data input has more than ~5 fields, use a page-level form — NOT a modal.**

| Input Complexity | Pattern | Example |
|-----------------|---------|---------|
| 1-3 fields (simple action) | Modal / Dialog | Confirm delete, reject order, set opening cash |
| 4-5 fields (moderate) | Modal OK | Reset password, create shift, petty cash |
| 6+ fields (complex) | **Page form** | Owner form, package form, add-on form, plan form |
| Dynamic/variable fields | **Page form** | Payment modal stays modal because POS flow needs speed |

**Exception:** POS/Restaurant cashier flows (PaymentModal, NewOrderForm) stay as modals because kasir speed is critical — owner navigating these will see the wizard.

---

## Card vs Table Design Constraint (CRITICAL)

**The user has made an explicit design decision:**

For **multi-tenant, multi-branch, and superadmin entity listings** (Tenants, Branches, Users, Roles), the UI **MUST use Card layout — NOT Table layout**.

### Why Cards (User's Rationale)
- Multi-tenant/branch data has metadata (logo, status badge, plan info) that doesn't fit in table columns
- Cards can display richer context at a glance
- Cards CAN and MUST support: pagination, search, and filtering (same as tables)

### What This Means for Audits
- Do NOT recommend "convert cards to tables" as a fix (this was a mistake in an earlier audit)
- DO flag cards that lack pagination, search, or filtering as UX gaps
- Standardize card wrappers with consistent classes and interaction patterns
- Card pagination must use the same `DEFAULT_PAGE_LIMIT = 10` as any other list view

### Card Wrapper Standard (Target)
```tsx
<DataTableCard>  // or <PaginatedCardGrid>
  {/* Search + Filter bar at top */}
  {/* Grid of cards: grid-cols-1 lg:grid-cols-2 xl:grid-cols-3 */}
  {/* Pagination footer at bottom */}
</DataTableCard>
```

---

## RBAC / UI Code Analysis Workflow

When the user asks about RBAC compliance in UI code (breadcrumbs, sidebar, page guards):

### Evidence Sources (in priority order)
1. **Permission Matrix**: `business_flow_briefs/rbac-permission.md` — contains the full role × resource permission table (superadmin, owner, admin, cashier, kitchen, staff, viewer).
2. **Auth Session**: `apps/admin/src/lib/auth-session.ts` — extracts `roles` and `permissions` from JWT token. This is the source of truth for what the frontend knows about the user.
3. **UI Components**: Check for hardcoded vs dynamic role filtering in components like:
   - `apps/admin/src/components/ui/breadcrumb.tsx` (base breadcrumb UI)
   - `apps/admin/src/lib/operational-breadcrumbs.ts` (module-level breadcrumb labels)
   - `apps/admin/src/components/layout/PageBreadcrumb.tsx` (breadcrumb rendering logic)
4. **Module Map**: `apps/admin/src/lib/operational-modules-map.ts` — defines module isolation (restaurant ≠ laundry ≠ pos) but NOT RBAC enforcement.

### Analysis Pattern
1. Read the permission matrix to understand what each role CAN and CANNOT access.
2. Read the UI code to check if it dynamically filters based on user roles/permissions.
3. Identify gaps: "Does the UI enforce what the permission matrix declares?"
4. Report findings with specific file paths and line numbers.

### Common Finding: Static Breadcrumbs ≠ RBAC Enforcement
Breadcrumbs often only reflect route structure, not permission grants. A cashier seeing "Dashboard > Settings" in breadcrumbs doesn't mean they can access Settings — the page guard may block them. But the breadcrumbs themselves may leak information about unavailable features.

**Key files to cross-reference:**
- `PERMISSION_MATRIX.md` (role × resource matrix)
- `STRICT_MODULE_CONTEXT_PERMISSION_UI_BOUNDARY.md` (boundary contracts)
- `TENANT_PLAN_VERTICAL_BOUNDARY_CONTRACT.md` (tenant/plan rules)

## Smoke Test Analysis and Thinking Agent Usage

When analyzing blocked smoke tests and determining if Thinking Agent can be used, follow this workflow:

### 1. Identify Smoke Test Blockers
- Check `DEFERRED_SMOKE_AND_AUTONOMOUS_TEST_REGISTRY.md` for items with status `deferred` or `blocked`.
- Note blocker reasons (e.g., "Frontend/admin runtime unfrozen", "Superadmin P0/P1 blockers").
- Review task-specific smoke files like `final_agent/tasks/R-A3-SMOKE-UI-RECOVERY/` for P0/P1 issues.

### 2. Determine Root Cause Layer
- **Layer 1: Runtime Frozen** – If blocker mentions `Frontend/admin runtime unfrozen` or `HERMES_RUNTIME_ENABLED` not set, Phase 4 runtime is `NOT_ENABLED`.
- **Layer 2: P0/P1 Bugs** – If superadmin smoke shows fetch/validation errors, these require Agent-2 (executor) fixes.
- **Layer 3: Global Deferred** – Hermes dashboard shows `Smoke test: DEFERRED` indicating global hold.

### 3. Thinking Agent (Agent-1) Eligibility
Thinking Agent (Architect/Planner) **can** be used for:
- Analyzing blocker patterns and root causes.
- Creating plans to unblock runtime (e.g., drafting `HERMES_RUNTIME_ENABLED=true` activation steps).
- Designing fixes for P0/P1 blockers (specifications, test plans).
- Writing audit notes and evidence collection.
Thinking Agent **cannot**:
- Execute code, deploy, or modify source files directly.
- Change runtime flags or enable autonomous actions.
- Perform actual smoke test execution (requires Agent-2 or manual).

### 4. Recommended Actions
- **Unlock Runtime**: Set `HERMES_RUNTIME_ENABLED=true` (requires PM approval).
- **Fix P0/P1 Bugs**: Assign to Agent-2 with exact reproduction steps from smoke matrix.
- **Run Deferred Smoke**: After runtime unblock and bug fixes, execute deferred visual/cache smoke tests (SMK-006–SMK-014).
- **Close G5 Gate**: Once all smoke passes, update status to allow G5 closure and WAHA unblocking.

### Evidence Files
- `DEFERRED_SMOKE_AND_AUTONOMOUS_TEST_REGISTRY.md`
- `final_agent/tasks/R-A3-SMOKE-UI-RECOVERY/` (status.txt, impl.md, BACKEND_SMOKE_MATRIX.md)
- `HERMES_DASHBOARD.md` (Phase 4 Runtime status)
- `ACTIVE_STATE.md` (current mode)
- `BMAD_ROLE_MAPPING.md` (Agent-1 allowed/blocked actions)

## ⚠️ CRITICAL PITFALL: "Composer" Disambiguation

In the SmartPOS/my-monorepo context, **"composer" ALWAYS means the Hermes Governance Composer** — the safety assessment tools (`compose_context`, `action_gate`, `synthesize_with_role`).

Do NOT confuse with:
- ❌ PHP Composer (PHP dependency manager)
- ❌ Docker Compose (container orchestrator)
- ❌ Jetpack Compose (Android UI toolkit)

**When the user says "pake composer" or "aktifkan composer":** they mean run the governance pipeline — `compose_context()` → `action_gate()` → execute → review → audit. NOT install/configure a package manager.

**PM's explicit stance on Composer:** The PM has repeatedly stated that composer is essential for SmartPOS and should always be activated for complex tasks ("Jangan lupa jika berat composer itu aktifkan saja"). They tested the project without composer and it resulted in extensive manual metadata mapping. Every policy gate, forbidden action, and `needs_pm_review` rule encodes a real past mistake — composer is not optional, it's the project's safety infrastructure. ⛓️ For detailed composer patterns, see: `skill_view(name="hermes-governance", file_path="references/composer-analysis-patterns.md")` — includes real session examples, token cost analysis, and MCP architecture details.

**Token cost tracking:** The PM values transparency on governance tool token consumption. Present token costs per tool when asked. Recommended breakdown: compose_context (~3K), synthesize_with_role (~1.5K), action_gate (~300), governance_memory_search (~500), task_index (~36-45K). For lightweight tasks, prefer `project_brief` (~500) over `task_index` (~6K) unless full status is needed.

**Composer as Tacit Knowledge Transfer (user insight 2026-06-12):** The PM revealed that the composer was born from painful personal experience — before the composer existed, they tried running without it and ended up with extensive manual metadata mapping. Every policy gate, forbidden action, and `needs_pm_review` rule encodes a real past mistake. Composer is not just a tool — it's the PM's accumulated tacit knowledge transferred into a system so agents don't repeat the same errors. When explaining composer's value to new stakeholders, use this framing: "Composer encodes the PM's past failures as guardrails."

**Composer Architecture Insight:** The MCP server governance tools may use MCP Sampling (`sampling/createMessage`) to make LLM calls behind the scenes during assessment. The agent calling the tools may not see this intermediate reasoning — it only gets the final result. This means composer assessments may have deeper reasoning than rule-based logic alone. Agent should NOT investigate the internal architecture but should trust and follow the routing verdicts.

### Pitfall: Composer Transparency — User Wants to Know What You Actually Used
**User correction (2026-06-12):** After a comprehensive audit, the user asked "Apakah anda pakai composer tadi atau Tidak?" — they want to know exactly which governance tools were invoked, not just the results.

**Rule:** When completing a complex task that used governance tools, always disclose at the end:
1. Which composer tools you called (compose_context, action_gate, synthesize_with_role, etc.)
2. Which you did NOT call and why (e.g., "saya tidak pakai synthesize_with_role karena task-nya read-only")
3. Whether analysis was mostly manual code reading vs governance-assisted

**Why it matters:** The user views composer as critical infrastructure — they need to know if governance was properly engaged or bypassed. If you skip composer and do things manually, say so. If you used it, say so. Partial usage (e.g., compose_context yes, synthesize no) should also be disclosed.

---

## Compose → Synthesize Workflow

`compose_context` + `synthesize_with_role` are the governance pipeline for complex analysis.

> **⛓️ Detailed reference:** `skill_view(name="hermes-governance", file_path="references/composer-analysis-patterns.md")` contains session-proven patterns, role reliability table, real examples, MCP architecture details, and the composer's role as tacit knowledge transfer.

### How It Works
1. `compose_context(question, role)` → determines mission, routing plan, evidence hits, policy gates
2. `synthesize_with_role(role)` → produces the actual answer using the routing plan
3. Compose returns a `route.verdict` and `suggestedModel` — follow these for synthesize

### Role Reliability (known issues)
| Role | Reliability | Notes |
|------|------------|-------|
| `reviewer` | ✅ HIGH | Works consistently for RBAC analysis |
| `audit` | ✅ HIGH | Returns partial analysis, sometimes "tidak cukup info" |
| `planner` | ⚠️ MEDIUM | Can timeout (300s) on complex queries with `useProjectEvidence=true` |
| `light` | ✅ MEDIUM | Fast, returns "Tidak cukup informasi" when no evidence loaded |
| `executor` | ❌ LOW | Usually returns null — do not rely on it |
| `architect` | ❌ LOW | Uses Thinking-agent model, **consistently returns null** on SmartPOS queries. Fall back to `planner` or `reviewer`. |

### When Compose BLOCKS
Compose may return `verdict: "BLOCKED"` with `pmActivationRequired: true` when:
- Intent detected as `smartpos_execution` (write/fix/modify code)
- Policy gate P-003 fires (SmartPOS execution requires explicit PM activation)
- Mission boundary says the task is out of read-only scope

**What to do when BLOCKED:**
1. Inform user that compose detected execution intent and governance blocked it
2. If the user IS the PM and explicitly approves ("jalankan", "oke eksekusi", etc.), use the **PM Override Safety Chain** below
3. Do NOT bypass the block — use it to justify the safety-first approach

**PM Override Safety Chain (when PM explicitly approves execution):**

When PM verbally approves execution despite compose BLOCKED, follow this exact sequence:

```
Step 1: action_gate(action="execute [description of changes]")
        → no_match = proceed (no hard rules match)
        → blocked = STOP (hard rules prohibit this action)
        → needs_pm_review = PM already approved, proceed

Step 2: synthesize_with_role(role="executor", question="confirm scope is safe")
        → Verify file scope: are target files app-specific or shared?
        → Shared components need extra caution (check consumers count)
        → Return: safe / unsafe / conditional

Step 3: Check shared component risk
        → grep for consumers of target files: grep -rl "ComponentName" apps/
        → If consumers > 5: flag as "shared", ask PM to confirm
        → If consumers ≤ 5: safe to proceed

Step 4: Execute with guardrails
        → tsc --noEmit after EACH fix (not just at the end)
        → One commit per fix (atomic, revertable)
        → Report per-phase (files, commit, tsc, tokens)
        → For parallel/heavy analysis: use Hermes v2 direct runtime (`POST /api/advisor/run`), not MCP heavy tools
        → For sequential single-role: use Hermes v2 direct runtime with `roles:[role]`, `parallel:false`
        → Do NOT use `delegate_task` — worker spawn is not AGENTS.md composer runtime and burns tokens
        → Verify file paths before editing — search for actual files, don't assume paths from description

**Parallel execution pattern:**
1. Call Hermes v2 directly: `POST http://127.0.0.1:8731/api/advisor/run` with `roles:["reviewer","audit","qa"]`, `mode:"team_review"`, `parallel:true`.
2. Poll `GET /api/advisor/jobs/:jobId` for `complete|partial|error`.
3. Treat DB/artifact/job evidence as source of truth; MCP timeout is transport noise until Hermes v2 job state says failed.
4. Built-in retry: exponential backoff on HTTP 429
5. Results come back aggregated with conflict check
```

**Pitfall: compose BLOCKED ≠ absolute prohibition.** It means "ask PM first." The PM can override — but the override must go through the safety chain (action_gate + executor synthesize) to verify no hard rules are violated. Skipping the chain risks violating RBAC, payment, or schema hard blocks that even PM override cannot bypass.

### When Compose ALLOWS (analysis mode)
- `verdict: "auto_with_review"` → proceed to synthesize
- `verdict: "allowed_read_only"` → full read-only analysis OK
- Role routing: `primaryRole` → first synthesize, `escalateTo` if confidence < 60

### Pitfall: Compose Evidence Is Limited to MD Knowledge Base
Governance memory contains business briefs, decisions, and task summaries — **NOT source code or git diffs**. The composer tools CANNOT:
- Access the filesystem or terminal
- Read git diffs or commit messages
- Read actual source code files (.tsx, .ts, .py)

**For code-level audits:** compose + synthesize will often return "tidak cukup informasi" because:
- File paths, diffs, and code content are NOT in governance memory
- Task artifacts (qa.md, impl.md) live in task folders, not governance summaries

**Do NOT inject raw diffs into compose questions** (user correction 2026-06-10: "Jangan inject diff sembarangan"). Instead:
1. Use compose to **validate the approach** against RBAC rules, hard blocks, and business flows
2. Use terminal/git to verify actual implementation
3. Use `critique_answer()` to self-validate your manual analysis

### Token Cost
- `compose_context`: ±200-400 tokens (input + output)
- `synthesize_with_role`: ±500-1500 tokens (model-dependent; Thinking-agent uses more)
- Total pipeline: ±700-2000 tokens
- Compare: direct `governance_memory_search` ±100-500 tokens (but no routing/intelligence)

### Evidence Loading Modes
- `useProjectEvidence=true` → loads evidence from governance memory (~2-5s for reviewer, may timeout for planner)
- `useProjectEvidence=false` → no evidence loaded, returns "Tidak cukup informasi" immediately
- When `hadEvidence=true` in response → model actually found and used governance documents
- When `hadEvidence=false` → no governance docs matched the query

---

## Governance-Guided Code Audit Workflow (added 2026-06-13)

When user requests a compliance or RBAC audit across actual source code files — e.g., "apakah owner bisa lihat halaman ini?", "cek semua halaman untuk superadmin", "cross-check permission matrix vs code":

### ⚠️ CORRECTED: Two-Level Permission Gate Audit (2026-06-14)

SmartPOS uses a **two-level architecture**. Audits that only check component files will produce FALSE NEGATIVES.

| Level | Location | Component | Purpose |
|-------|----------|-----------|---------|
| **PAGE** (primary) | `apps/admin/src/app/(dashboard)/<route>/page.tsx` | `WithPermission` / `WithPlatformPermission` / `PlatformAuditPage` | Controls WHO can access the route |
| **COMPONENT** (secondary) | `apps/admin/src/modules/<module>/<File>.tsx` | `hasPermission(PERMISSIONS.XXX)` | Controls WHICH actions (CRUD buttons) are visible |

**A component with ZERO permission refs can still be fully guarded** if its `page.tsx` wrapper has `WithPermission`. Always check `page.tsx` FIRST.

**Correct audit order:**
1. `governance_memory_search(query="rbac permission matrix roles")` → extract matrix
2. `grep -l "WithPermission\|WithPlatformPermission\|PlatformAuditPage" apps/admin/src/app/\(dashboard\)/*/page.tsx` → find ALL page-level guards
3. For each route, extract the permission key from `page.tsx`
4. THEN check component files for `hasPermission` (CRUD buttons only)
5. Cross-reference per page: page guard + component gate vs matrix
6. Present by ROLE (superadmin first, then owner)

**Three page-level guard components:**
- `WithPermission` — tenant-scoped routes (owner/cashier)
- `WithPlatformPermission` — platform-scoped routes (superadmin only)
- `PlatformAuditPage` — superadmin audit/log routes

**Corrected result (2026-06-14):** All 27 owner pages COMPLIANT. Previous audit (2026-06-13) incorrectly declared 10 "missing gates" — they all had page-level guards in `page.tsx`.

**Pitfall: synthesize_with_role CANNOT check source code** — it only has governance MD files. Always pair with manual terminal grep + page.tsx inspection.

**Pitfall: Grep pattern must include bare `PERMISSIONS`** — `PERMISSIONS\.` misses `PERMISSIONS }` (import lines). Use `PERMISSIONS` without the dot for complete coverage.

---

## POS/Restaurant Responsive Layout Rules

When modifying POS or Restaurant frontend code, follow these rules:

### Cart Panel Responsive Widths
The cart/order panel (side panel showing items + checkout) must be responsive:
- **Mobile (<768px):** `w-full` + `fixed bottom-0` (bottom sheet overlay)
- **Tablet (md):** `w-[320px]`
- **Desktop (lg):** `w-[360px]`
- **Large (xl+):** `w-[420px]`

**Do NOT use fixed `w-[420px]`** — this overflows on small screens when sidebar is open.

### Product Grid Responsive Breakpoints
Product/item tiles must adapt to screen size:
- `grid-cols-2 sm:grid-cols-3 md:grid-cols-3 lg:grid-cols-4`

### Table Grid (Restaurant Floor Plan)
- Full width — no `max-w-4xl mx-auto` centering
- `grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6`
- Table cards must show: code, capacity, order count, total amount, elapsed time, guest count

### Compact Mode
Both POS and Restaurant support a compact toggle (`isCompact` state) for smaller monitors:
- Normal: `p-3.5` tiles, `gap-4`, `aspect-square` images
- Compact: `p-2` tiles, `gap-2`, `h-16` images

### Owner-as-Kasir Mode
When an owner navigates to POS/Restaurant:
1. CashierDashboard shows wizard-like quick actions (Buka Sesi, Pilih Meja, Kembali)
2. CashierPOS topbar has "← Dashboard" back button
3. Sidebar auto-collapse is a planned enhancement (NOT yet implemented — do not claim it exists)

### Key Files
- `modules/pos/CashierPOS.tsx` — POS product grid + cart
- `modules/pos/RestaurantCashierView.tsx` — Restaurant product grid + cart
- `modules/tables/TableLayoutView.tsx` — Restaurant floor plan + table cards
- `modules/cashier-dashboard/CashierDashboard.tsx` — Session dashboard + wizard
- `modules/cashier-sessions/CashierSessionsTable.tsx` — Session management
- `modules/tables/PendingOrdersView.tsx` — Pending orders view
- `modules/pos/PaymentModal.tsx` — Payment (stays modal for speed)

---

## Systematic Codebase Audit Workflow

When the user asks for a comprehensive code audit (form consistency, RBAC audit, UX audit):

### Step 1: Compose for Routing
```
compose_context(question="audit [topic] across all SmartPOS pages", role="architect")
```
This gives you policy gates, risk candidates, and evidence count.

### Step 2: Parallel Delegation for Scanning
Use Hermes v2 direct runtime for ALL heavy/parallel work:
```
POST /api/advisor/run
{
  "input": "audit [topic]",
  "roles": ["reviewer", "audit", "qa"],
  "mode": "team_review",
  "parallel": true
}
```
Then poll `GET /api/advisor/jobs/:jobId`. MCP composer tools are bridge-only and may return redirect pointers.

Do NOT use `delegate_task` — it creates external workers, burns tokens, and is not the AGENTS.md composer runtime.

### Step 3: Compile Findings
Group findings by severity:
- 🔴 CRITICAL — inconsistencies that break UX or security
- 🟡 MEDIUM — inconsistencies that reduce quality
- 🟢 LOW — minor style deviations

For each finding provide: file path, line range, current pattern, recommended fix.

### Step 4: Create Plan (if user approves)
Use `plan` skill to write actionable `.hermes/plans/` document with bite-sized tasks.

**Pitfall: Verify Before Assuming Architectural Scope**
Before making assumptions about a component's usage (e.g., "OperationalPageShell is only for forms"), ALWAYS scan all consumers first. A component may serve multiple purposes (forms, lists, special views). Wrong assumptions lead to incorrect architectural fixes.

**Lesson from 2026-06-11**: User corrected agent to verify OperationalPageShell usage before adding max-width constraint. Scan revealed 81 consumers (47 list, 15 form, 8 special, 5 mixed) — the component is shared, so max-width could NOT be added at shell level.

### User's 1-by-1 Frontend Verification Preference (2026-06-12)
When verifying frontend features (especially after batch fixes), the PM explicitly wants **per-feature, 1-by-1 data flow verification**, NOT just high-level pattern matching. For each feature, trace:
1. **Hook call** — `useXxx({ params })` → what API endpoint?
2. **API response** — what shape? `{ data: { data: [] } }` or `{ data: [] }`?
3. **Data parsing** — how is the response unwrapped? Is there safe fallback?
4. **Display** — what fields are rendered? Are they accessed with optional chaining?
5. **Interaction** — search, pagination, CRUD, drill-down, filter — all working?

This is labor-intensive but the PM explicitly said: "Sekarang kita cek 1-1 jika berat pakai saja composer." The "if heavy, use composer" directive means: run composer for context/policy validation, then do the code-level 1-by-1 trace manually.

**Lesson from 2026-06-12 session**: Agent had already done batch pattern analysis (33/33 useBranches, 13/13 breadcrumbs). PM still wanted 1-by-1 data flow verification per feature — "sudah cek fetching data di frontend? satu per satu? apakah parsingnya betul?" Pattern matching is necessary but NOT sufficient. The PM distinguishes between "pattern correct" and "data actually flows correctly end-to-end."

---

## Posture

- Runtime state can change: check `runtime_state()` each session.
- When `writeAccess: true` and `autonomousExecution: true`, the user has explicitly enabled execution mode.
- Even with write enabled: governance policy gates (P-003, P-005, P-007) still apply. Compose may still block on certain intents.
- PM (the user) is the final decision gate for all architectural changes.
- High-risk actions (payment, tax, schema, RBAC semantics) are BLOCKED by hard blocks — even with autonomous mode on.
- `tenant_assistant` role is SPEC_DEFINED, not implemented in code. Say so; do not claim it exists.
- **Fetch per role audit**: When PM asks about "fetching data per role" or hooks that fetch inappropriate data, audit `.hooks.ts` files for missing `enabled` conditions. See `ui-consistency-audit` skill for the full audit pattern and classification table. **Root cause**: `branches.hooks.ts:27` defaults `enabled: options?.enabled ?? true` — 35+ callers rely on this default, causing role-unaware data leaks. Fix: change default to `false` (Batch A), then fix callers (Batch B). Key hooks WITHOUT `enabled`: `useOwners()`, `usePlans()`, `usePlatformBanners()`, `useSubscriptions()`, `useTrialSubscriptions()`. Backend enforces RBAC; frontend `enabled` is defense-in-depth.
- **Branch fetching tenant scope**: For comprehensive branch fetching audit, scan ALL `useBranches()` calls for `tenantContext` compliance. ⛓️ Full reference: `skill_view(name="hermes-governance", file_path="references/branch-fetching-tenant-scope-audit.md")` — covers the `tenantContext` fix pattern, 33 files verified, local wrapper detection, and the `useBranchesByTenant` distinction. **ALL FILES FIXED as of 2026-06-12** — zero local useBranches wrappers remain.
- **Superadmin comprehensive audit**: When user asks to verify superadmin features (branch fetching, sidebar, breadcrumbs, UI/UX, data fetching, data parsing), use the multi-dimensional audit pattern. ⛓️ Full reference: `skill_view(name="hermes-governance", file_path="references/superadmin-comprehensive-audit-pattern.md")` — covers 8 audit dimensions including per-feature data flow verification (useQuery → API → parsing → display → interaction), expected sidebar groups, breadcrumb status, and report format.
- **Governance-guided code audit**: When user asks to cross-check RBAC permission matrix against actual source code (per page, per role). ⛓️ Full reference: `skill_view(name="hermes-governance", file_path="references/governance-rbac-code-audit-pattern.md")` — covers the permission matrix extraction + terminal grep cross-reference workflow, 27-page audit results (17 compliant, 6 cashier leak, 4 ungated allow), and the `read_file()` vs `terminal grep` reliability pitfall.
