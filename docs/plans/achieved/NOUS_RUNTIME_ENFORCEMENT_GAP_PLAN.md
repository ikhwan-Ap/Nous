# Nous Runtime Enforcement Gap Plan

> **Status:** ACHIEVED FOR MVP — runtime enforcement guardrails exist; hardening follow-ups remain  
> **Date:** 2026-06-17  
> **Scope:** Hermes / Nous runtime enforcement, governance MCP, Composer parallel pipeline  
> **Owner:** PM decision gate  
> **Mode:** Build mode — full implementation all phases

## 1. Goal

Make AGENTS.md rules become runtime-enforced behavior, not best-effort prompt instructions.

## Reconciliation 2026-06-25

Achieved evidence:

- MCP preflight enforcement exists via `enforceSignalToolPolicy()` in `hermes-mcp-server.ts`.
- `detectSignal()` and `deriveToolPolicy()` gate tools by signal tier.
- `request_context_compaction` MCP tool exists.
- `governance_health_check` exposes compression/cache readiness.
- tool output budget helpers exist in `lib/context-budget.ts`.
- parallel execution tests cover timeout/content parsing/durable artifacts.

Remaining follow-ups:

- stricter raw-output middleware coverage for every MCP response path.
- more negative tests around policy refusal and huge tool outputs.

## 2. Current Problems

### G-001 — Signal routing not hard-enforced
Agent can skip `detect_signal`. Light chat triggers heavy tools.

### G-002 — No agent-callable active compaction
No `compress_now()` tool. Agent cannot trigger compaction programmatically.

### G-003 — Compression cache not exposed/enforced
No hash-based cache. Same 100K input paid multiple times.

### G-004 — Tool output budget guard missing
`skill_view` produced ~105K chars entering raw context.

### G-005 — Parallel composer collector mislabels completed calls as timeout
Provider logs show models completed (35-55s), but `parallel_composer_chain` returns timeout.
**Root cause:** `llm.ts` fetch timeout 30s < actual completion time.
**Root cause:** `withTimeout` wraps entire `runComposerChain` including context building.
**Root cause:** Timeout timer not cleared when model resolves after timeout.
**Root cause:** Fallback result not promoted to `status: complete`.

### G-006 — Runtime enforcement incomplete
AGENTS.md is instruction text, not hard runtime guard.

### G-007 — Missing test coverage for timeout+fallback
`parallel-execution.test.ts` only tests happy path. No test for primary timeout + fallback success.

## 3. Target Runtime Behavior

### 3.1 Parallel composer correctness

```ts
type RoleResult = {
  role: 'architect' | 'planner' | 'reviewer' | 'audit' | 'qa';
  status: 'complete' | 'timeout' | 'error' | 'blocked' | 'parse_error';
  model: string;
  attemptedModels: string[];
  fallbackUsed: boolean;
  elapsedMs: number;
  summary: string | null;
  error?: string;
};
```

Rules:
- `timeout` only if no attempted model returned usable output.
- If fallback returns output, promote to `status: complete`.
- Clear timeout timers after model resolves.
- Structured parser failure = `parse_error`, not `timeout`.
- Aggregator must use successful fallback summary.
- Result reports attempted model timeline.

### 3.2 Tool output budget gate

```txt
if tool_output_chars <= 12K: pass through
else if <= 30K: summarize + artifact pointer
else: never inject raw, store artifact only
```

### 3.3 Signal preflight enforcement

```ts
const signal = await detectSignal(userInput);
const policy = deriveToolPolicy(signal);
if (!policy.allows(toolName)) {
  return lightweightRefusalOrDirectAnswer;
}
```

### 3.4 Compression cache

Cache key: `sha256(profile + session_id + tool_name + content_hash)`
- TTL: 24h
- Same content hash => reuse summary
- Never cache secrets raw

### 3.5 Agent-callable compaction

```ts
request_context_compaction({
  reason: string,
  targetRatio?: number,
  preserve?: string[]
})
```

## 4. Implementation Plan

### Phase 1 — Fix parallel collector (G-005)

**Files:**
- `architecture/scripts/hermes/lib/llm.ts`
- `architecture/scripts/hermes/lib/composer-chain.ts`
- `architecture/scripts/hermes/lib/aggregator.ts`

**Changes:**
1. `llm.ts:244` — Increase default timeout 30s → 75s
2. `llm.ts` — Track actual elapsed time per model call
3. `composer-chain.ts:70-82` — Refactor `withTimeout` to support cancellation
4. `composer-chain.ts:570-573` — Apply timeout only to `llm.chat()`, exclude context building
5. `composer-chain.ts` — Add `elapsedMs`, `attemptedModels`, `fallbackUsed` to result
6. `composer-chain.ts` — Promote fallback success to `status: complete`
7. `aggregator.ts` — Update `validResults` filter to include promoted fallbacks

**Tests:**
- Primary timeout + fallback success => `complete`
- Primary parse error + fallback success => `complete`
- All models timeout => `timeout`
- All roles timeout => aggregate `BLOCKED`

### Phase 2 — Add tool output budget guard (G-004)

**Files:**
- `architecture/scripts/hermes/hermes-mcp-server.ts`
- `architecture/scripts/hermes/lib/context-budget.ts` (update)

**Changes:**
1. Add `summarizeToolOutput()` function
2. Add `storeArtifact()` function
3. Add middleware in tool dispatch to check output size
4. Inject summary + artifact pointer instead of raw output

**Tests:**
- Small output unchanged
- Large output summarized
- Huge skill output blocked from raw context

### Phase 3 — Add signal preflight enforcement (G-001)

**Files:**
- `architecture/scripts/hermes/lib/orchestrator.ts`
- `architecture/scripts/hermes/hermes-mcp-server.ts`

**Changes:**
1. Add `deriveToolPolicy()` function
2. Add preflight check before heavy tool calls
3. Block `skill_view` and `compose_context` for SIGNAL_LIGHT

**Tests:**
- Greeting => no governance call
- Short question => direct answer
- RBAC question => governance allowed

### Phase 4 — Add compression cache (G-003)

**Files:**
- `architecture/scripts/hermes/lib/compression-cache.ts` (new)

**Functions:**
```ts
getCompressionCache(key): CacheEntry | null
putCompressionCache(entry): void
buildCompressionKey(input): string
```

**Tests:**
- Same hash => hit
- Expired => miss
- Changed content => miss

### Phase 5 — Add agent-callable compaction (G-002)

**Files:**
- `architecture/scripts/hermes/lib/context-budget.ts`
- `architecture/scripts/hermes/hermes-mcp-server.ts`

**Changes:**
1. Add `request_context_compaction()` function
2. Add MCP tool endpoint
3. Auto-compact when input > 50K tokens

**Tests:**
- Request below threshold => no-op
- Request above threshold => compacted
- Active todo preserved

### Phase 6 — Add missing tests

**Files:**
- `architecture/scripts/hermes/lib/__tests__/parallel-execution.test.ts`
- `architecture/scripts/hermes/lib/__tests__/context-budget.test.ts` (new)
- `architecture/scripts/hermes/lib/__tests__/compression-cache.test.ts` (new)

### Phase 7 — Integration & validation

**Commands:**
```bash
cd D:/App/laragon/www/JS-Project/hermes/architecture/scripts/hermes
npm run type-check
npm test -- parallel-execution
npm test -- context-budget
npm test -- compression-cache
```

## 5. Risk Register

| Risk | Mitigation |
|------|------------|
| R-001 Over-compression loses evidence | Store raw artifact; summary includes pointer |
| R-002 Signal classifier wrong | Conservative escalation for RBAC/payment/stock |
| R-003 Compaction breaks continuity | Preserve active task, PM decisions, blockers |
| R-004 Fallback hides bad primary | Report attemptedModels timeline |
| R-005 Artifact contains secrets | Redaction before storage; restricted path |

## 6. Acceptance Criteria

- [ ] `parallel_composer_chain` preserves completed fallback result
- [ ] Timeout result includes attempted model timeline
- [ ] `detect_signal` enforced before heavy tool/governance path
- [ ] `SIGNAL_LIGHT` prevents skill/context bloat
- [ ] Tool output > 12K summarized and stored as artifact
- [ ] 100K input triggers auto-compress or cache hit
- [ ] Agent can request compaction programmatically
- [ ] All targeted tests pass
- [ ] PM receives concise report: files changed, checks, remaining gaps

## 7. Execution Order

1. **Phase 1** — Fix parallel collector (most critical bug)
2. **Phase 2** — Tool output guard (stop token bleed)
3. **Phase 3** — Signal enforcement (prevent future drift)
4. **Phase 4** — Compression cache (avoid repeated cost)
5. **Phase 5** — Compaction tool (agent self-heal)
6. **Phase 6** — Tests
7. **Phase 7** — Validation + report

## 8. PM Decision

**Approved for full implementation.**

Scope: All phases 1-7
Files: ~15 files
No SmartPOS code edits
Restart MCP/gateway after patch
