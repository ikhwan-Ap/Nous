---
name: smartpos-task-queries
description: Query and present SmartPOS project task status — tool selection, token budgeting, and presentation format. Covers project_brief vs task_index tradeoffs, user presentation preferences, and category grouping.
triggers:
  - user asks about task status, progress, or backlog for SmartPOS
  - user asks "apa yang sedang dikerjakan", "lihat task", "task aktif", "task selesai"
  - user asks for breakdown, list, or summary of tasks
  - user asks about token cost of governance queries
  - user asks "apakah commit X sudah RBAC" or wants to cross-check commits against RBAC compliance
  - user asks for detail/explanation of a specific task ID (e.g. "R-A2 apa isinya", "T0142 jelaskan")
---

# SmartPOS Task Queries

## Tool Selection Guide

| Scenario | Tool | Mode | Est. Tokens | When to use |
|---|---|---|---|---|
| Quick status check | `project_brief` | default | ±500 | "lihat task aktif", "apa statusnya" |
| Full list (all tasks) | `task_index` | `mode=full` | ±5,000-6,000 | "list semua task", "breakdown lengkap" |
| Filtered list | `task_index` | `mode=full` + `status=X` | ±2,000-6,000 | "task yang sudah selesai", "task blocked" |
| Summary counts only | `task_index` | `mode=summary` | ±200 | "berapa task total" |
| Active tasks only | `task_index` | `mode=active` | ±1,000 | "task yang sedang dikerjakan" |

**Rule of thumb**: Always start with `project_brief` for status checks. Only escalate to `task_index(full)` when user explicitly wants detailed listing.

### Token Costs (measured from real sessions)

- `project_brief(limit=10)`: ~500 token output
- `task_index(mode=full, limit=50)`: ~3,000-4,000 token output
- `task_index(mode=full, limit=100)`: ~5,500-6,000 token output
- Max limit is 100 per call. For >100 tasks, need multiple calls (no offset param available).

### Always tell the user the token cost

When presenting task data, always include an estimate of how many tokens the query consumed. User explicitly values this transparency.

## Presentation Format Rules

### CRITICAL: When user asks for "breakdown" — list EVERY code

**Do NOT** just give category summaries with counts. User explicitly corrected this:
> "breakdownnya per kodenya juga jangan cuman seperti itu saya ingin list lengkapnya"

When user says "breakdown", provide:
1. Every single task ID listed individually
2. Title/description next to each code
3. Grouped by category prefix
4. Token cost of the query

### Category Grouping Convention

Always group SmartPOS tasks by these prefixes:
- **A2-MVP** — MVP milestone tasks
- **T-CL** — Cloud/Plan architecture
- **T-IMM** — Immediate/urgent tasks
- **T-P2** — Platform Phase 2 (tenant management, admin features)
- **T-P3** — Platform Phase 3 (compliance, integrations)
- **T0xx-Core** — Core infrastructure, POS, stock, payment
- **T0xx-Recovery** — Recovery/hotfix tasks (T0140+)
- **R-A*** — Architecture recovery tasks
- **T0xx** (with descriptive slug) — Feature-specific tasks

### Status Indicators

Use these consistently:
- ✅ Completed / DONE
- 🔄 In Progress
- 📋 Planned
- ⏳ Waiting PM Review
- 🚫 Blocked
- ❌ Cancelled

## Workflow: Presenting Task Status

### Step 1: Quick check
```
project_brief(limit=10)
```
Present stats + top tasks. Only escalate if user wants more.

### Step 2: Full breakdown (if requested)
```
task_index(mode=full, status=completed, limit=100)
task_index(mode=full, status=in_progress, limit=100)
```
Present ALL codes grouped by category. Include token cost.

### Step 3: If >100 tasks
Note truncation. Offer to fetch remaining with additional calls or filtered queries.

## Specific Task Deep-Dive

When user asks about a SPECIFIC task by ID (e.g. "R-A2 apa isinya", "jelaskan T0142"), follow this pattern:

1. **Search task_index with `q` filter**: `task_index(mode=active, q="R-A2")` — narrows output to matching task
2. **Search governance_memory_search**: `governance_memory_search(query="<task-id> <title keywords>")` — gets curated context, decisions, briefs
3. **Read rawStatus in full** — rawStatus field contains the actual work log (bugs fixed, sections completed, blockers). Parse and present it structured, not verbatim.
4. **Map parent-child relationships** — umbrella tasks (R-A*) contain child tasks. Present the hierarchy:

```
R-A2 (umbrella)
├── Section A: Bug recovery
├── Section B: RBAC matrix
├── Section C: Fetch-by-ID audit
└── T0142: Permission hierarchy (child)
```

Known parent-child relationships:
- **R-A2** (Platform RBAC Data Recovery) → umbrella for RBAC hardening, includes T0142 as child
- **R-A3** (Smoke/UI Recovery) → umbrella for UI smoke testing
- **T0141** (Platform Settings Scope) → splits into Agent-2 (functional/RBAC/API) + Agent-3 (smoke/UI)

### Pitfall: User may mistype task IDs
User typed "R-A42" when they meant "R-A2". Always check for close matches and ask for confirmation if exact match not found. If close match exists, present both and let user confirm.

## Cross-Checking Commits vs RBAC Compliance

When user asks "apakah commit X sudah RBAC" or similar:

1. **Get the commit list**: `git log --oneline -N` and `git diff --stat HEAD~N..HEAD`
2. **Search for RBAC-related patterns in the diff**:
   ```
   git diff <range> -- '*.tsx' '*.ts' | grep -i -E "guard|permission|rbac|role|auth|canAccess|useAccess|WithPermission|WithPlatformPermission"
   ```
3. **Classify each commit** into one of:
   - ✅ **RBAC touch**: Added/modified guards, permissions, role checks
   - ➖ **RBAC preserved**: Existing guards untouched, content wrapped inside them
   - ❌ **No RBAC**: Pure UI/CSS/label changes with no guard interaction
4. **Present per-commit table** with: commit hash, description, RBAC classification, evidence (what was found/absent in diff)
5. **Important distinction**: "RBAC preserved" ≠ "RBAC compliant". If commits only wrap content inside existing guards without adding new guards, the RBAC coverage hasn't improved — just maintained.

## Terminology: "Compose" / "Composer" in SmartPOS Context

When user says **"compose"**, **"composer"**, or **"pake composer"** — they ALWAYS mean the **Hermes Governance Composer** (the safety assessment pipeline: `compose_context` → `synthesize_with_role` → `action_gate`). They do NOT mean:
- ❌ PHP Composer (package manager)
- ❌ Docker Compose (container orchestration)
- ❌ GitHub Compose

This has caused multiple misunderstanding rounds in past sessions. ALWAYS default to Governance Composer interpretation when the user is in a SmartPOS context.

User's explicit directive: *"Jangan lupa jika berat composer itu aktifkan saja"* — use the composer pipeline for any complex/heavy task before executing code changes. This means: run `compose_context(role=planner)` → get routing verdict → follow the pipeline (architect → planner → executor → reviewer → audit) before making SmartPOS code changes.

## Pitfalls

1. **Never use `task_index(mode=full)` by default** — it's 12x more expensive than `project_brief`. Only when user explicitly wants detail.
2. **No offset parameter** — `task_index` has no offset. If truncated at 100, you need a second approach (e.g., filter by different status or search query `q`).
3. **`project_brief` only shows top N active tasks** — it won't show completed/cancelled. Use `task_index(full)` for those.
4. **Token cost of my presentation** — the formatted list I write ALSO costs tokens. A 100-task list is ~3,000-4,000 tokens in my response. Factor this into total cost discussion.
5. **"RBAC commit" vs "RBAC-compliant commit"** — user may ask "apakah commit ini sudah RBAC". This means "do these commits satisfy RBAC requirements", NOT "are these commits about RBAC". Always interpret as a compliance check, not a content classification. Use `git diff | grep` for RBAC patterns to classify commits as RBAC-touching / RBAC-preserved / no-RBAC.
6. **Use governance composer before code execution** — User explicitly requested "gunakan composer agar aman" before resolving smoke blockers. Always run `compose_context(role=architect)` to verify permission/safety before attempting SmartPOS code changes. The composer will BLOCK if PM activation is needed.
7. **CRITICAL: `project_brief` stats can be inconsistent** (found 2026-06-12): `activeCount` may not equal the sum of `waitingPmCount + actionableCount + blockedCount`. Example: activeCount=20 but 7+10+5=22. Always cross-check with `task_index(mode=summary)` when precision matters. The PM noticed this discrepancy and will call it out.
8. **`task_index` truncation at limit=100** (found 2026-06-12): Even with limit=100, smartpos tasks may truncate at ~80 items (truncated=true) when total is 136+. There is no offset parameter. For complete counts, rely on the `summary` section of the response (completed/in_progress/planned/cancelled/unknown counts), not the item list. The summary is accurate even when the item list is truncated.

## User Preferences

- Present in **Indonesian** (bahasa Indonesia)
- Always include **token cost** of the query
- Full per-code breakdown when asked for "breakdown" — not just summaries
- Group by category prefix (T-P2, T0xx-Core, etc.)
- Use bullet/key-value format (Telegram has no table support)

## Reference Files

- `references/rbac-task-hierarchy.md` — RBAC task parent-child map (R-A2, T0142, T0145), permission matrix snapshot, hard rules
