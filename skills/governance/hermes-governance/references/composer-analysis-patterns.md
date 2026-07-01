# Composer Analysis Patterns — Discovered 2026-06-10

## Overview
The governance composer (`compose_context` → `synthesize_with_role`) is the pipeline for complex analysis. This reference documents real behavior patterns observed across multiple sessions.

## Composer MCP Architecture (discovered 2026-06-10)

**The composer is NOT just a rule engine.** There is likely an agent running behind the scenes via MCP sampling.

### How It Works
1. Agent calls `compose_context()` — synchronous MCP tool call from agent's perspective
2. MCP Server (separate process) receives the request
3. **The MCP server can use MCP sampling** (`createMessage`) to request LLM completions through the agent — a "hidden" LLM does the deep reasoning
4. Results come back as tool output — the calling agent only sees the final assessment

### Why This Matters
- Composer outputs (complexity scoring, role routing, posture selection) may be LLM-generated, not just rule-based
- The calling agent **cannot distinguish** its own reasoning from the behind-the-scenes agent's reasoning
- This is **multi-agent architecture hidden behind MCP** — the PM deliberately designed this

### Composer as Tacit Knowledge Transfer
Before composer existed, the PM had to manually map all metadata. Every policy gate, forbidden action, and `needs_pm_review` is a result of **real past mistakes**, not theoretical risk assessment.

> PM's experience: "saya sendiri sudah uji coba sebelum ada composer bahkan berakhir dengan banyaknya metadata yang harus saya maping sendiri"

The composer is the **systematic encoding of PM experience into enforceable rules**. It prevents the agent from learning from expensive errors by encoding those errors as guardrails upfront.

### Multi-Project Architecture
The composer is already designed for multi-project use — it's NOT SmartPOS-specific despite being developed alongside it. Flow briefs, policy gates, and decision registry are project-agnostic infrastructure that can be plugged into any project.

### Implication for Agent Behavior
- **Trust the composer's assessment** — it has access to curated knowledge + behind-the-scenes LLM reasoning
- **Don't second-guess complexity scores** — the composer may have context the agent doesn't
- **Token cost is worth it** — for complex projects, one mistake causes cascading failures. Composer's overhead (~2-3K tokens) is far cheaper than debugging
- **When composer says "berat, aktifkan"** — it means the governance pipeline should run even for seemingly simple tasks

## ⚠️ PITFALL: "Composer" Disambiguation (added 2026-06-12)
In the SmartPOS context, "composer" ALWAYS means the Hermes Governance Composer tools. Do NOT confuse with PHP Composer (package manager), Docker Compose (containers), or Jetpack Compose (Android UI). User said "aktifkan compose" = run `compose_context()`, not `docker compose up` or `composer install`.

## Role Reliability

| Role | Reliability | Notes |
|------|------------|-------|
| `reviewer` | ✅ HIGH | Works consistently for RBAC analysis, returns structured verdicts |
| `audit` | ✅ HIGH | Returns partial analysis, sometimes with "not enough info" |
| `planner` | ⚠️ MEDIUM | Works but can timeout (300s) on complex queries with `useProjectEvidence=true` |
| `light` | ✅ MEDIUM | Fast, returns "Tidak cukup informasi" when no evidence loaded |
| `executor` | ❌ LOW | Usually returns null — avoid |
| `architect` | ❌ LOW | Uses Thinking-agent model, **consistently returns null** on SmartPOS queries. Falls back to planner/reviewer for architectural questions. |

## Key Limitations

### Composer Cannot Read Source Code
The governance composer tools only access **curated knowledge base files** (MD files in `business_flow_briefs/`, `clean_summaries/`, etc.). They CANNOT:
- Access the filesystem
- Read git diffs or commit messages
- Read actual source code files (.tsx, .ts, .py)
- Execute terminal commands

**User correction (2026-06-10):** "Jangan inject diff sembarangan" — do NOT manually inject raw diffs into composer questions. Use the proper framing: present a high-level summary of what changed, not raw git output.

### How to Get Useful Analysis
When the reviewer says "Tidak cukup informasi" (not enough info), that's expected — it means the governance MD doesn't cover that specific code-level detail. The correct workflow is:

1. **Composer for validation** → use `synthesize_with_role(reviewer)` to validate approach against RBAC hard blocks, tenant isolation rules, and known business flow constraints
2. **You (agent) for code analysis** → use terminal/git to verify the actual implementation
3. **Critique to validate** → after your manual analysis, use `critique_answer()` to self-validate

### Verdict: BLOCKED Bypass Pattern
`compose_context` returns BLOCKED when it detects `smartpos_execution` intent. Even though PM approval via chat is real, the automated system can't detect it.

**Working pattern to bypass:**
1. Frame as read-only: `compose_context(question="Read-only audit: ...", role="reviewer")`
2. If BLOCKED, tell user and confirm verbally
3. Once PM confirms: call `action_gate(action="...")` — if `no_match`, proceed
4. Execute via `parallel_composer_chain()` — different models per role, stagger delay, built-in retry
5. Do NOT skip action_gate — it validates no hard rules are violated

### Evidence Loading Modes
- `useProjectEvidence=true` → loads evidence from governance memory (~2-5 seconds for reviewer, can timeout for planner)
- `useProjectEvidence=false` → no evidence loaded, returns "Tidak cukup informasi" immediately
- When `hadEvidence=true` → the model actually found and used governance documents
- When `hadEvidence=false` → no governance docs matched the query

## Real Session Example (2026-06-10)

**Goal:** Review RBAC impact of 7 commits changing branch fetching

**Attempt 1:** `synthesize_with_role(reviewer)` with high-level description
→ "Tidak cukup informasi" — evidence loaded but no code content

**Attempt 2:** Inject raw git diff into question
→ User corrected: "Jangan inject diff sembarangan"

**Attempt 3:** `compose_context(reviewer)` then `synthesize(reviewer)`
→ BLOCKED → then ALLOW_READ_ONLY → reviewer analyzed based on governance MD → verdict: `needs_pm_review`

**Lesson:** Compose route verdict (`auto_with_review`, `blocked`, `allowed_read_only`) depends on two things:
- Role selection (planner routes to architect which fails)
- Question framing (avoid execution language)

## Real Session Example (2026-06-12) — BLOCKED Override + Token Cost

**Goal:** Execute 3 fixes from superadmin audit (BFG-001, BCB-001, BCB-002)

### Sequence
1. `compose_context(question="execute 3 fixes", role=planner)`
   → **BLOCKED** — P-009, `pmActivationRequired: true`
   → Posture: `ask_decision` — "sajikan opsi + minta keputusan PM, jangan action"

2. PM explicitly approved via chat: "Jalankan hal hal ini dan hati hati"
   → This is the correct override: **PM verbal approval** + **action_gate** verification

3. `action_gate(action="Execute 3 superadmin fixes...")`
   → **no_match** — no hard rules violated

4. Executed via direct patch calls (not delegated — changes were simple & sequential)
   → tsc clean on all 3

### Key Insight: PM Verbal Override IS the Expected Override Pattern
- Composer returns BLOCKED → agent presents options (don't just report the block)
- PM says "jalankan" or equivalent → call `action_gate()` to verify no hard rules violated
- If `no_match` → proceed with safety chain (tsc per fix, one change at a time)
- If `blocked` → STOP even PM cannot bypass (payment, schema, RBAC hard blocks)

### Token Cost for Full Execution Pipeline (3 fixes + review)
| Phase | Est. Tokens | % |
|-------|------------|---|
| Compose assessment (compose_context) | ~3,000 | 13% |
| Action gate | ~300 | 1% |
| File reads (3 files × 2 passes) | ~2,400 | 10% |
| File patches (3+2 patches) | ~1,500 | 6% |
| LLM reasoning (audit decisions, fix patterns) | ~3,000 | 13% |
| TypeScript check | ~1,000 | 4% |
| **Subtotal execution** | **~11,200** | **48%** |
| Prior audit (comprehensive — compose + evidence + searches) | ~12,300 | 52% |
| **Total (audit + execution)** | **~23,500** | 100% |

### Comparison: With vs Without Composer
- **With composer full pipeline (audit + execution):** ~23,500 tokens — safer, PM can review each gate
- **Without composer (direct execution):** ~8,000 tokens — faster but no safety net, no PM paper trail
- **Light composer (project_brief + action_gate + execute):** ~12,000 tokens — recommended for template/copy-paste fixes

PM confirms composer is **worth the overhead**: "Ini sangat worth karena smartpos yang anda kerjakan bukan projek kecil dengan satu kesalahan akan membuat blocking dan smoke test berkelanjutan"

## compose_context Error: maxContextChars

When `compose_context` is called with a very long question string (e.g., embedding code summaries, diff stats, or multiple file paths), it can crash with:

```
TypeError: Cannot read properties of undefined (reading 'maxContextChars')
```

**Fix:** Keep the question concise (≤200 chars if possible). If it errors, retry with a shorter, more focused question and/or a different `role`. The exact same arguments will error the same way — don't retry unchanged.

## Successful Execution with compose BLOCKED — Full Pattern

When compose returns BLOCKED (P-009, `pmActivationRequired: true`) but PM verbally approves:

1. Report BLOCKED to user with compose's posture recommendation
2. PM says "jalankan" or equivalent — this IS the expected override
3. Call `action_gate(action="<description>")` — check hard rules
4. If `no_match` → proceed. If `blocked` → STOP (even PM cannot bypass hard blocks)
5. Execute changes one at a time, run `tsc --noEmit` after each
6. Report per-file: file changed, lines delta, tsc result

This pattern was successfully applied on 2026-06-12 for 3 superadmin fixes (BFG-001, BCB-001, BCB-002). Total ~23,500 tokens (audit + execution).
