# HANDOFF — Nous/Hermes Bridge Integration & Metadata Seeding (2026-06-08)

**Date:** 2026-06-08
**Status:** IN PROGRESS → PM final gate for next steps
**Mode:** Hermes governance workspace + Nous hybrid bridge
**Phase:** Phase 1-5 COMPLETE (254 tests PASS); metadata 1000 paths seeded to PostgreSQL

---

## 1. Summary

This session integrated the Nous hermes-agent runtime with the Hermes TS governance project, resolved MCP bridge failures, and seeded 1000 metadata paths into PostgreSQL. Telegram gateway configuration updated with governance rules. PM (the user) is the final gate.

---

## 2. Changes Made

### A. Nous Config (`%LOCALAPPDATA%\hermes\config.yaml`)

| Change | Details |
|--------|---------|
| `context.files` | Added `AGENTS.md` from Hermes project as governance prompt |
| `telegram.channel_prompts.default` | Injected hard rules: classify_project_context, governance_memory_search, action_gate, posture_footer |
| `skills.guard_agent_created` | `false` → `true` (block auto-created skills) |
| `mcp_servers.hermes-governance` | Fixed `type: local`, added `cwd`, `NODE_ENV`, changed command to `C:\hermes-mcp\mcp-server-wrapper.bat` (path without spaces) |
| `telegram.allowed_chats` | Added `-5246172236,1656895184` (PM user) |

### B. Nous Skill (`%LOCALAPPDATA%\hermes\skills\hermes-governance\SKILL.md`)

Created comprehensive governance skill with:
- 7 hard rules (classify, reconcile, task_index, registry_lookup, posture_footer, action_gate, evidence preference)
- ID collision disambiguation (critical: T045 vs T-045)
- RBAC / UI code analysis workflow
- MCP fallback instructions (file direct-read when bridge offline)
- Pitfall notes (read_file blocks after 3 repeated reads)

### C. MCP Bridge Fix

| Issue | Resolution |
|-------|------------|
| WinError 2 (file not found) | Use wrapper with deterministic local runtime path; verify `node_modules\.bin\tsx.cmd` exists |
| Path truncation (80 char limit) | Used path without spaces: `C:\hermes-mcp\` instead of `D:\App\laragon...` |
| `npx` inaccessible from Python subprocess | Wrapper calls `node.exe` directly + `tsx` via absolute path |

### D. Metadata Seeding to PostgreSQL

| Script | Result |
|--------|--------|
| `metadata_scaffold_seed.sql` | Changed `ROLLBACK` → `COMMIT` (line 167); 30 paths hermes-mapping inserted |
| `registry-db-seed.ts` (NEW) | Parsed `registry_split/*.yaml` → 1000 paths inserted to `document_metadata` |
| `npm run registry:seed` | **1000 paths seeded** (allow_default=7, allow_task_specific=835, block_default=158) |

### E. Hermes TS Project Files

| File | Change |
|------|--------|
| `package.json` | Added `registry:seed` script |
| `ACTIVE_STATE.md` | Updated: Phase 1-5 COMPLETE, metadata_seed COMMITTED |
| `.env` | `HERMES_RUNTIME_ENABLED=true` (already set), `HERMES_AUTONOMOUS_ENABLED=false` |

---

## 3. Verification Status

| Check | Status |
|-------|--------|
| `npm run typecheck` | ✅ PASS (0 errors) |
| `npm test` | ✅ 254 PASS, 0 fail |
| `phase2:db:validate` | ✅ PHASE2_EVENT_STORE_COMMIT_PASS |
| MCP server manual test | ✅ `hermes-mcp ready (project=my-monorepo, root=...)` |
| Registry seed | ✅ 1000 paths in PostgreSQL `document_metadata` |
| Nous gateway restart | ⚠️ Requires PM to run `hermes gateway stop/start` |
| Telegram test (`/new` then `SmartPOS`) | ⚠️ Pending PM test |

---

## 4. Remaining / Blocked

| Item | Status | Blocker |
|------|--------|---------|
| Telegram gateway live test with governance | PENDING | PM needs to run `hermes gateway start` |
| MCP bridge auto-reconnect on Nous side | PENDING | May still fail; file-read fallback works |
| `HERMES_ADVISOR_IN_CHAT=true` | PENDING | PM decision (latency tradeoff) |
| T-091 Phase 5.1 per-entry metadata | PENDING | ~950 paths need per-file sensitivity in YAML stubs |
| T-090 composer wire to Telegram | COMPLETE (behind flag, default off) | |

---

## 5. Next Steps (PM Decision Required)

1. **Restart Nous gateway:** `hermes gateway stop` → `hermes gateway start`
2. **Test Telegram:** Send `/new` then `SmartPOS status` → expect project-specific answer (not general knowledge)
3. **Enable composer (optional):** Set `HERMES_ADVISOR_IN_CHAT=true` in `.env` for multi-LLM pipeline
4. **Populate YAML stubs:** Run script or manual entry for remaining ~950 per-path metadata

---

## 6. Guardrails

- `HERMES_AUTONOMOUS_ENABLED=false` (unchanged)
- `writeAccess=false` (unchanged)
- PM = final gate for all WRITE actions
- High-risk actions (stock cutover, RBAC change, etc.) BLOCKED per policy matrix P-001..P-013

---

## 7. Files Touched

```
%LOCALAPPDATA%\hermes\config.yaml                          (Nous config)
%LOCALAPPDATA%\hermes\skills\hermes-governance\SKILL.md   (Nous skill)
C:\hermes-mcp\mcp-server-wrapper.bat                      (MCP wrapper)
D:\App\laragon\www\JS-Project\hermes\.env                  (env)
D:\App\laragon\www\JS-Project\hermes\package.json            (npm scripts)
D:\App\laragon\www\JS-Project\hermes\ACTIVE_STATE.md       (status)
D:\App\laragon\www\JS-Project\hermes\projects\my-monorepo\metadata_scaffold_seed.sql
D:\App\laragon\www\JS-Project\hermes\architecture\scripts\hermes\registry-db-seed.ts (NEW)
```

---

## 8. Handoff Sign-off

**Agent:** opencode (Hermes governance workspace)
**Session date:** 2026-06-08
**Status:** Handoff complete, PM gate active
**Verdict:** All governance configs updated. Metadata seeded. Awaiting PM test/activation.
