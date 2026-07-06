# Context Budget

Manage LLM context and compression for governance work.

**Hard limit: 100K tokens.** CLI has no auto-compress — session ends when full.

## CLI vs VSCode

| Client | Auto-compress conversation | Workaround |
|--------|---------------------------|------------|
| VSCode | ✅ Yes | None needed |
| CLI | ❌ No | Keep sessions short, dispatch to composer, start fresh when heavy |

## Rules

- Before heavy LLM work: `governance_health_check()` → check compression cache.
- If input >10K tokens: `request_context_compaction(reason)`.
- Max 1x heavy processing per topic per session.
- Context lock: freeze context when dispatching; do not update assumptions until all roles complete.

## Practical Limits

- Do not stack multiple heavy analyses in one session without compaction.
- If composer chain grows beyond 3 roles, check health before continuing.
- Prefer `evidenceMode: "packet_only"` for fast passes; use `"project_evidence"` only when needed.
