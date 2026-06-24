# Hermes Progress Map — 2026-06-06

## Current Verdict

```txt
Hermes is usable as a development-mode PM/control assistant.
It is not ready for Phase 4 runtime automation yet.
```

Current mode:

```txt
Phase 0-2: PASS
Phase 3: COMPLETE (3A+3B+3C baseline sample PASS)
Phase 4 Policy Matrix: APPROVED_WITH_CONDITIONS
Phase 4 Runtime: NOT_ENABLED
P-002 Raw RAG: ACTIVE with authority filter (108 searchable files)
P-003 Autonomous execution: BLOCKED
```

## 1. Stable Foundation

| Area | Status | Evidence | Notes |
|---|---|---|---|
| Telegram/assistant controller | Stable for limited use | `telegram-assistant.ts`, `lib/commands.ts`, `lib/llm.ts`, `lib/rag-format.ts`, `lib/raw-rag.ts`, `lib/metadata-source.ts`, `lib/brief-curated.ts`, `lib/gate.ts`, `lib/action-gate.ts`, `lib/intent.ts`, `lib/reports.ts`, `npm run typecheck` PASS | Active controller uses `grammy`; legacy Telegraf removed; controller split now below 700 lines |
| Markdown state/dashboard | Stable enough | `ACTIVE_STATE.md`, `HERMES_DASHBOARD.md`, `TASK_LEDGER.md` | Needs pruning over time, but usable |
| Metadata scaffold/query | Stable | `metadata-scaffold.ts`, `metadata-query.ts`, DB-backed query reports | Authority-aware source lookup works |
| Phase 2 event/canonical state | Stable scaffold | `phase2-event-dry-run.ts`, `phase2-sql-dry-run.ts`, `phase2-db-validate.ts` | DB validate PASS: eventCount=5, caught_up, rawContentIngested=false |
| SQL safety baseline | Stable after audit fix | `architecture/db/schema.sql`, `phase2_event_store_migration.sql` | `project_id NOT NULL REFERENCES projects(id) ON DELETE CASCADE` aligned for phase2 tables |
| Limited/curated RAG | Stable as controlled retrieval | `limited-rag-answer.ts`, `phase3-curated-answer.ts`, `/curated` | Good fallback when raw RAG answer quality is noisy |
| Raw RAG P-002 | Usable with constraints | Batch 1+2 = 108 searchable files | Authority filter active; unrestricted raw RAG still blocked |
| Agent Control Layer v0.2 | Stable as planning/control layer | C-013/C-014 missions, agent registry | Multi-agent proven as read-only/planning flow |
| Mission boundary | Stable | `HERMES_MISSION_BOUNDARY.md` | Prevents SmartPOS execution drift (C-016 blocked) |

## 2. Half-Built but Safe

| Area | Status | Why Safe | Remaining Work |
|---|---|---|---|
| `/rag <topic>` raw answer | Working; summary/detail/sources modes added | Read-only, authority-filtered, no DB writes; sources mode is LLM-free | Optional: source confidence scoring, multi-topic disambiguation |
| Phase 4 runtime | Designed but OFF; **dry-run harness + cockpit ACTIVE** | Runtime NOT_ENABLED, P-003 blocks autonomous action; `lib/policy-matrix.ts` + `phase4-runtime-dry-run.ts` + Telegram `/policy*` evaluate proposed actions against the 13-policy matrix without executing | Optional: policy eval history, coverage detail per source |
| Test framework | Minimal ACTIVE | `npm test` via `node:test`+tsx; 21 tests PASS (policy-matrix, action-gate, intent) | Expand to reports/raw-rag if behavior risk grows |
| Agent handoff pipeline | Proven manually | Briefs/handoffs/verdicts work | Needs cleaner template adoption and smaller artifacts |
| BMAD compatibility | Sandbox only | Hermes governance wins | Keep as adapter, not primary workflow |
| Batch 2 companion context | Active as companion | No restricted raw embedding | Needs PM review for 19 hard-blocked + 1 smoke-blocked item |
| Smoke/autonomous test registry | Partial pass | Approved tests only | Visual/browser smoke waits for frontend/admin runtime approval |
| DB persistence | Safe for Phase 2 canonical state | ROLLBACK exec PASS + validate PASS | No raw MD import; no Phase 4 runtime writes yet |

## 3. Misleading / Noisy Areas

| Item | Problem | Recommended Treatment |
|---|---|---|
| `telegram-assistant.ts` | Reduced to ~527 lines; command routing, LLM client, RAG formatter, raw RAG Batch 1/2, metadata/source validators, brief/curated, gate, action gate, fallback intent, and status/readiness reports extracted | Keep as wiring/bot glue; avoid reintroducing monolith logic |
| `HERMES_COMMAND_AUDIT.md` | Large command log; useful but noisy for context | Keep as audit log, do not feed by default into prompts |
| Old mission docs C-013/C-014/C-015 | Can mislead agents into SmartPOS execution | Treat as closed evidence only; default Hermes work must not reopen them |
| C-016 backlog | Product execution item, not Hermes framework | Keep blocked until explicit PM activation |
| `main: index.js` in package.json | Points to absent file | Low-risk cleanup later: remove or point to active entry |
| Historical references to `telegram-bot.stub.ts` | Old evidence refers to removed file | Leave historical docs unless actively archiving; do not recreate Telegraf |
| Policy codes (`P-009`, `P-003`, `P-002`) in user-facing output | Human user must read docs to understand code | Always expand code in `/rag` and Telegram answers |
| Raw RAG metadata header | Too technical for user-facing answer | Use compact semantic headers; source dump only on explicit `/rag detail` later |

## 4. Best Next Build Step Before Phase 4 Runtime

### Completed: Command Registry Refactor — Steps 1-4

```txt
Status: DONE (behavior-preserving)
Goal: split command routing out of answer() without changing Phase 4 runtime status.
Risk handled: medium.
Result: safer command routing layer exists before Phase 4 runtime.
```

Completed scope:

1. Created `architecture/scripts/hermes/lib/commands.ts`.
2. Added `CommandHandler`, `CommandResult`, `GateType`, and `resolveCommand()`.
3. Moved command routing for steps 1-4 into `commandRegistry`.
4. Preserved current try/catch and audit behavior.
5. Kept all gates explicit: `READ_CONTEXT`, `WRITE_TASK`, `WRITE_DECISION`.
6. Did not enable Phase 4 runtime.
7. Did not add SmartPOS implementation behavior.

Extraction status:

| Step | Handler group | Risk | Status |
|---|---|---|---|
| 1 | Static/help/status/readiness wrappers | Low | DONE |
| 2 | Validate commands (`validate all`, `validate rag`, `validate source`, etc.) | Low-medium | DONE |
| 3 | Source/brief/curated/rag handlers | Medium | DONE |
| 4 | Task/decision-writing handlers | Higher; preserve gates carefully | DONE (`/task` only; fallback decisions unchanged) |
| 5 | Fallback intent classifier | Higher; do last | DONE (`lib/intent.ts` classify+response; `lib/gate.ts`, `lib/action-gate.ts`, `lib/reports.ts` also extracted; controller ~527 lines) |

Verification result:

```txt
npm.cmd run typecheck: PASS
npm.cmd run phase2:sql:dry-run: PASS
npm.cmd run phase2:db:validate: PASS (eventCount=5, projection_status=caught_up, rawContentIngested=false)
npm.cmd run assistant:dry -- status: PASS
npm.cmd run assistant:dry -- validate all: PASS
npm.cmd run assistant:dry -- "rag stock": PASS
npm.cmd run assistant:dry -- "curated stock": PASS
npm.cmd run assistant:dry -- "source stock": PASS
npm.cmd run assistant:dry -- "brief rbac": PASS
npm.cmd run phase4:runtime:dry-run: PASS (7 cases, runtime NOT_ENABLED, autonomous BLOCKED)
npm.cmd test: PASS (21 tests)
npm.cmd run assistant:dry -- "policy sources enable phase 4 runtime": PASS
npm.cmd run assistant:dry -- "policy plan stock final cutover": PASS
npm.cmd run assistant:dry -- "policy export read-only audit rbac": PASS
npm.cmd run assistant:dry -- "coverage": PASS
```

Manual Telegram smoke after refactor:

```txt
/status
/readiness
/validate all
/rag stock
/curated stock
/source stock
/brief rbac
```

## 5. Do Not Start Yet

```txt
- Do not enable Phase 4 runtime.
- Do not run autonomous actions / auto-fix.
- Do not import raw markdown into PostgreSQL canonical state.
- Do not start C-016 without explicit PM activation.
- Do not reopen C-013/C-014/C-015 as active SmartPOS execution.
- Do not re-add Telegraf.
```

## 6. Recommended Development Path From Here

### Next Best Step: LLM Usage Policy + RAG UX Split

```txt
Goal: make Hermes clearer before adding more intelligence.
Current fact: only /rag calls LLM. Status/readiness/validate/source/brief/curated are deterministic or template/metadata based.
Risk: low-medium.
```

Build sequence:

| Step | Work | Status | Why |
|---|---|---|---|
| A | Extract LLM client from `telegram-assistant.ts` to `lib/llm.ts` | DONE | Centralize provider/model/routing and stop LLM logic from living inside Telegram controller |
| B | Extract RAG formatter to `lib/rag-format.ts` | DONE | User-facing output needs consistent semantic formatting and policy-code expansion |
| C | Extract raw RAG Batch 1/2 handlers to `lib/raw-rag.ts` | DONE | Stop raw RAG retrieval/prompt assembly from living inside Telegram controller |
| D | Extract metadata/source validators to `lib/metadata-source.ts` | DONE | Keep Postgres source graph logic out of Telegram controller |
| E | Add explicit command modes: `/rag stock`, `/rag detail stock`, `/rag sources stock` | DONE | Separate executive summary from evidence dump |
| F | Add `LLM_USAGE_POLICY.md` | DONE | Document which commands may call LLM, which must stay deterministic, and why |
| G | Keep `/curated`, `/source`, `/brief`, `/validate` deterministic | ACTIVE RULE | They are safer anchors when raw RAG gets noisy |

### After That

```txt
Phase 4 cockpit dan harness sudah aktif (no runtime enable).
  - Telegram: /policy <action>, /policy sources, /policy plan, /policy export, /coverage
  - npm run phase4:runtime:dry-run, npm test (21 tests PASS)
  - Export PM eval ke projects/my-monorepo/phase4_policy_eval_latest.json
Polish opsional:
  - history/log eval policy
  - coverage detail per source (per file)
  - tambah test untuk reports/raw-rag jika risiko behavior naik
```

Not recommended yet:

```txt
Enable Phase 4 runtime.
```
