# HERMES_TOPIC_16 — Unified Orchestrator: parallel_composer_chain + forensics merge

**Date:** 2026-07-01
**Status:** UPDATED_FOLLOW_UP
**Scope:** Merge file-reading capability from forensics into parallel_composer_chain
**Triggered by:** PM feedback — "2 tools doing overlapping things, LLM bolak-balik gak beres"

---

## 1. The Problem

Two MCP tools exist that both run multi-role LLM parallel:

| Tool | Reads files? | LLM calls | Output |
|------|-------------|-----------|--------|
| `parallel_composer_chain` | ❌ No (context pack only) | 3-4 | Aggregated opinions |
| `project_forensics_scan` | ✅ Yes (real file content) | 20-40 | Structured findings with paths |

**Result:** LLM calls forensics to get evidence → then calls composer to discuss it → 2 tool calls, redundant context, token waste.

Should be: ONE tool call → reads files if needed → parallel roles → done.

---

## 2. Root Cause

`parallel_composer_chain` was designed as "brain only" (thinks about question with abstract context).
`project_forensics_scan` was designed as "eyes + brain" (reads files + analyzes).

But user wants: analyze → decide → execute. One lane.

---

## 3. Proposed Solution

Add `evidenceMode: "scoped"` to `parallel_composer_chain` that internally reads files before sending to roles:

```
parallel_composer_chain({
  question: "Review auth flow in apps/admin",
  evidenceMode: "scoped",          ← NEW: reads files
  includePaths: ["apps/admin"],     ← reuse forensics scanner params
  patterns: ["auth", "middleware"],
  roles: ["reviewer", "audit", "qa"]
})
```

### Flow:

```
Step 1: EYES (IO only, 0 LLM calls)
  - repoListFiles(includePaths) 
  - filter by patterns + extensions
  - readFileSync each file (capped at maxFileChars)
  - Concatenate as evidence string

Step 2: BRAIN (3-4 LLM calls, same as today)
  - Send evidence + question to parallel roles
  - Each role gets REAL file content as context
  - Same timeout, same model mapping

Step 3: AGGREGATE (0 LLM calls)
  - aggregateResults() — heuristic
  - resolveConflicts() — heuristic
  - Return structured result
```

**Total LLM calls: 3-4 (unchanged)**
**Total cost: ~20K tokens (slightly more than "none" mode due to file evidence)**

### What we DON'T do:
- No per-batch loop (that was forensics' burn)
- No LLM judge per batch (that was forensics' burn)
- No batch × roles multiplication (that was forensics' burn)

---

## 4. Evidence Modes After Merge

| Mode | Reads files? | LLM calls | Use case |
|------|-------------|-----------|----------|
| `"none"` / `"packet_only"` | ❌ | 3-4 | Quick opinion from memory/knowledge |
| `"scoped"` | ✅ | 3-4 | Analyze specific files, same cost |
| `"batch_audit"` | ✅ (batched) | 20-40 | Full audit, PM-gated, rare |

---

## 5. What Happens to `project_forensics_scan`

- **Remove from tool-schemas.ts** (not exposed to MCP clients)
- **Keep lib/project-forensics.ts** (internal, callable by `batch_audit` mode)
- **Remove from signal-rules.ts** (no trigger phrase needed)
- **Remove from hermes-mcp-server.ts** tool dispatch

User never calls forensics directly. If they need batch audit, they pass `evidenceMode: "batch_audit"` to the ONE tool.

---

## 6. Implementation Steps

1. Add `includePaths`, `patterns`, `includeExtensions`, `excludePaths` params to `parallel_composer_chain` schema
2. Add `evidenceMode: "scoped"` handling in tool-handler:
   - Call `repoListFiles` + filter + read files
   - Append file content to context passed to roles
3. For `evidenceMode: "batch_audit"`, delegate to existing `runProjectForensicsScan()`
4. Remove `project_forensics_scan` from:
   - `mcp/tool-schemas.ts`
   - `hermes-mcp-server.ts` switch case
   - `lib/signal-rules.ts` SR-018
5. Keep `lib/project-forensics.ts` untouched (internal use)

---

## 7. Token Cost Comparison

### Before (user calls both tools):
```
Call 1: forensics(question, files) → 20+ LLM calls → findings
Call 2: composer(question + findings) → 3-4 LLM calls → opinion
Total: 24+ LLM calls
```

### After (one tool, scoped mode):
```
Call 1: composer(question, evidenceMode:"scoped", files) → 3-4 LLM calls
Total: 3-4 LLM calls
```

**Savings: ~6x fewer LLM calls for typical use case.**

---

## 8. Decision Matrix

| Option | Effort | Risk | Token savings |
|--------|--------|------|---------------|
| A. Keep both, do nothing | 0 | ❌ UX stays confusing | 0 |
| B. Hide forensics, add scoped mode | Medium (2-3h) | Low | ~6x |
| C. Full merge + rename to advisor_run | High (4-6h) | Medium (breaking change) | ~6x |

**Recommended: B** — hide forensics, add `evidenceMode:"scoped"`, no rename.

---

## 9. Open Questions for PM

1. Keep tool name `parallel_composer_chain` or rename to `advisor_run`?
   - Rename = churn across 6 files, but cleaner name
   - Keep = no churn, name is "internal enough"

2. Should `batch_audit` mode still be accessible via the same tool, or completely internal?

---

## Current Truth Update — 2026-07-02

Implemented:
- `project_forensics_scan` is hidden from public MCP surface and kept internal.
- `batch_audit` exists and is PM-gated.
- `parallel_composer_chain` accepts/forwards scoped scan parameters in current code path.

Still partial:
- `evidenceMode: "scoped"` name was not adopted; current modes are `packet_only`, `project_evidence`, `hybrid` plus batch audit handler semantics.
- Scanner registry/block gating needs verification before broad claims.
- Forensics artifact migration/retention policy remains open.
- Normal composer MCP `evidenceMode` exposure should be either documented or removed.

*End of topic*
