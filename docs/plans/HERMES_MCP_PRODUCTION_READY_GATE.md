# HERMES MCP / Evidence / Memory OS — Production-Ready Gate

**Date:** 2026-08-06 (closeout audit M)  
**Initiative:** `HERMES_MCP_EVIDENCE_MEMORY_OS_PLAN` → **`docs/plans/achieved/`** (ACHIEVED_CODE)  
**PM rule (HARD):** No MVP ship. Agents must not trust theater stubs as truth.  
**Evidence root:** `projects/hermes/runtime/evidence/mcp-os-audit/2026-08-06-triad/`  
**Status synthesis:** `GATE_STATUS_2026-08-06.md` · **Final:** `M_FINAL_PRODUCTION_AUDIT.md` (PASS_WITH_GAPS) · prior `I_PRODUCTION_CLOSEOUT_AUDIT.md`  
**Surface / happy path:** `docs/mcp/MCP_SURFACE_VS_PLAN.md` · `docs/mcp/MCP_HAPPY_PATH.md` · `docs/mcp/MCP_MEMORY_MIGRATION_OPS.md` · `docs/mcp/MCP_LAYER_FOLDERS.md`

### Evidence inputs merged

| File | Role |
|------|------|
| `D_AGENT_AGGREGATOR_ANTIHALU.md` | Aggregator anti-halu audit (present) |
| `D_P0_FIXES.md` | Dispatch `statusTool`→`job_status`; `not_found` percent null; `progressEstimated` |
| `E_PRODUCTION_READY_GAP.md` | Initial PARTIAL sign-off + Phase 1/2 gap |
| `E2_EVIDENCE_INSPECT_VERIFY.md` | `claimClass` conservatism verify |
| `F_PGBOUNCER_MULTILLM_AMPAS.md` | PgBouncer SKIP + aggregator ampas inventory |
| `F_P0_AGGREGATOR_HARDEN.md` | Conflict/timeout/degraded/auto-promote harden |
| `G_CONTEXT_TRUNCATION_COMPOSER.md` | Truncation + F-LLM-07 freeze honesty |
| `I_PRODUCTION_CLOSEOUT_AUDIT.md` | **Adversarial closeout** — scorecard + top-5 blockers for YES |

**Spot-check (live code, 2026-08-06):**
- `composer-dispatch.ts` / `executor-dispatch.ts` → `statusTool: 'job_status'`
- `evidence-inspect.ts` → default `claimClass=current_state` → `maySupportClaim=false`
- `job-status-facade.ts` → `not_found` → `percent: null`; `progressEstimated` when running estimate

---

## Verdict

| Scope | Verdict | Notes |
|-------|---------|-------|
| **Initiative overall** | **ACHIEVED_CODE / PARTIAL_OPS** | Code bar Done (M audit PASS_WITH_GAPS); PRODUCTION_READY=YES still needs PM sign-off |
| **Phase 1 (`job_status` + cancel + soft-deprecate)** | **PARTIAL** | Contracts/tests/docs largely meet bar; formal checklist sign-off open |
| **Phase 2 (`evidence_inspect`)** | **PARTIAL** | `claimClass` + tests + docs; formal Done unchecked until PM accepts checklist |
| **Phase 3 (`project_ensure`)** | **CODE LANDED** | PM waived wait-for-gate; formal Done open |
| **Phase 4 (`memory_*`)** | **CODE LANDED** | 6 tools + migration; apply SQL on runtime DB; formal Done open |
| **Phase 6 packaging / happy-path** | **DOCS LANDED** | Happy path + surface map + migrate ops; **≠ YES** |
| **Aggregator P0 (F top-5)** | **FIXED** | See §7.1 — conflict/timeout/degraded/auto-promote/progressEstimated |
| **Context truncation honesty** | **FIXED** (code) | `context-integrity` + aggregator/auto-promote block clean PASS |
| **Context lock / digest (F-LLM-07)** | **CLOSED (code)** | Async **team_review/execution/file_review/batch_audit**: disk snapshot at dispatch → `frozen:true` + digest + snapshotPath (+ `scan.fileBlocks` for per-file/batch slice); runner loads snapshot. Residual: mission/route metadata may be live; evidenceWorkers disabled under freeze — see G_CONTEXT. |
| **llm.ts silent context.slice** | **FIXED** | `prepareLlmContext` + `contextTruncated`/`degraded` on LlmResponse |
| **PLAN-003 js-tiktoken + honest compaction** | **FIXED** | BPE `countTokens`; do not fight tokenizer mid-edit |
| **staggerMs default (F-LLM-06)** | **FIXED** | Multi-role default **2000**ms; explicit `0` allowed |
| **PgBouncer** | **SKIP now** | Solo PM + 1 MCP stdio; session-mode only later if required |
| **Tool count / soft-deprecate** | **72 / 23** | Soft-deprecate live set size 23 (docs historically said 22) |

**PRODUCTION_READY?** **PARTIAL** — **not YES**. Do not mark YES without PM sign-off. Blockers (see `I_PRODUCTION_CLOSEOUT_AUDIT.md` top-5): formal checklist; runtime memory migration apply; memory ≠ PASS proof; freeze residual PM acceptance; Phase 5 / integration polish PM may require. F-LLM-07 async freeze **code CLOSED** for all four heavy modes (residual: mission/route live; evidenceWorkers disabled under freeze / `liveEvidenceAppended` gate). Full test suite **527/528** (one unrelated router fail — not MCP surface).

---

## 1. Production bar (non-negotiable)

A phase is **Done** only when **all** items below pass. “MVP landed”, “docs say prefer X”, or “facade exists” is **not** Done.

### 1.1 Stable agent-facing JSON contracts

- Contract version in tool description **and** payload where applicable (`job_status/v1`, `evidence_inspect/v1` via `contract` field).
- Agent enums mapped: `finished`→`succeeded`, `missing`→`not_found`; no mixed raw enums at the agent face.
- Aggregator-safe predictable fields; additive changes only within a version.

### 1.2 Terminal / stopPolling

- `terminal` / `stopPolling` true on every terminal path including `not_found` and cancel errors.
- `not_found`: do not retry forever; **percent must not look like success** (null, not 100).
- Running percent without measured work units must be flagged (`progressEstimated`) so aggregators do not treat it as completion.

### 1.3 Soft-deprecate = schema metadata **and** routing

| Layer | Required |
|-------|----------|
| Schema | `_meta['hermes/softDeprecated']=true` + `[SOFT-DEPRECATED …]` description prefix |
| Routing | AGENTS + clinerules + MCP_TOOL_ROUTING_GUIDE |
| Prefer | `_meta['hermes/preferTool']='job_status'` where applicable |
| Keep registered | Yes |

Targets: `browser_*` (12), `task_*` (9), `executor_list`, `feedback_rules`.

### 1.4 Anti-halu first-class (never soft-deprecate)

- `critique_answer`
- `retrieval_failure_message`

### 1.5 `evidence_inspect` honesty

- Read-only; `mustRevalidate: true` always.
- Default `claimClass=current_state` → **`maySupportClaim=false`**.
- `historical`/`planning` may set `maySupportClaim=true` only for promoted + `fresh|stale_risk` (supporting only).
- No fake freshness when promote/mtime metadata missing (`stale_risk`).
- Dual promote hint on every result.

### 1.6 Dual promote

- Composer/case → MCP `promote_to_evidence(caseId)`.
- DB executor/advisor → HTTP artifact promote.
- Enforced in **both** tool descriptions and inspect `dualPromoteHint`.
- Promote ≠ forever-true.

### 1.7 Tests

- Facade + cancel errorCodes + soft-deprecate meta + evidence_inspect claimClass paths.
- Aggregator harden: conflict-resolver, parallel-execution timeout, batch degraded≠pass.
- mcp-server routes present for `job_status`, `cancel_composer_job`, `evidence_inspect`.

### 1.8 Docs sync — single truth for tool count

- Live count: `REGISTERED_TOOL_COUNT` / `TOOLS.length` in `tool-schemas.ts` (**72** as of Phase 4+ packaging).
- Soft-deprecate: `SOFT_DEPRECATED_TOOLS.size` = **23**.
- AGENTS / clinerules / routing / master plan / happy path must agree.

### 1.9 Aggregator-safe errors

- `errorCode`: `not_found` | `cancel_unsupported` | `already_terminal`
- Always pair with `stopPolling` when terminal.

### 1.10 No Phase 4 memory as PASS proof

- Memory turn/checkpoint are continuity only (`memory_*`); never treat as live PASS / current-state proof.
- Checkpoint requires resolving evidence pointer (`evidence_inspect`); forget tools default off.
- Phase 4 **code landed** 2026-08-06; formal production-gate Done still open until checklist sign-off.

### 1.11 Phase Done = gate pass

Each phase Done requires: contract + tests + docs sync + no theater anti-halu + evidence file under `mcp-os-audit/`.

### 1.12 Aggregator honesty (post-F)

- Conflict / MIXED → never silent `PASS`.
- Timeout/error roles → not valid PASS fuel; aggregate `degraded` / `PASS_WITH_GAPS`.
- Truncated/clipped context → no clean PASS; no auto-promote.
- Auto-promote only clean unanimous PASS + quality≥70 + no degraded/conflicts/timeouts.

---

## 2. Gate checklist

```text
[x] Contract version documented (tool desc + payload/routing) — job_status/v1, evidence_inspect/v1, project_ensure/v1, memory_*/v1
[x] Agent enums mapped (no raw finished/missing at face)
[x] terminal/stopPolling correct; not_found percent null
[x] Soft-deprecate in schema _meta AND routing (live set size = 23)
[x] Dual promote in promote_to_evidence + inspect
[x] critique_answer + retrieval_failure_message still Core (never soft-deprecate)
[x] Unit tests green for phase surface (+ aggregator harden + context-truncation + tokenizer)
[ ] Full repo test suite all green (527/528 — project-context-router manual override fail unrelated to MCP gate)
[x] Tool count single-truth synced (TOOLS.length=72; soft-deprecate=23)
[x] errorCode on cancel_unsupported / already_terminal / not_found (unit; handler integration smoke optional RB-14)
[x] evidence_inspect: current_state → maySupportClaim=false
[x] No Phase-4-memory-as-PASS; no fake freshness; mayTreatAsPassProof=false on recall
[ ] memory_hybrid.sql applied on runtime Postgres (ops — MCP_MEMORY_MIGRATION_OPS.md)
[x] Aggregator P0: conflict/timeout/degraded/auto-promote (F_P0)
[x] llm.ts silent context.slice → contextTruncated/degraded (2026-08-06)
[x] staggerMs multi-role default 2000 (F-LLM-06)
[x] Context lock lite: intentDigest + in-process pin (F-LLM-07 lite)
[x] Context lock full freeze at async dispatch (F-LLM-07) — CLOSED (4 modes; G-CTX-10 residual documented)
[ ] PM accepts freeze residual (mission/route live metadata) OR waives in writing
[ ] Phase 5 async progress polish (workUnits coverage) — PARTIAL; PM decides if YES blocker
[ ] post_tool selective retain — NOT SHIPPED (Chronalyn parity gap; hooks = stubs)
[ ] Formal PM checklist sign-off → Phase 1–4 Done (reject MVP / “landed” language)
[ ] Closeout audit I accepted + WORKSPACE waiting-on-PM only
[ ] PRODUCTION_READY=YES (only after all unchecked PM/ops items above)
```

---

## 3. Phase 1 gap results

| ID | Item | E audit | After D_P0 + docs sync | Now |
|----|------|---------|------------------------|-----|
| P1-F01 | Soft-deprecate schema `_meta` | FAIL→PASS | PASS | **FIXED** |
| P1-F02 | Soft-deprecate routing | PASS | PASS | **FIXED** |
| P1-F03 | terminal/stopPolling + not_found percent | PARTIAL | PASS (`percent` null; `progressEstimated`) | **FIXED** |
| P1-F04 | `job_status/v1` in description | FAIL→PASS | PASS | **FIXED** |
| P1-F05 | Cancel `errorCode` | FAIL→PASS | PASS | **FIXED** |
| P1-F06 | Dual promote on `promote_to_evidence` | FAIL→PASS | PASS | **FIXED** |
| P1-F07 | Facade/unit tests | PARTIAL→PASS | PASS | **FIXED** |
| P1-F08 | mcp-server cancel/`job_status` wire | PASS | PASS | **FIXED** |
| P1-F09 | Tool count single-truth (now 72) | FAIL→PASS | PASS | **FIXED** (count grew with Phase 3/4 tools) |
| P1-F10 | executor/composer dispatch → `job_status` | FAIL | PASS (D_P0) | **FIXED** |
| P1-F11 | Anti-halu first-class | PASS | PASS | **FIXED** |
| P1-F12 | Phase marked Done without gate | FAIL | OPEN | **OPEN** — plan must say gate, not MVP |

**Phase 1 gate:** **PARTIAL** — code/docs bar met; remaining = formal checklist sign-off (P1-F12).

---

## 4. Phase 2 gap results

| ID | Item | Result |
|----|------|--------|
| P2-F01 | Implemented + wired | **FIXED** (handler + mcp-server + schema) |
| P2-F02 | Conservative `maySupportClaim` | **FIXED** (E2: default current_state → false) |
| P2-F03 | `mustRevalidate` always true | **FIXED** |
| P2-F04 | Contract field on payload | **FIXED** (`contract: evidence_inspect/v1`) |
| P2-F05 | Unit tests | **FIXED** |
| P2-F06 | Docs/routing/AGENTS mention inspect | **FIXED** |
| P2-F07 | Master plan Phase 2 checkbox | **OPEN** — unchecked until formal gate PASS |
| P2-F08 | `D_AGENT_AGGREGATOR_ANTIHALU.md` | **FIXED** — file present; D_P0 merged |

**Phase 2 gate:** **PARTIAL** — code + docs meet bar; keep unchecked until PM accepts full checklist.

---

## 5. Hardening backlog

### P0 (remaining for Phase 3 unlock)

1. Formal PM/gate checklist sign-off for Phase 1+2 (reject MVP Done language) — **OPEN**.
2. Context lock / digest at async dispatch (F-LLM-07) — **CLOSED (code)**: team_review/execution/file_review/batch_audit disk snapshot at dispatch → runner loads; residual risks documented in G_CONTEXT (mission/route live; evidenceWorkers disabled under freeze).
3. **OR** PM waives remaining items **in writing** before Phase 3.

### P0 CLOSED (do not re-open without regression)

1. Soft-deprecate schema `_meta` + routing + tool count (live **72**; soft-deprecate **23**).
2. Dispatch `statusTool: job_status`; `not_found` percent null; `progressEstimated` contract.
3. `evidence_inspect` claimClass conservatism (E2).
4. Aggregator: conflict→PASS, timeout-as-valid, degraded batch pass, auto-promote pollution (F_P0).
5. Truncation → no clean PASS / no auto-promote (`context-integrity` + aggregator + promote gate).
6. `llm.ts` silent context slice → honesty flags (prepareLlmContext).
7. `staggerMs` multi-role default 2000 (F-LLM-06).
8. Context lock **lite** (intentDigest + in-process pin).
9. PLAN-003 js-tiktoken BPE + honest compaction (`contextTruncated`/`degraded`).
10. Context lock **full async freeze** (F-LLM-07) — disk snapshot at dispatch for team_review/execution/file_review/batch_audit.

### P1

1. Routing guide: full `job_status/v1` + `evidence_inspect/v1` field tables + errorCode table.
2. Handler/integration smoke for cancel errorCodes (beyond unit facade).
3. Document `progressEstimated` in AGENTS poll guidance. **DONE**.
4. Ensure list-mode `job_status` responses stay aggregator-safe (no raw finished).
5. Default `staggerMs` 2000–5000 for multi-role fan-out (F-LLM-06). **DONE** (default 2000 multi-role).
6. Write `G_CONTEXT_TRUNCATION_COMPOSER.md` audit artifact — **DONE** (2026-08-06); code harden + tests 14/14.
7. Re-land PLAN-003 tiktoken + honest compaction — **DONE** (2026-08-06).

### P2

1. Optional JSON `contractVersion` alias on `job_status` payload.
2. Real executor cancel or permanent `cancel_unsupported` as stable API.
3. **App DB pool consolidation** (F-DB-01) — P2 backlog only; PgBouncer SKIP now / session-mode later if required.
4. Phase 4 memory only after inspect + bootstrap gates; never as PASS proof.
5. F-DB-02 silent persist, F-LLM-08 token cost, F-LLM-10 dual writer, F-LLM-12 learning without gate.

---

## 6. PM language

| Phrase | Allowed? |
|--------|----------|
| “Gate PASS with tests + docs sync” | Yes |
| “Good enough / MVP then harden” | **No** |
| “Soft-deprecate docs-only” | **No** |
| “maySupportClaim true for current_state” | **No** |
| “Memory proves PASS” | **No** |
| “Aggregator P0 closed ⇒ PRODUCTION_READY=YES” | **No** — need formal Phase 1/2 Done + §8 |
| “Clean PASS with contextTruncated” | **No** |

---

## 7. Ops: PgBouncer + multi-LLM aggregator (Agent F)

**Evidence:** `F_PGBOUNCER_MULTILLM_AMPAS.md` · `F_P0_AGGREGATOR_HARDEN.md`

| Topic | Gate rule |
|-------|-----------|
| **PgBouncer (now)** | **SKIP** — do **not** install for solo PM + 1 MCP stdio |
| **PgBouncer (later)** | **session-mode only** if multi-process / connection errors require it; transaction mode = FAIL |
| **App pool consolidation** | **P2 backlog only** — not a P0 ship gate; prefer before PgBouncer if scaling |
| **Aggregator PASS** | **FAIL** if from conflict majority, timeout-as-valid, or degraded judge theater |
| **Auto-promote** | Must not fire on conflicts / degraded / timeout roles / truncated context; quality≥70 alone insufficient |
| **`progressEstimated`** | Treating estimated `%` as completion = **FAIL** |
| **`staggerMs=0`** | **FIXED default** — multi-role default 2000ms; explicit 0 still allowed |

### 7.1 F top-5 ampas — locked status

| ID | Ampas | Sev | Status | Notes |
|----|-------|-----|--------|-------|
| **F-LLM-02** | Conflict majority → PASS | P0 | **FIXED** | `resolveConflicts` never PASS on conflicts; → `NEEDS_PM_REVIEW` |
| **F-LLM-03** | Timeout promoted to valid | P0 | **FIXED** | Timeouts out of `validResults`; → `PASS_WITH_GAPS` + `degraded` |
| **F-LLM-01** | Judge theater / degraded PASS | P0 | **FIXED** | Batch `finalJudge.degraded` forces off `pass` → `needs_review` |
| **F-LLM-05** | Auto-promote pollution | P0 | **FIXED** | `shouldAutoPromoteParallelAggregate` hard gate (+ contextTruncated) |
| **F-LLM-04** | Fake progress percent | P1 | **FIXED** | Facade flag + AGENTS/routing: do not treat estimated % as done |

**OPEN (gated backlog):** F-DB-01 pool sprawl (P2), F-DB-02 silent persist, F-DB-03 connection storm at scale, F-LLM-08 token cost, F-LLM-10 dual writer, F-LLM-12 learning without gate. Optional: disable auto-promote entirely (PM-only). F-LLM-06 stagger default **FIXED**. F-LLM-07 async freeze **CLOSED (code)** — all 4 modes frozen; residual mission/route live + evidenceWorkers disabled under freeze (documented, not faked).

---

## 8. Phase 3 block (HARD)

**PM waiver (2026-08-06):** PM waived wait-for-gate PASS in writing (this session). Phase 3 `project_ensure` **code landed** (`project_ensure/v1`). Phase 4 memory hybrid **code landed** same day (`memory_*`, `REGISTERED_TOOL_COUNT=72`). Phase 6 packaging **docs landed** (`MCP_HAPPY_PATH.md`, `MCP_SURFACE_VS_PLAN.md`, `MCP_MEMORY_MIGRATION_OPS.md`). Formal production-gate **Done** / **PRODUCTION_READY=YES** still requires checklist sign-off (not auto-Done from packaging).

**Original unlock criteria (historical):**

1. Remaining Phase 1/2 formal checklist items are **PASS** (especially P1-F12 / P2-F07 Done checkboxes), **and**
2. Context lock / digest (F-LLM-07) is **closed** — async disk freeze for team_review/execution/file_review/batch_audit (residual risks documented; never fake frozen:true).

**OR** PM waives the above **in writing** in WORKSPACE / plan. ← **invoked 2026-08-06**

Aggregator conflict/timeout/degraded/auto-promote P0s are **already FIXED** (F_P0) — they are not the Phase 3 blocker anymore. Truncation→PASS theater is **FIXED**. llm silent slice + stagger default + PLAN-003 tiktoken/honest compaction **FIXED** (2026-08-06). F-LLM-07 async freeze **CLOSED (code)** 2026-08-06. Remaining formal items without treating Phase 3 as Done: formal sign-off (+ apply memory SQL on runtime DB).

---

*Refs: `TRIAD_AUDIT_SYNTHESIS.md`, `achieved/HERMES_MCP_EVIDENCE_MEMORY_OS_PLAN.md`, `job-status-facade.ts`, `evidence-inspect.ts`, `project-ensure.ts`, `tool-schemas.ts`, `conflict-resolver.ts`, `aggregator.ts`, `context-integrity.ts`, triad evidence D/E/E2/F/G/M*
