# Nous Desktop & ACP Plan — Monitoring Schedule & Orchestration Runbook

- **Owner:** Outer Aggregator / Scheduler (acting on [`PLAN.md`](./PLAN.md))
- **Authority Model:** Adit (PM) -> Outer Aggregator (Scheduler) -> Gemini/Carbon (Lead Planner + `agy`/K2-K3 Implementer + Cursor Reviewer) & Cursor (Cursor CLI + UI Implementer)
- **Default Timezone:** `UTC+7` (`Asia/Jakarta`, WIB)

---

## 1. Operating Rules for the Aggregator

1. **The Aggregator never writes application code.** It monitors state, checks busy status, dispatches exactly one WP at a time per eligible lane, routes Cursor outputs to Gemini for review, updates [`REPORT-TEMPLATE.md`](./REPORT-TEMPLATE.md) snapshots, and escalates blockers to Adit.
2. **Never hammer provider subscriptions during monitoring:** Health checks use local `git`, filesystem, process status, and Tauri/Node test outputs—**zero LLM / ACP calls** on idle watchdog ticks.
3. **Respect branch & path fences strictly:**
   - Gemini implements on `gemini/agy-harness` (`WP-01`, `WP-02`, `WP-07`, `WP-08`, `WP-09`, `WP-11`).
   - Cursor implements serially on `cursor/tauri-host-run-8247` (`WP-03` -> `WP-04` -> `WP-05` -> `WP-06` -> `WP-10`).
   - Gemini **code-reviews every Cursor WP** before the next Cursor WP is dispatched.

---

## 2. Carbon (`agy`) Busy-Check & Fresh-Session Dispatch Protocol

> *"cek dulu dia gawe nggak kalau dia kerja ya BKIN kex chat baru sambil mantap"*

Whenever the Aggregator needs Gemini/Carbon (`agy`) to perform a **Cursor Code Review**, **WP triage**, or **Plan delta**:

```mermaid
flowchart TD
    Trigger["Aggregator Event (Cursor WP Finished / Stalled / Escalation)"] --> Check{"Check active Carbon agy conversation state"}
    Check -->|"idle or waiting"| Reuse["Send bounded brief to existing Carbon agy session"]
    Check -->|"working (e.g. implementing WP-02 / WP-07 / WP-08)"| Spawn["Create NEW agy chat (Orchestrator Carbon) titled Review-WP-xx"]
    Check -->|"unreachable / auth_required"| HaltEscalate["Mark BLOCKED + Trigger Immediate Adit Alert"]
    Spawn --> DispatchReview["Supply: PLAN.md + WP-xx.md + git diff --stat + diff + screenshots"]
    Reuse --> DispatchReview
    DispatchReview --> Verdict{"Gemini Verdict"}
    Verdict -->|"PASS"| Unlock["Record checkpoint SHA, update graph report, unlock next WP"]
    Verdict -->|"REWORK_REQUIRED (attempt <= 2)"| BackToCursor["Send file:line findings to Cursor for surgical fix"]
    Verdict -->|"REWORK_REQUIRED (attempt > 2) or FOLLOW_UP_WP"| Escalate["Mark BLOCKED / dispatch Gemini follow-up, notify Adit if critical"]
```

**Mandatory Inputs in Every Review Prompt Sent to Gemini (`agy`):**
- Exact base SHA and head SHA on `cursor/tauri-host-run-8247`
- Target WP file (`docs/carbon-plan/WP-xx.md`) and `PLAN.md` §6.2 18-point checklist
- `git diff --stat <base>..HEAD` and full diff of `owned_paths`
- Raw output of `npm run typecheck`, focused tests, `npm run security:audit`, and `cargo test` (if `src-tauri/` touched)
- Paths/embeds of required UI screenshots

---

## 3. Scheduled Cadences (WIB / `Asia/Jakarta`)

### Loop 1 — Active WP Watchdog & Review Dispatcher (`*/15 * * * *`, jittered, zero LLM cost when healthy)

Runs every ~15 minutes while any WP is active:
1. **Check active worker states** (Cursor session on `cursor/tauri-host-run-8247`; Gemini session on `gemini/agy-harness`):
   - **If Cursor WP just finished (`DONE` / idle with diff):**
     1. Run read-only local pre-screen: `git status -sb`, `git diff --check`, and verify changed files lie strictly inside the WP's `owned_paths`.
     2. Execute the **Carbon Busy-Check Protocol** (§2) and send the diff + proof to Gemini (`agy`) for code review.
     3. Do **not** dispatch the next Cursor WP until Gemini returns `PASS`.
   - **If Gemini Review returns `PASS`:**
     1. Record the reviewed 40-char commit SHA into the progress ledger.
     2. Update the active Mermaid status report ([`REPORT-TEMPLATE.md`](./REPORT-TEMPLATE.md)).
     3. Check dependency DAG: if `WP-01` just passed, trigger **Sync Gate A** (bring `WP-01` cleanly onto `cursor/tauri-host-run-8247`, then launch `WP-02` [Gemini], `WP-03` [Cursor], and `WP-07` [Gemini] in parallel!). For later Cursor WPs (`WP-04`, `WP-05`, `WP-06`, `WP-10`), verify all `depends_on` are `DONE` and dispatch the next single WP.
   - **If Gemini Review returns `REWORK_REQUIRED`:**
     - Increment `rework_count` for that WP.
     - If `rework_count <= 2`: dispatch exact `file:line` review items back to Cursor (keeping the exact same WP scope).
     - If `rework_count > 2`: mark the WP `BLOCKED` and escalate to Adit rather than looping endlessly.
   - **If an active WP shows zero file/git/log progress for `> 25 minutes`:**
     - Mark `STALLED` in the status ledger, capture last known tool output, and check whether the session errored out or hit auth/rate-limit before retrying once.

### Loop 2 — Hourly Health & Convergence Audit (`0 * * * *`)

Runs once per hour:
1. Verify clean `git status -sb` and verify no unintended branch mixing (`gemini/agy-harness` vs `cursor/tauri-host-run-8247`).
2. Check for orphaned local processes (`grok`, `cursor-agent`, `agy`, stray `postgres` on `55433` if no acceptance test is currently running).
3. On any quiescent branch that changed in the last hour, run read-only `npm run typecheck` and `cargo check --manifest-path src-tauri/Cargo.toml` to catch drift early.
4. Check Sync Gate readiness:
   - **Sync Gate A:** `WP-01` `PASS` -> unblock `WP-02`, `WP-03`, `WP-04`, `WP-07`.
   - **Phase 4 Gate:** `WP-06` + `WP-09` `PASS` -> unblock `WP-10`.
   - **Sync Gate B:** `WP-02` + `WP-03` + `WP-08` + `WP-09` + `WP-10` all `PASS` -> dispatch `WP-11` (`owner=Gemini`).
5. Write a timestamped progress report using [`REPORT-TEMPLATE.md`](./REPORT-TEMPLATE.md) so Adit can inspect history at any point.

### Loop 3 — Morning Owner Digest & Immediate Escalation Gate (`0 7 * * *` WIB + Immediate Alerts)

- **Scheduled Morning Digest (`07:00 WIB`):** Compiles the full visual report from [`REPORT-TEMPLATE.md`](./REPORT-TEMPLATE.md) showing the colored Mermaid DAG, completed SHAs, Gemini review log, K2/K3 small-model pilot scores, screenshot gallery links, and any pending owner decisions.
- **Immediate Escalation Triggers (Alert Adit Immediately; Do Not Guess):**
  1. **Auth Expired (`auth_required`):** Any CLI (`agy acp --login`, `cursor-agent login`, `grok login`) requires human browser approval.
  2. **Subscription Safety Trip (`429` / `rate_limit` / `quota`):** Any circuit breaker trips in `WP-08` or interactive runs (protect account health first!).
  3. **Repeated Review Failure:** A WP fails Gemini code review twice (`rework_count > 2`) or hits a hard cross-branch contract mismatch.
  4. **Tier C / Governance Conflict:** Any discovery requiring a schema/authority/security exception outside `AGENTS.md`.
  5. **Program Completion (`WP-11 PASS`):** Full E2E Tauri desktop & 48-migration PostgreSQL acceptance passed; PR #17 ready for Adit's final sign-off.

- **Quiet Overnight Rule (Do NOT disturb Adit for):** Normal WP completions, healthy transitions between WPs, first-attempt review fixes (`rework_count == 1`), or hourly green health checks.

---

## 4. End-to-End Orchestration Sequence

```mermaid
sequenceDiagram
    autonumber
    participant Adit as Adit (Owner)
    participant Agg as Aggregator / Scheduler
    participant Cur as Cursor Agent (cursor branch)
    participant Gem as Gemini / Carbon (agy)

    Adit->>Agg: Approve PLAN.md + go to sleep
    Agg->>Gem: Dispatch WP-01 (Split ACP + Sync Gate A)
    Gem-->>Agg: WP-01 PASS + SHA
    par Parallel Phase 1B & 3
        Agg->>Gem: Dispatch WP-02 (agy + K5) then WP-07..WP-09
    and
        Agg->>Cur: Dispatch WP-03 (cursor-agent harness)
    end
    Cur-->>Agg: WP-03 DONE + diff + tests
    Agg->>Gem: Busy-check? Spawn new agy chat if working -> Review WP-03
    Gem-->>Agg: Review Verdict: PASS
    Agg->>Cur: Dispatch WP-04 -> Review -> WP-05 -> Review -> WP-06 -> Review -> WP-10
    Cur-->>Agg: WP-10 DONE + Screenshot Bundle
    Agg->>Gem: Review WP-10 -> PASS -> Dispatch WP-11 (Convergence + PG + E2E)
    Gem-->>Agg: WP-11 PASS + Final Visual Report
    Agg-->>Adit: 07:00 WIB Morning Digest (Mermaid DAG + Proofs + PR #17 Decision)
```
