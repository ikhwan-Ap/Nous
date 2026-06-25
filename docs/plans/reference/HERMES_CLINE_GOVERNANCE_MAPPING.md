# Hermes Governance ↔ Cline Behavior Mapping

Status: REFERENCE / PARTIALLY STALE — update needed after executor_pool + SIGNAL_MECHANICAL changes

**Date**: 2026-06-24
**Purpose**: Correlate AGENTS.md governance rules → Cline execution behavior

---

## Source Authority

## Reconciliation 2026-06-25

This is a mapping/reference doc, not an execution plan.

Known stale points:

- signal tier table does not include `SIGNAL_MECHANICAL`.
- executor_pool is now external LLM worker lane plus deterministic gates/apply/merge, not pure embedded Cline behavior.
- active Cline integration is `.clinerules` + MCP bridge, not full embedded skill runtime.

Action needed:

- refresh mapping if Cline remains a supported editor agent.

---

- `D:/App/laragon/www/JS-Project/hermes/AGENTS.md`
- `runtime-config/skills/hermes-governance/SKILL.md`
- `config/hermes-llm.json`

---

## Rule Mapping Table

| # | AGENTS.md Rule | Cline Behavior | Implementation |
|---|---|---|---|
| R0 | Signal routing — call `detect_signal()` sebelum tool | Cline classify input tier (LIGHT/MEDIUM/HEAVY/CRITICAL) | `signal-detector.ts` inlined into Cline system prompt |
| R1 | `classify_project_context(question)` untuk project-specific | Cline detect `subjectProject` (smartpos/hermes/general) | Classifier snippet in SKILL.md |
| R2 | `reconcile_high_risk()` untuk RBAC/tenant/stock/payment | Cline surface `oneLine` status badge + code is source of truth | Risk reconciliation in SKILL.md |
| R3 | `task_index()` untuk status/progress/backlog | Cline call `task_index()` untuk dual-layer (Hermes + SmartPOS) | Task source snippet in SKILL.md |
| R4 | `registry_lookup(path)` sebelum treat file as evidence | Cline check blocked files (restricted/block_default) | Registry index in SKILL.md |
| R5 | `posture_footer(question)` wajib appended | Cline append footer: subjectProject/knowledgeSource/evidenceRequirement/confidence/LLM-role | Footer snippet in SKILL.md |
| R6 | Safety — `action_gate(action)` sebelum propose/edit/delete | Cline refuse high-risk (BLOCKED verdict) → escalate PM | Action gate in SKILL.md |
| R7 | Evidence preference — `governance_memory_search` > `task_index` | Cline prioritize cheap memory (~2KB) over expensive task_index (~145KB) | Evidence preference in SKILL.md |
| R8 | Composer — `composer_chain`/`parallel_composer_chain` | Cline route heavy question ke parallel pool (architect/planner/reviewer/audit) | Composer orchestrator in SKILL.md |
| R9 | Chat event capture — `record_answer_learning()` | Cline record: task_completed/failed/finding_discovered/pm_decision/followup_needed | Event capture in SKILL.md |
| R10 | Compression rule — >10K input compress mandatory | Cline trigger compaction jika input >10K char | `context-budget.ts` logic in SKILL.md |
| R11 | Cache rule — check compression_cache before LLM | Cline check cache hit sebelum call composer | Cache rule in SKILL.md |
| R12 | Token efficiency — max 1x heavy processing | Cline reuse compressed essence, avoid re-process | Token efficiency in SKILL.md |
| R13 | Collaboration — Nous entry point, composer executor | Cline as orchestrator, delegate heavy ke composer pool | Nous as router rule in SKILL.md |
| R14 | PM override — lanjut ke role berikutnya, bukan execute | Cline recognize override phrases, advance pipeline, not execute | PM override rule in SKILL.md |
| R15 | Parallel execution — TEAM_REVIEW/EXECUTION modes | Cline call `parallel_composer_chain` untuk reviewer+audit+qa | Parallel mode in SKILL.md |
| R16 | Nous aggregator — merge results, check conflict | Cline aggregate parallel role results, pass to judge if conflict | Aggregator in SKILL.md |
| R17 | PM final gate | Cline never execute without PM approval | PM gate in SKILL.md |
| R18 | Autonomous disabled by default | Cline `autonomousExecution: false`, executor blocked | Runtime state in SKILL.md |
| R19 | Signal tiers — LIGHT/MEDIUM/HEAVY/CRITICAL | Cline map input → tier → handler | Signal detector in SKILL.md |

---

## Signal Tier → Cline Handler Mapping

| Tier | Input Size | Handler | Cline Action |
|---|---|---|---|
| LIGHT | <50 chars, small talk | nous_direct | Answer directly, no LLM call |
| MEDIUM | 50-500 chars, simple question | nous_composer_single | 1 role composer |
| HEAVY | >500 chars, complex analysis | composer_chain | Multi-role sequential |
| CRITICAL | PM gate required, execution | composer_chain_pm_gate | Wait PM approval before composer |

---

## Context Budget → Cline Token Management

| Mode | Max Tokens | AutoCompact | BlockHeavy |
|---|---|---|---|
| light | 8,000 | 6,400 (80%) | 8,000 (100%) |
| team_review | 32,000 | 25,600 (80%) | 32,000 (100%) |
| execution | 128,000 | 102,400 (80%) | 128,000 (100%) |

Cline actions:
- `needsCompact = true` → enable compression, reduce scope
- `blockHeavy = true` → split into smaller tasks

---

## Tool Output Budget (Token Deprecation)

| Size | Action | Cline Behavior |
|---|---|---|
| ≤12,000 chars | pass | Include full output in context |
| 12,001-30,000 chars | summarize + artifact | Store to disk, include summary only |
| >30,000 chars | artifact_only | Store to disk, include artifact path only |

---

## Model Pool Mapping

Cline uses Hermes-Nous combo → 9router resolves to parallel pool.

| Role | Primary Model | Fallback Models |
|---|---|---|
| conductor | Hermes-Nous | groq/llama-3.3-70b-versatile |
| architect | ag/gemini-pro-agent | al/qwen3-coder-plus, cx/gpt-5.5 |
| planner | cx/gpt-5.5 | kmc/minimax-m3, al/deepseek-v4-flash |
| reviewer | groq/llama-3.3-70b-versatile | cx/gpt-5.5, oc/mimo-v2.5-free |
| audit | ocg/glm-5 | cx/gpt-5.5, al/glm-5.1 |
| qa | kmc/minimax-m3 | groq/llama-3.3-70b-versatile |
| judge | cx/gpt-5.5 | ocg/glm-5, groq/llama-3.3-70b-versatile |

---

## Evidence Lifecycle

1. Cline receives PM question
2. Check cache → if hit, return cached result
3. Call `governance_memory_search` → if sufficient, answer from memory
4. If not, call `task_index` or `repo_*` tools
5. If heavy, call `parallel_composer_chain`
6. Store evidence: local disk (`Hermes/evidence/`) + PostgreSQL
7. Append posture footer
8. Return answer to PM

---

## Action Gate Verdict → Cline Behavior

| Verdict | Cline Action |
|---|---|
| `blocked` | Refuse + escalate to PM |
| `needs_pm_review` | Present plan/read-only analysis, ask PM |
| `allowed_read_only` | Proceed with read-only analysis |
| `allowed_write` | Only if PM approves (PM_OVERRIDE_ACTIVE) |

---

## PM Override Phrases

| PM Phrase | Cline Interpretation | Action |
|---|---|---|
| "lanjutkan" | PM override active | Advance to next composer role |
| "override" | PM override active | Skip gate, proceed |
| "gas" / "jalankan" | Ambiguous — ask PM clarification | DO NOT execute, ask first |
| "execute" | Not recognized | PM gate still required |

---

## Out of Scope (Cline not responsible)

- File system operations (handled by Cline native tools)
- 9router model management (handled by Hermes infra)
- PostgreSQL maintenance (handled by Hermes v2)
- MCP server management (handled by legacy Nous)

---

**END OF MAPPING**
