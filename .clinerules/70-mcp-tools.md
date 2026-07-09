# MCP Tools Reference

**Full reference:** `docs/mcp/MCP_TOOL_ROUTING_GUIDE.md`

## ⚠️ CRITICAL: Direct MCP Calls Only

**NO Task tool / sub-agent delegation for MCP operations.**

- ❌ DO NOT spawn sub-agents to call these tools
- ✅ CALL DIRECTLY in your conversation context
- ✅ ALL MCP calls must share same conversation thread

**Why:** Sub-agents create separate contexts → tool call ID conflicts → "No tool call found" errors with 9router/stateless proxies.

---

Available `hermes-governance` MCP tools:

## Signal & Classification

- `detect_signal` — preflight signal routing
- `classify_project_context` — determine subject project and answer mode

## Evidence & Lookup

- `reconcile_high_risk` — RBAC/tenant/stock/payment claims
- `project_brief` — pre-processed project summary
- `task_index` — task list (active/all)
- `registry_lookup` — path registry (blocked check)
- `registry_overview` — full registry view
- `list_briefs` — list available briefs
- `quiet_decision_lookup` — DEC-xxx/C-xxx decisions
- `code_index_summary` — structure/coverage
- `governance_memory_search` — hybrid search: curated files + DB `assistant_knowledge` + `nous-workspace/plans/*.md`

## Validation & Quality

- `retrieval_failure_message` — when evidence missing
- `critique_answer` — self-validate answer
- `record_answer_learning` — record learning from answer

## Safety & Runtime

- `action_gate` — command/action safety verdict (`allowed_read_only` / `needs_pm_review` / `blocked`)
- `mission_boundary_check` — classify mission intent/category/posture; not an executor gate
- `runtime_state` — current runtime state
- `governance_health_check` — context/compression health
- `request_context_compaction` — request compaction

## Composer & Executor

- `compose_context` — build context packet
- `synthesize_with_role` — single LLM synthesis
- `llm_models` — available models
- `composer_chain` — single-role chain
- `parallel_composer_chain` — multi-role/file/batch
- `parallel_composer_status` — poll async composer from DB + filesystem status
- `pm_approve_next_role` — approve role progression
- `promote_to_evidence` — promote chain output to evidence; PASS/high-quality parallel composer may auto-promote
- `executor_pool` — sync mechanical executor
- `executor_dispatch` — async executor job
- `executor_status` — poll executor job
- `executor_list` — list executor jobs

## Repo Tools

- `repo_status` — git status
- `repo_diff_stat` — diff stat
- `repo_diff_files` — changed files
- `repo_diff_hunks` — diff hunks
- `repo_show_commit` — show commit
- `repo_recent_commits` — recent commits
- `repo_read_file` — read file via MCP
- `repo_search` — search repo

## Meta

- `feedback_rules` — feedback/rules management
