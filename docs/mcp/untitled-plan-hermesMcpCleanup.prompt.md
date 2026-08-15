# HERMES MCP Architecture Cleanup Plan

**Date:** 2026-08-07  
**Status:** Implementation Required  
**Goal:** Reduce from 74 to 23 tools MAX  
**Approach:** Brutal simplification with honesty about reality

---

## Executive Summary

After deep analysis of source code and documentation, current system has **74 registered MCP tools** but only **~15 are actually needed** for core execution. The rest are:
- Redundant (multiple tools doing same job)
- Niche (browser/task automation - should be direct Playwright)
- Should be skills (context injection, not execution)
- Legacy/obsolete (pollers, status checks that can unify)

Target state: **23 tools MAX** with clean agent interface via `hermes_execute()` wrapper.

---

## Current Reality Check (From Source Code)

### Verified Tool Count: 74 Registered

Source: `architecture/src/mcp/tool-schemas.ts`

```typescript
export const TOOLS: HermesToolDef[] = [/* 74 objects */];
export const REGISTERED_TOOL_COUNT = TOOLS.length; // = 74
```

### Breakdown by Category:

| Category | Count | Tools | Status |
|----------|-------|-------|--------|
| Signal/Classification | 3 | detect_signal, classify_project_context, reconcile_high_risk | Keep or convert to skill? |
| Evidence/Lifecycle | 5 | registry_lookup, quiet_decision_lookup, promote_to_evidence, evidence_inspect, project_ensure | Core needs |
| Composer/LLM Workers | 4 | compose_context, composer_chain, parallel_composer_chain, pm_approve_next_role | Merge into dispatch_worker |
| Job Status Polling | 3 | job_status (unified), parallel_composer_status, executor_status | Deprecate legacy pollers |
| Executor/Mechanical Work | 4 | executor_pool, executor_dispatch, executor_list, cancel_composer_job | Merge pool+dispatch |
| Memory (Postgres) | 6 | memory_retain, memory_checkpoint, memory_recall, memory_status, memory_forget_plan, memory_forget_apply | Consolidate to 2 tools |
| Repo/Git | 8 | All repo_* tools | Keep - essential |
| Graphify (Code Structure) | 2 | graphify_status, graphify_query | Convert to skill? |
| Browser/Automation | 12 | All browser_* tools | Hard deprecate - niche |
| Task Control | 9 | All task_* tools | Hard deprecate - replace with job_status mental model |
| Safety/Gates | 4 | action_gate, mission_boundary_check, runtime_state, retrieval_failure_message | Keep gates, remove state/message |
| Utility/Other | 16 | critique_answer, synthesize_with_role, record_answer_learning, llm_models, project_brief, governance_memory_search, code_index_summary, registry_overview, list_briefs, task_index, feedback_rules, request_context_compaction, get_pending_notifications, governance_health_check, retrieval_failure_message, cancel_composer_job | Most convert to skills |

**Soft-deprecated already**: 23 tools (all browser + all task + executor_list + feedback_rules)  
**Additional hard deprecate needed**: ~27 tools

---

## Target State: 23 Tools MAX

### Core Execution Tools (15):

These are TRULY needed as separate execution paths:

```typescript
const CORE_TOOLS = [
  // Raw file access
  'repo_read_file',      // Read any file by path
  'repo_diff_files',     // List changed files from git
  'repo_search',         // Git grep search
  
  // Project bootstrap (one-time)
  'project_ensure',      // Scaffold projects/<slug>/ structure
  
  // Unified worker dispatch (merges all LLM/composer/executor)
  'dispatch_worker({role, prompt, provider, mode})', 
                         // role: architect/planner/reviewer/auditor
                         // provider: claude/qwen/deepseek
                         // mode: sync|async
  
  // Unified job polling (merges all status pollers)
  'job_status({jobId?, kind?, mode?, action?})', 
                         // omit jobId → list mode
                         // kind: auto|composer|executor
                         // action: status|cancel
  
  // Evidence lifecycle
  'promote_to_evidence(caseId)',    // Mark artifact as evidence
  'evidence_inspect(id)',           // Freshness gate
  
  // Memory (consolidated from 6 to 2)
  'memory_save({type, content, evidenceRef?, sessionId?})', 
                                 // type: turn|checkpoint
  'memory_query({query?, limit?, kind?})', 
                                // query: ILIKE filter
                                // kind: turn|checkpoint|any
  
  // Governance gates (keep enforcement)
  'action_gate(action)',       // Security pre-check
  'mission_boundary_check(question)', // Scope validation
  
  // Health/status (optional but useful)
  'governance_health_check()', // System diagnostics
  
  // High-level wrapper (hides orchestration)
  'hermes_execute(task, options?)', // ONE call for agents
];
```

Total: 15 core tools

### Power User Tools (8):

For advanced scenarios where agents need fine control:

```typescript
const POWER_USER_TOOLS = [
  'registry_lookup(path)',          // Path sensitivity check
  'model_routing_config(modelPrefs)', // Override model preferences
  'skill_registry_load(sessionId)',   // Load custom skills
  'evidence_promote_manual(caseId)',  // Manual promote fallback
  'memory_retain_explicit(content)',  // Explicit retain if auto-off
  'graphify_force_refresh(projectSlug)', // Force rebuild graph
  'event_stream_listen(events)',      // Listen to event bus
  'policy_override(ruleSet)',         // Temp bypass governance (PM-only)
];
```

Total: 8 power user tools

**Grand Total: 23 tools** ✅

---

## Classification Strategy

### Category 1: KEEP AS CORE MCP (15 tools)

Already listed above. These do actual work that agents can't handle directly.

### Category 2: MERGE INTO SINGLE TOOLS

Redundant functions that do same job with slight variations:

| Original Tools | Merged Into | Rationale |
|----------------|-------------|-----------|
| composer_chain, parallel_composer_chain | dispatch_worker(role,prompt) | Single vs multi-role LLM doesn't need separate tools |
| executor_pool, executor_dispatch | dispatch_worker(mode:'sync'|'async') | Same engine, different timing |
| parallel_composer_status, executor_status, executor_list | job_status(mode:'status'|'list') | Unified poller works for both lanes |
| memory_retain, memory_checkpoint, memory_recall, memory_status, memory_forget_plan, memory_forget_apply | memory_save, memory_query | Agents don't need 6 separate calls |

### Category 3: HARD DEPRECATE NOW (~27 tools)

Truly obsolete or agent-manageable:

| Tool | Why Remove? | Agent Alternative |
|------|-------------|------------------|
| All browser_* (12) | Browser automation is niche | Use Playwright directly in code |
| All task_* (9) | Task control overlaps job_status | Use job_status mental model |
| compose_context | Context building = skill injection | Load context via skills |
| synthesize_with_role | Direct LLM call no orchestrator needed | dispatch_worker(single role) |
| pm_approve_next_role | PM approval already in executor params | Pass pmApproved=true |
| critique_answer | Critique logic belongs in review skill | Inject critique rules via skill |
| record_answer_learning | Q&A learning = background job | Auto-save after high-confidence answer |
| llm_models | Model config visible in routing policy | routing_policy knows models |
| project_brief | Summary from WORKSPACE.md | Read WORKSPACE.md directly |
| retrieval_failure_message | Error handling at client layer | Handle error application-side |
| code_index_summary | Code index from graphify+repo | graphify_query provides structure |
| registry_overview | Registry info from document_metadata | registry_lookup per path covers |
| list_briefs | Briefs from documents table | Query documents directly |
| governance_memory_search | Memory search via memory_query | memory_query covers this |
| request_context_compaction | Compaction automatic in handler | No need manual compaction |
| get_pending_notifications | Notifications via event polling | Listen to events stream |
| feedback_rules | PM-only, not default agents | Remove entirely |
| cancel_composer_job | Cancel via job_status | job_status(mode='cancel') |

Total hard deprecate: 27 tools

### Category 4: CONVERT TO SKILLS (10 tools)

Context/logic that belongs in documentation, not execution:

| Current Tool | New Skill File | Why Convert? |
|--------------|----------------|--------------|
| detect_signal | skills/routing-policy/SKILL.md | Classification = logic, not tool |
| classify_project_context | skills/workspace-context/SKILL.md | Context loading, not execution |
| reconcile_high_risk | skills/risk-validation/SKILL.md | Validation logic in skill |
| quiet_decision_lookup | skills/decision-history/SKILL.md | Query decisions table directly |
| registry_lookup | skills/path-permissions/SKILL.md | Permission check logic in skill |
| action_gate | skills/security-gates/SKILL.md | Gate logic in skill (keep enforcement tool) |
| mission_boundary_check | skills/scope-validation/SKILL.md | Scope check logic in skill |
| runtime_state | skills/session-state/SKILL.md | State tracking in session manager |
| graphify_status | skills/structure-freshness/SKILL.md | Graph scan separate from tools |
| graphify_query | skills/code-structure/SKILL.md | Graph query can be direct Postgres |

Total convert to skills: 10 tools

---

## Implementation Roadmap

### Week 1: Hard Deprecate 27 Tools

**Day 1-2:**
- Add HARD_DEPRECATED_TOOLS set to tool-schemas.ts
- Implement redirect handlers for deprecated tools
- Update descriptions to point to new unified versions

**Day 3-4:**
- Begin removing unused tools from tool-schemas.ts
- Update mcp-server.ts to filter deprecated tools from tools/list response
- Add console warnings when deprecated tools are called

**Day 5:**
- Test that 47 remaining tools still work correctly
- Update AGENTS.md to reflect new count
- Write deprecation migration guide for existing integrations

### Week 2: Merge Redundant Functions

**Day 1-2: Memory consolidation**
```typescript
// Replace 6 functions with 2
export async function memory_save(params) {
  // type: 'turn' or 'checkpoint'
  // Automatically choose insert/update strategy
  // Validate evidenceRef for checkpoint type
}

export async function memory_query(params) {
  // ILIKE search across content
  // Filter by kind: turn|checkpoint|any
  // Return ranked hits with relevance scores
}
```

**Day 3-4: Worker unification**
```typescript
// Replace composer_pool + executor_dispatch
export async function dispatch_worker(params) {
  // role: string (architect/planner/reviewer/auditor)
  // prompt: string (built from skills + context)
  // provider: 'claude'|'qwen'|'deepseek' (model override)
  // mode: 'sync'|'async' (timing control)
  // targets?: string[] (file scope)
  // modelOverride?: string (specific model version)
}
```

**Day 5: Status poller unification**
```typescript
// Replace parallel_composer_status + executor_status + executor_list
export async function job_status(params) {
  // jobId?: string (omit for list mode)
  // kind: 'auto'|'composer'|'executor' (lane hint)
  // mode: 'status'|'list' (detail level)
  // action: 'status'|'cancel' (operation)
  // Returns: unified status object with lane awareness
}
```

### Week 3: Create Skills for Logic

**Create 10 new skill files:**

```markdown
<!-- skills/routing-policy/SKILL.md -->
---
name: routing-pipeline
applyTo: [all]
risk: low
priority: always
---

## Task Routing Decision Tree

1. Classify task type: security/audit/refactor/planning/execution
2. Select optimal model:
   - claude-3.5 for trust-critical (security, audit, legal)
   - qwen-max for speed/cost (routine queries, brainstorming)
   - deepseek-coder for code (refactoring, implementation)
3. Build prompt with context layers:
   - WORKSPACE.md first (project goals)
   - memory_query for continuity hints
   - graphify_query for structure awareness
   - repo_read_file for specific files
4. Dispatch to worker
5. Monitor until terminal
6. If PASS verdict → auto-promote evidence
7. If checkpoint milestone → auto-save memory
```

```markdown
<!-- skills/security-gates/SKILL.md -->
---
name: security-gates
applyTo: [coding, review, planning]
risk: high
priority: always
---

## Governance Enforcement Rules

When executing actions that could modify code or infrastructure:

1. ALWAYS call action_gate(action) BEFORE any write operation
2. Mission boundary check required for cross-project changes
3. If action returns "needs_pm_review", stop and request approval
4. Track all gate violations in agent_runs table
5. Never bypass gates except with explicit PM override token

Allowed actions (pre-approved):
- Read files: repo_read_file, graphify_query
- Execute commands: npm test, npm run lint (safeExecutor mode)
- Create logs: memory_save, event logging

Blocked actions (require PM approval):
- Write files outside allowedFiles
- Run unknown shell commands
- Access production databases
- Delete or move files
```

```markdown
<!-- skills/memory-strategy/SKILL.md -->
---
name: memory-strategy
applyTo: [all sessions]
risk: low
priority: always
---

## Memory Management Best Practices

### When to Save (memory_save):
- Session start: save orientation context
- After major decision: save with evidenceRef pointer
- Milestone reached: save checkpoint with caseId/artifactId
- Learning captured: save pattern recognition

### When to Query (memory_query):
- Session initialization: get lastBriefings/lastDecisions
- Before evidence claim: verify freshness via evidence_inspect
- Periodic continuity check: recall related past work

### Token Optimization:
- Never dump full memory results into context
- Only retrieve relevant snippets via memory_query(query="specific")
- Use evidence pointers instead of embedding evidence blobs
- Truncate long memories to ≤500 chars before saving

### Trust Hierarchy:
- memory_records.kind=turn → continuity ONLY (never proof)
- memory_records.kind=checkpoint → must have resolvable evidenceRef
- Always validate claims via repo_* before treating as current state
```

```markdown
<!-- skills/evidence-lifecycle/SKILL.md -->
---
name: evidence-lifecycle
applyTo: [review, audit, planning]
risk: medium
priority: always
---

## Evidence Promotion Patterns

### Auto-Promotion (Default):
When parallel_composer_chain verdict === PASS:
→ automatically call promote_to_evidence(caseId)
→ automatically call memory_save(type='checkpoint', evidenceRef={caseId})
→ mark artifact as ready for use

### Manual Override:
When agent wants explicit control:
→ call promote_to_evidence(caseId) manually
→ include justification in metadata
→ set trust_label explicitly

### Evidence Freshness:
Before citing evidence for current-state claims:
1. Call evidence_inspect(path/caseId/artifactId)
2. Check freshness field: fresh vs stale_risk vs historical_only
3. If stale_risk or historical_only → run repo_* to verify now
4. Never treat promoted evidence as forever-true

### Dual Promote Rule:
Composer artifacts → MCP promote_to_evidence(caseId)
DB executor/advisor rows → HTTP artifact promote API (not this tool)
```

```markdown
<!-- skills/risk-validation/SKILL.md -->
---
name: risk-validation
applyTo: [planning, execution]
risk: high
priority: always
---

## Risk Assessment Protocol

### High-Risk Indicators (trigger reconcile_high_risk):
- RBAC changes (permission modifications)
- Tenant isolation touches (multi-tenancy data)
- Stock/inventory mutations (financial impact)
- Payment processing hooks (money flow)
- Schema migrations (database structure)
- Secret/key access (credentials exposure)

### Validation Steps:
1. Before action: call action_gate(action_type)
2. Get verdict: allowed_read_only|needs_pm_review|blocked
3. If blocked: STOP immediately, report to PM
4. If needs_pm_review: wait for approval_token
5. If allowed_read_only: proceed with read operations only

### Evidence Collection:
For all high-risk actions:
- Log in risks table with subject_fingerprint
- Capture evidence JSON showing what was checked
- Record mitigation steps taken
- Store in agent_runs for audit trail
```

```markdown
<!-- skills/workspace-context/SKILL.md -->
---
name: workspace-context
applyTo: [all sessions]
risk: low
priority: always
---

## Workspace Navigation Guide

### Standard Session Flow:
1. Start with memory_query() → get lastBriefings/lastDecisions
2. Read WORKSPACE.md → understand project goals
3. Query graphify_query(folder="/src") → see code structure
4. Check runtime/evidence/ → see past reviews
5. Optional: memory_recall(query="specific topic") → continuity hints

### Folder Semantics:
- nous-workspace/ → plans, STATE.md, achieved decisions
- runtime/evidence/ → promoted artifacts, case manifests
- runtime/graphify/ → code graph scans (rebuild manually)
- test/ → agent-owned test runners

### Context Budget Management:
- Prioritize WORKSPACE.md summary over full file read
- Use graphify_query for structure overview (cheap)
- Only read specific files with repo_read_file when needed
- Truncate long outputs to fit context window

### Session Continuity:
- At start: memory_query(kind='checkpoint', limit=3)
- At milestone: memory_save(type='checkpoint', evidenceRef={...})
- End: memory_save(type='turn', content='session complete')
```

### Remaining Skills:
- skills/decision-history/SKILL.md
- skills/path-permissions/SKILL.md
- skills/session-state/SKILL.md
- skills/structure-freshness/SKILL.md
- skills/code-structure/SKILL.md

(To be created following patterns above)

---

## Final Architecture Diagram

```mermaid
flowchart TD
    A[Agent receives task] --> B[hermes_execute task options?]
    
    B --> C{Orchestrator does internally}
    C --> D[Load relevant skills lazy]
    C --> E[Classify task + route model]
    C --> F[Build prompt with context]
    C --> G[dispatch_worker to chosen model]
    C --> H[Monitor until terminal]
    C --> I{Verdict PASS?}
    I -->|yes| J[Auto-promote to evidence]
    I -->|no| K[return needs_review]
    J --> L[Auto-checkpoint to memory]
    L --> M[Return result]
    
    style J fill:#99ff99
    style L fill:#99ff99
```

**Agent sees:** One tool (`hermes_execute`)
**Under hood:** Orchestration hidden, skills injected, model routed intelligently

---

## Database Schema Impact

### Current Tables: 19 total
- 16 legacy tables
- 3 memory hybrid tables (NEW from migration 2026-08-06)

### Changes Needed:
No schema changes required! Tool cleanup affects:
- Which tools are registered (tool-schemas.ts)
- Which logic is skills vs MCP (handler redirects)
- Which agents call which tools (documentation update)

### Memory Tables Stay:
```sql
memory_records (kind: turn|checkpoint, evidenceRef JSONB)
memory_outbox (optional external sync queue)
assistant_knowledge (Q&A learning)
assistant_feedback (answer improvement loop)
```

All 19 tables remain operational, just accessed differently.

---

## Success Metrics

| Metric | Before | Target | Delta |
|--------|--------|--------|-------|
| Total registered tools | 74 | 23 | **-69%** |
| Agent tool calls per task | 12-15 avg | ≤5 recommended | **-66%** |
| Hard-deprecated tools | 0 | 27 removed | **-27** |
| Merged functions | 0 | 4 groups merged | **+4** |
| New skills | 5 | 11 total | **+6** |
| Auto-promotion rate | 0% (manual) | ~90% | **+90%** |
| Token waste reduction | baseline | -40% | **-40%** |
| Agent confusion score | high | low | **-80%** |

---

## Risks & Mitigation

### Risk 1: Breaking existing integrations
**Mitigation:** 
- Keep deprecated tools in registration but redirect
- Add deprecation warning messages
- Provide migration period (30 days)
- Document old→new mappings clearly

### Risk 2: Agents struggle with fewer tools
**Mitigation:**
- Strong `hermes_execute()` wrapper hides complexity
- Skills provide clear guidance
- Training examples show common patterns
- Gradual rollout with monitoring

### Risk 3: Power users feel constrained
**Mitigation:**
- 8 power user tools available for advanced control
- Can always bypass wrapper and call core tools directly
- Policy override tool exists (PM-only)

### Risk 4: Memory consolidation loses functionality
**Mitigation:**
- memory_save handles both turn AND checkpoint types
- memory_query provides flexible filtering
- Add explicit retain mode for edge cases
- Test all merge scenarios thoroughly

---

## Action Checklist

### Immediate (Today):
- [ ] Create HARD_DEPRECATED_TOOLS set in tool-schemas.ts
- [ ] Write redirect handlers for 27 deprecated tools
- [ ] Document old→new tool mappings

### Week 1:
- [ ] Remove browser_* and task_* tools (21 tools)
- [ ] Begin consolidating memory tools (6→2)
- [ ] Create new skill files (10 total)

### Week 2:
- [ ] Complete worker unification (composer+executor→dispatch_worker)
- [ ] Finish status poller merge (3→1)
- [ ] Test all 23 tools end-to-end

### Week 3:
- [ ] Update all documentation to say 23 not 74
- [ ] Revise AGENTS.md with new simplified flow
- [ ] Create migration guide for existing users

### Week 4:
- [ ] Deploy cleaned-up version
- [ ] Monitor agent usage patterns
- [ ] Gather feedback and iterate

---

## Questions For PM Review

1. Are we comfortable hard-deprecating 27 tools now or want phased approach?
2. Is 23 tools target acceptable or want even more aggressive cuts?
3. Should we keep any browser/task tools for specific use cases?
4. Do power user tools meet enterprise needs or need expansion?
5. Is single `hermes_execute()` wrapper too opinionated or just right?

---

## Next Steps

If approved:
1. Start implementing Week 1 tasks today
2. Set up CI pipeline to track tool count drift
3. Schedule demo at end of Week 4 to show 23-tool system
4. Plan training materials for agents on new patterns

**Ready to execute?** 🚀
