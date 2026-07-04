# Hermes Judge Adjustment Production Hardening — 2026-07-04

Status: IMPLEMENTED / VALIDATED

## Scope

- `file_review` `judge=false` metadata and executor safety.
- `judgeMode=llm` explicit LLM judge path + degraded fallback metadata.
- `judgeMode=both` alias to hybrid.
- Judge input upgraded from summaries-only to normalized findings + coverage metadata.
- Conflict detection upgraded beyond findings-present boolean.
- Hidden scan cap raised/reported via effective coverage limits.

## Code changes

- `architecture/src/lib/tools/task-swarm.ts`
  - Added `TaskJudge` production metadata: `mode`, `judgeMode`, `skipped`, `degraded`, `fallbackUsed`.
  - Added `judgeHealth` aggregate counters.
  - `judge=false` still returns `pass/skipped`, but `aggregate.executorReady=false` when any task skipped judge.
  - `both` normalizes to `hybrid`.
  - LLM judge context includes normalized findings + coverage.
  - Conflict detection includes findings-present disagreement and severity disagreement.
  - Scan cap now clamps requested `maxFileChars` to 1k..16k instead of silently forcing 4k.
- `architecture/src/lib/composer/composer-judge-pool.ts`
  - Real LLM judge returns `mode=llm`.
  - Parse/call failures return degraded heuristic fallback with explicit reason.
- `architecture/src/mcp/tool-handlers.ts`
  - `file_review` response surfaces judge metadata.
- `architecture/src/lib/__tests__/task-swarm.test.ts`
  - Added production hardening assertions for skipped/degraded/fallback/cap behavior.

## Validation

- `node --import tsx --test "architecture/src/lib/__tests__/task-swarm.test.ts"` — PASS 14/14.
- `npm run typecheck` — PASS.
- `npm run build` — PASS.

## Runtime note

Post-restart MCP hardening probes:

- `task_swarm_1783141245381.json` — `judge=false` PASS: `judgeSkipped=true`, `judgeHealth.skippedTasks=1`, `executorReady=false`.
- `task_swarm_1783141268050.json` — `judgeMode=llm` PASS: `judgeEngine=llm`, `llmJudgedTasks=1`, no degraded fallback.
- `task_swarm_1783141297404.json` — found production gate bug: `verdict=needs_review` but `executorReady=true`.

Follow-up fix applied after that probe: `executorReady` now requires every task verdict to be `pass`. Unit validation still PASS 14/14 + typecheck + build.

Second follow-up after final probe: `task_swarm_1783141956287.json` still returned `executorReady=true` with one info finding and did not expose `judgeHealth.findingTasks`, proving opencode remained connected to an older MCP process. Code now also blocks executor readiness when any role returns findings.

Final post-reconnect acceptance: `task_swarm_1783142147676.json` PASS — one info finding produced `judgeHealth.findingTasks=1`, `aggregate.executorReady=false`, top-level `executorReady=false`, and no executor pack returned.

## Real MCP acceptance before hardening

- `judge=false`: `task_swarm_1783139082539.json` — pass/skipped worked.
- `judgeMode=llm`: `task_swarm_1783139168706.json` — real provider/judge path worked.
- `judgeMode=both`: `task_swarm_1783139214574.json` — hybrid trigger worked.

## Remaining policy note

`judge=false` is now safe for read-only inspection but not executor-ready. Use it only for debug/transport acceptance, not production execution gates.
