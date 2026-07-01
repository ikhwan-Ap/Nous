# PLAN-003: js-tiktoken Integration + Smart Chunking

Status: DONE
Created: 2026-06-28
Completed: 2026-06-28
Owner: PM (via Nous)

## Problem
MCP responses accumulate 14-17k tokens. Current compaction (head/tail truncation) drops middle evidence. Token estimation uses bytes/4 heuristic (±30% inaccurate).

## Solution
Replace heuristic token counting with js-tiktoken BPE. Replace brutal compaction with priority-aware section-based chunking.

## Phase 1: Token Estimation (js-tiktoken)
- [x] Install js-tiktoken dependency
- [x] Create `architecture/scripts/hermes/lib/tokenizer.ts` — singleton BPE tokenizer with heuristic fallback + shared `trimContextByTokens()`
- [x] Replace `estimateTokens()` in `lib/context-builder.ts:27`
- [x] Replace `estimateContextSize()` in `lib/context-budget.ts:87`

## Phase 2: Smart Compaction/Chunking
- [x] Upgrade `requestContextCompaction()` in `lib/context-budget.ts:228` — priority-aware block split, preserve authority/override/repo-map
- [x] Replace `.slice(0, maxContextChars)` in `lib/advisor-loop.ts:146` — `trimContextByTokens()` from tokenizer
- [x] Replace `.slice(0, routeBudget)` in `lib/advisor-loop.ts:406` — `trimContextByTokens()`
- [x] Replace `.slice(0, maxContextChars)` in `lib/composer-chain.ts:278,656` — `trimContextByTokens()`
- [x] Upgrade `chunkText()` in `mcp/tool-handlers.ts:122` — token-aware paragraph-based chunking
- [x] Fix `summarizeContextChunks()` chars→tokens conversion
- [x] Keep SSE `chunkText()` in `hermes-v2-server.ts:862` as char-based (no change — streaming)

## Phase 3: Verification
- [x] Token count accuracy: BPE 9 tokens vs heuristic 12 for code (33% improvement)
- [x] Compaction: 2493→1575 tokens (37% reduction), all 3 high-priority sections preserved
- [x] Typecheck passes clean
- [x] DRY: `trimContextByTokens` extracted to shared `tokenizer.ts`

## Files Changed
| File | Change |
|------|--------|
| `lib/tokenizer.ts` | **NEW** — BPE tokenizer + `trimContextByTokens()` |
| `lib/context-builder.ts` | `estimateTokens()` → `countTokens()` |
| `lib/context-budget.ts` | `estimateContextSize()` → `countTokens()`, `requestContextCompaction()` rewritten |
| `lib/advisor-loop.ts` | `.slice()` → `trimContextByTokens()` (2 spots) |
| `lib/composer-chain.ts` | `.slice()` → `trimContextByTokens()` (2 spots) |
| `mcp/tool-handlers.ts` | `chunkText()` token-aware, chars→tokens conversion in `summarizeContextChunks()` |
| `package.json` | +js-tiktoken |
| `docs/plans/PLAN-003-tiktoken-chunking.md` | **NEW** — this plan |

## Integration Points (10 total)
| # | File | Line | Current | Target |
|---|------|------|---------|--------|
| 1 | lib/context-builder.ts | 27 | estimateTokens() = bytes/4 | js-tiktoken BPE |
| 2 | lib/context-budget.ts | 87 | estimateContextSize() = bytes/4 | js-tiktoken |
| 3 | lib/context-budget.ts | 228 | requestContextCompaction() = head/tail | priority-aware section split |
| 4 | lib/context-builder.ts | 36 | buildStructuredContext() paragraph trunc | accurate budget allocation |
| 5 | lib/advisor-loop.ts | 146 | .slice(0, maxContextChars) | token-aware trim |
| 6 | lib/advisor-loop.ts | 406 | .slice(0, routeBudget) | token-aware trim |
| 7 | lib/composer-chain.ts | 278 | .slice(0, maxContextChars) | token-aware trim |
| 8 | mcp/tool-handlers.ts | 122 | chunkText() = fixed chars | token-aware chunks |
| 9 | mcp/tool-handlers.ts | 130 | summarizeContextChunks() uses #8 | token-aware + preserve priority |
| 10 | hermes-v2-server.ts | 862 | chunkText() SSE streaming | NO CHANGE (keep char-based) |

## Risks
| Risk | Severity | Mitigation |
|------|----------|------------|
| js-tiktoken init failure | Medium | Fallback to old heuristic |
| Compaction refactor breaks MCP contract | High | Same I/O types, only internal logic change |
| SSE streaming affected | High | SSE stays char-based, no change |
| Context section parsing from raw string | Medium | Accept TrimmedContext when available |

## Dependency
+1: js-tiktoken (MIT, 6M weekly downloads)
