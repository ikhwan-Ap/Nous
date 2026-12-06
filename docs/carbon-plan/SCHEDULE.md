# Nous Desktop & ACP Plan (v2.2) — Single-`agy` FIFO Schedule & Integration Runbook

- **Owner:** Outer Aggregator / Scheduler (acting strictly under [`PLAN.md`](./PLAN.md))
- **Authority Model:** Adit (PM) → Outer Aggregator (Scheduler) → Gemini/Carbon (Lead Planner + Serialized Gemini WPs + Serialized Cursor Reviews) & Cursor (Cursor Harness + Headless Rust Smoke + T3 Settings/Desk UI)
- **Shared Integration Branch:** `integration/nous-desktop`
- **Default Timezone:** `UTC+7` (`Asia/Jakarta`, WIB)

---

## 1. Mandatory Pre-Launch Gate: Sync Gate A (GitHub Alignment, Ancestry & PR Roles)

**Published Remote State:**
- **PR #18 (`origin/gemini/agy-harness` → `cursor/tauri-host-run-8247`):** Published on GitHub with `c9a7c9b` (Plan v1), **`WP-01` (published `2dc0d1a`; tree `4ae17a4`, full `4ae17a42f6b77a4218aa4554a62f1af51910fbb5`)**, Plan v2 (`e4848b5`; tree `077d962`), and Plan v2.1 (`744dadb`; tree `504d4ca`).
- **PR #17 (`origin/cursor/tauri-host-run-8247` → `docs/tauri-host-direction`):** Sits at `044d98d51a78a8723e00e628c059f3614e258531` targeting **`docs/tauri-host-direction`** (**41 commits ahead / 3 commits behind `main`**, NOT `main`).
- **`origin/integration/nous-desktop`:** Does **not** exist on `origin` yet.

**Sync Gate A Checklist (Owner / Cloud Agent MUST complete BEFORE dispatching `WP-02` or any Cursor WP):**
1. Publish PLAN v2.2 (`docs/carbon-plan/*`) onto `origin/gemini/agy-harness` (PR #18).
2. Create and push **`origin/integration/nous-desktop`** pointing at that aligned PR #18 tip.
3. Fast-forward **`cursor/tauri-host-run-8247`** (both local and `origin`) onto `origin/integration/nous-desktop`.
4. **Verify Tree Identity & Commit Ancestry (Item `4`):**
   - Assert `git rev-parse origin/integration/nous-desktop^{tree}`, `git rev-parse origin/gemini/agy-harness^{tree}`, and `git rev-parse origin/cursor/tauri-host-run-8247^{tree}` return the identical 40-char tree SHA.
   - Assert commit ancestry via **`git merge-base --is-ancestor 2dc0d1a origin/integration/nous-desktop`** (never speak of a tree SHA as an ancestor).
5. **Post-Gate-A PR Lifecycle & Final Landing (`OQ-6` — `blocked-on-owner`):**
   - Once step 3 fast-forwards `cursor/tauri-host-run-8247` to match `gemini/agy-harness`, **PR #18 (`gemini/agy-harness` → `cursor/tauri-host-run-8247`) becomes empty and closes cleanly** (`gemini/agy-harness` remains Gemini's WP working branch).
   - **PR #17 (`cursor/tauri-host-run-8247` → `docs/tauri-host-direction`)** becomes the single consolidated review PR: after `WP-18` `PASS` on `integration/nous-desktop`, `cursor/tauri-host-run-8247` fast-forwards to `integration/nous-desktop` for review on PR #17. Because `docs/tauri-host-direction` is **41 commits ahead / 3 commits behind `main`**, `main`'s 3 commits must be merged in before the final umbrella PR lands on `main` (`OQ-6`).

---

## 2. Hard `agy` FIFO, Rework Delta & No-Login Operating Invariants

1. **Strict `MAX_AGY_PROCESSES = 1`, Sole Launcher & Owned-PID Safety (`Item 3` & `Item 4`):**
   - **Loop 1 (`*/15 * * * *`) is the SOLE automated launcher of `agy`.** Loop 2, Loop 3, Cursor workers, git hooks, and tests NEVER launch `agy`.
   - Never run two `agy` sessions simultaneously or spawn a secondary review chat while Gemini runs a WP.
   - **Atomic `flock` + Owned-PID State:** Every `agy` check-and-spawn acquires an exclusive `flock -n .nous/scheduler/agy-fifo.lock`, inspects the process table, records launched `{ pid, startTicks, role, wpId }` into `.nous/scheduler/agy-owned.json`, and kills **ONLY that verified `(pid, startTicks)`** on stall—**NEVER kill by process name (`pkill`/`killall`)**!
   - **Foreign `agy` Rule (`NEVER KILL`):** Any live `agy` process not matching `.nous/scheduler/agy-owned.json` (including Adit's own interactive session or any `agy ... --login`) is **foreign**: treat the FIFO slot as **`BUSY_FOREIGN_AGY`**, do **not** spawn, **never** kill or signal it, and alert Adit if it holds the slot.
   - **Zero live `agy` pilot runs inside the FIFO (`Item 4a` & `4b`):** `agy` is excluded from `NOUS_K2_ADAPTER` and from `WP-11`'s batch K2 pilot (`WP-06b` and `WP-18` also prove `agy` purely via mock-ACP stdio tests). Any interactive live `agy` smoke test is strictly a **manual post-FIFO step executed ONLY on Adit's explicit go (`deferred = PASS` for `WP-11`)**.
2. **Never Invoke Login Commands (`Item 11b`):**
   - Never run `agy login`, `agy acp --login`, `cursor-agent login`, or `grok login`, and enforce via guard test that zero child spawn / IPC args contain `"login"`.
   - Any `auth_required` signal immediately sets the lane `BLOCKED`, preserves work untouched, and alerts Adit.
3. **Incremental Integration Merges & Cursor Rework Merge-Integration (`Item 11a`):**
   - **Every passed WP merges immediately into `integration/nous-desktop`.**
   - On fresh WP dispatch, fast-forward `gemini/agy-harness` or `cursor/tauri-host-run-8247` to `origin/integration/nous-desktop`.
   - **Cursor Rework Rule (`Item 11a`):** When Gemini returns `REWORK_REQUIRED` on `cursor/tauri-host-run-8247` (holding unmerged rework/WIP commits) and `integration/nous-desktop` has advanced in the meantime, Cursor MUST merge `origin/integration/nous-desktop` into `cursor/tauri-host-run-8247` (`--no-ff`, touching zero unowned paths), re-run all checks, and submit **both** `<prev_reviewed_head>..HEAD` and `integration/nous-desktop...HEAD` diffs to Gemini for delta re-review.
4. **Zero Cost Watchdog Polling:**
   - Scheduler health checks inspect local `git`, filesystem timestamps, process counts, and test logs—zero LLM/ACP calls on watchdog ticks.

---

## 3. Single `agy` FIFO Queue Protocol

When a Cursor WP (`WP-07`, `WP-08`, `WP-13`–`WP-17`) finishes OR a Gemini WP (`WP-02`–`WP-06a`, `WP-09`–`WP-12`, `WP-06b`, `WP-18`) becomes ready, **all Gemini work enters ONE serialized FIFO queue** (completed Cursor reviews prioritized ahead of starting a *new* Gemini WP once the active Gemini turn finishes, and queued reviews drain cleanly during the `WP-16 → WP-17 → WP-18` `agy`-idle tail):

```mermaid
flowchart TD
    Event["Loop 1 Tick / Completion Event (acquires flock -n)"] --> Check{"Active agy process running?"}
    Check -->|"Yes (owned PID busy on Gemini WP or Review)"| Enqueue["Enqueue request into single agy FIFO (DO NOT spawn 2nd agy)"]
    Check -->|"Yes (foreign agy / login / Adit session)"| ForeignBusy["Slot BUSY_FOREIGN_AGY: NEVER kill; alert Adit & sleep"]
    Check -->|"Owned PID stalled > 25m without auth/429"| KillFirst["Verify (pid, startTicks) == agy-owned.json; kill ONLY owned PID before single retry"]
    Check -->|"auth_required / 429 / unreachable"| Halt["Halt lane + Alert Adit immediately (NEVER run agy login)"]
    Check -->|"No (idle under flock, 0 agy processes running)"| Pick{"Cursor Review / Delta Re-Review waiting?"}
    Pick -->|"Yes (priority to keep Cursor lane moving)"| RunReview["Launch single agy under flock + record PID: Gemini Review or Delta Re-Review"]
    Pick -->|"No"| NextGem{"Next Gemini WP eligible (depends_on merged in integration/nous-desktop)?"}
    NextGem -->|"Yes"| RunGem["Fast-forward gemini/agy-harness -> integration/nous-desktop; launch & record PID"]
    NextGem -->|"No"| Sleep["Idle (0 agy processes — tail available for queued Cursor reviews)"]
    RunReview --> Verdict{"Verdict"}
    Verdict -->|"PASS"| MergeCur["Merge Cursor WP -> integration/nous-desktop; unlock Cursor dependents"]
    Verdict -->|"REWORK_REQUIRED (attempt <= 2)"| BackCur["Merge integration/nous-desktop into cursor branch + rework -> Delta Re-Review"]
    Verdict -->|"REWORK_REQUIRED (attempt > 2)"| Halt
    RunGem --> GemDone{"Checks Green?"}
    GemDone -->|"Yes"| MergeGem["Merge Gemini WP -> integration/nous-desktop; release agy slot"]
    GemDone -->|"No (attempt > 2)"| Halt
```

**Mandatory Review / Delta Re-Review Payload Passed to Gemini (on its FIFO turn):**
- Exact base SHA (`integration/nous-desktop` before WP or `<prev_reviewed_head>` on rework) and head SHA on `cursor/tauri-host-run-8247`
- Target WP file (`docs/carbon-plan/WP-xx.md`) and `PLAN.md` §8.2 checklist
- `git diff --stat <base>..HEAD` (plus `git diff <prev_reviewed_head>..HEAD` on delta re-review) and scoped diff of `owned_paths`
- Raw post-edit outputs of `npm run typecheck`, focused tests, `npm run security:audit`, `cargo test` / `cargo clippy` (when `src-tauri/` changed), and UI screenshots (when UI changed)

---

## 4. Serialized Lane Order & Cross-Lane Synchronization Gates

- **Gemini Serialized Chain (inside single `agy` FIFO):**
  `WP-01` (DONE — published `2dc0d1a`; tree `4ae17a4`) → Sync Gate A → `WP-02` → `WP-03` → `WP-04` → `WP-05` → `WP-06a` (neutral options + K5 bridge) → `WP-09` → `WP-10` → `WP-11` (no `agy` pilot; `deferred = PASS`) → `WP-12` → `WP-06b` (`agy` driver mock-only) → *(**`agy`-idle tail during `WP-16` → `WP-17`**, dedicated to queued Cursor reviews)* → `WP-18`.
- **Cursor Serialized Chain (on `cursor/tauri-host-run-8247`, gated by Gemini FIFO review + `integration/nous-desktop` merge):**
  `WP-07` (after `WP-02`) → `WP-08` (Headless Rust Smoke + Real Cursor Turn, after `WP-04`+`WP-07`) → `WP-13` (**may start early on wire fixtures after `WP-03`+`WP-07` merge; merges ONLY after `WP-08` `PASS`**) → `WP-14` (after `WP-06a`+`WP-13`) → `WP-15` (after `WP-04`+`WP-14`) → `WP-16` (after `WP-12`+`WP-15`) → `WP-17` (after `WP-06a`+`WP-07`+`WP-15`+`WP-16`).
- **Key Cross-Lane Sync Points:**
  1. **Sync Gate A:** Tree identity (`^{tree}`) aligned across `origin/integration/nous-desktop`, `origin/gemini/agy-harness`, and `origin/cursor/tauri-host-run-8247` → unlocks `WP-02`.
  2. **Docs & Guard Gate (`WP-02` merged):** Unlocks `WP-03` (Gemini) and `WP-07` (Cursor).
  3. **Canonical Permissions + `WP-07` Gate:** `WP-04` + `WP-07` merged unlocks `WP-08`; `WP-03` + `WP-07` merged allows `WP-13` early offline authoring on wire fixtures, while **`WP-08` `PASS` + merge is strictly required before `WP-13` merges**.
  4. **Harness-Neutral Options & K5 Gate (`WP-06a` merged):** Unlocks `WP-09` (Gemini) and `WP-14` / `WP-17` (Cursor).
  5. **Cargo + Keychain Backend Gate (`WP-08` merged + `WP-11` merged → `WP-12` merged):** Serializes `Cargo.toml` (`WP-04` → `WP-08` → `WP-12`) and unlocks `WP-06b` (Gemini) and `WP-16` (Cursor).
  6. **Convergence Gate (`WP-06b`, `WP-09`, `WP-11`, `WP-12`, `WP-17` all merged into `integration/nous-desktop`):** Unlocks `WP-18` (49-mig PG + Tauri E2E without live `agy` + Docs Reconcile), followed by optional **manual post-FIFO live `agy` check ONLY on Adit's explicit go** and `OQ-6` landing sign-off.

---

## 5. Scheduled Cadences (WIB / `Asia/Jakarta`)

### Loop 1 — Active WP Watchdog & Sole `agy` FIFO Launcher (`*/15 * * * *`, jittered; zero LLM cost on watchdog checks, incurs LLM cost only when launching a queued WP or review)
1. **Acquire Exclusive Lock (`flock -n .nous/scheduler/agy-fifo.lock`) & Classify Processes (`Item 3`):**
   - Inspect OS process table against `.nous/scheduler/agy-owned.json` (`{ pid, startTicks, role, wpId }`):
     - If `> 1` `agy` processes exist: immediate scheduler fault halt (`NEVER` auto-kill foreign processes) + alert Adit.
     - If an unowned **foreign `agy` process** exists (including `agy ... --login` or Adit's interactive session): mark slot **`BUSY_FOREIGN_AGY`**, do **NOT** kill or spawn, and alert Adit.
2. Inspect active Cursor or Gemini worker completion status:
   - If **Gemini WP** finished green: clear `.nous/scheduler/agy-owned.json`, verify `owned_paths`, `git diff --check`, merge into `integration/nous-desktop`, update `REPORT-TEMPLATE.md`, and under `flock` pop + launch the highest-priority FIFO item (recording the newly spawned `(pid, startTicks)`).
   - If **Cursor WP** finished (`WP-13` checked against `WP-08` `PASS` before merge): verify `owned_paths`, `git diff --check`, enqueue `Review(WP-xx)` into the single `agy` FIFO. When `0` `agy` processes exist under `flock`, launch `Review(WP-xx)` and record its PID. On `PASS`, clear `.nous/scheduler/agy-owned.json`, merge into `integration/nous-desktop`, fast-forward `cursor/tauri-host-run-8247`, and dispatch the next eligible Cursor WP. On `REWORK_REQUIRED`, return findings (`rework_count <= 2`; `> 2` sets `BLOCKED` and alerts Adit) and instruct Cursor to merge `integration/nous-desktop` before delta re-review.
3. **Owned-PID-Only Stale-Worker Recovery (`Item 3` & `Item 4c`):** Zero file/git/log changes for `> 25 minutes` marks `STALLED` and inspects last output for `auth_required` / `429`. Before executing the single retry on a stalled Gemini/review worker, **verify `(pid, startTicks)` matches `.nous/scheduler/agy-owned.json` and `/proc/<owned_pid>/stat`**, kill and reap **ONLY `<owned_pid>`** (`SIGTERM <owned_pid>` → 10s wait → `SIGKILL <owned_pid>`, **never `pkill` or kill-by-name!**), clear `.nous/scheduler/agy-owned.json`, and confirm under `flock` that zero foreign `agy` processes exist before spawning the single retry.

### Loop 2 — Hourly Health & Integration Check (`0 * * * *`, zero LLM cost)
1. Verify `git status -sb` is clean on quiescent worktrees and `integration/nous-desktop` advances monotonically.
2. Verify zero orphaned child processes (`grok`, `cursor-agent`, stray `postgres` on `55433`); if any **foreign `agy`** process is observed, report `BUSY_FOREIGN_AGY` to Adit—**never kill it**.
3. **Clean Integration Worktree Check ONLY (`Item 4c`):** Run `npm run typecheck` and `cargo check --manifest-path src-tauri/Cargo.toml` **strictly on a clean, quiescent `integration/nous-desktop` worktree** when `integration/nous-desktop^{tree}` changed in the last hour—**NEVER run `cargo check` on moving `gemini/agy-harness` or `cursor/tauri-host-run-8247` WP branches** (avoiding Cargo target-lock contention and half-written WP noise).
4. Emit a timestamped snapshot using [`REPORT-TEMPLATE.md`](./REPORT-TEMPLATE.md).

### Loop 3 — Morning Owner Digest (`0 7 * * *` WIB) & Immediate Escalation Triggers
- **Immediate Alerts (Do Not Guess — Stop Lane & Notify Adit):**
  1. **Sync Gate A Missing / Ancestry or Tree Drift:** `origin/integration/nous-desktop` does not exist on `origin`, `git merge-base --is-ancestor 2dc0d1a origin/integration/nous-desktop` fails, or pre-dispatch tree alignment (`git rev-parse <ref>^{tree}`) fails.
  2. **Foreign `agy` / Login Conflict (`BUSY_FOREIGN_AGY`):** Non-owned `agy` process (or `agy ... --login`) occupies host; scheduler halts `agy` launch without touching foreign PID.
  3. **`auth_required`:** Any CLI (`agy`, `cursor-agent`, `grok`) reports `auth_required` (never auto-run login).
  4. **Quota / Rate Limit (`429` / `rate_limit` / `quota`):** Any circuit breaker trip in `WP-08`, `WP-11`, or interactive runs.
  5. **Duplicate `agy` Guard Violation:** More than 1 `agy` process detected simultaneously.
  6. **`rework_count > 2` or Contract Conflict.**
  7. **`WP-18 PASS`:** `integration/nous-desktop` ready for Adit's `OQ-1`–`OQ-7` sign-off, PR #17 consolidated review (`docs/tauri-host-direction` + `main` merge), and optional manual post-FIFO `agy` / `grok` verification go.
- **Quiet Overnight Rule:** Do not alert Adit for normal WP completions, incremental merges to `integration/nous-desktop`, first-attempt delta re-reviews, or green hourly clean-worktree checks.

---

## 6. End-to-End Serialized Orchestration Sequence

```mermaid
sequenceDiagram
    autonumber
    participant Adit as Adit (Owner)
    participant Agg as Aggregator (Single agy FIFO)
    participant Int as integration/nous-desktop
    participant Cur as Cursor Agent (cursor branch)
    participant Gem as Gemini / Carbon (SINGLE agy slot)

    Note over Adit,Int: Sync Gate A: Publish PLAN v2.2 (PR #18), create origin/integration/nous-desktop, FF cursor (PR #18 empty/closed), check tree + merge-base 2dc0d1a
    Adit->>Agg: Sync Gate A Ready + Approve PLAN v2.2
    Agg->>Gem: Loop 1 (flock + owned-PID): FIFO #1 WP-02 (Early Docs + Guards)
    Gem-->>Agg: WP-02 PASS -> merge to Int
    Int-->>Cur: FF cursor branch from Int
    par Independent Cursor Execution + Serialized Gemini Chain
        Agg->>Cur: Dispatch WP-07 (cursor-agent driver + no-login check)
    and
        Agg->>Gem: FIFO #2: WP-03 (ADR) -> WP-04 (Perms + tempfile) -> WP-05 (Grok) -> WP-06a (Options + K5)
    end
    Cur-->>Agg: WP-07 DONE -> queued in Gemini FIFO
    Gem-->>Agg: WP-06a DONE -> merge to Int -> pop Review(WP-07)
    Gem-->>Agg: Review(WP-07) PASS -> merge WP-07 to Int
    par Early Fixture Start + Serialized Smoke Gate
        Agg->>Cur: Dispatch WP-08 (Headless Rust Smoke) + allow WP-13 offline start on wire fixtures
    and
        Agg->>Gem: Continue FIFO: WP-09 (Rebrand) -> WP-10 (Jev/K3 CI) -> WP-11 (K2 Grok/Cursor, NO agy)
    end
    Cur-->>Agg: WP-08 DONE -> FIFO Review PASS -> merge WP-08 to Int (unlocks WP-13 merge!)
    Cur-->>Agg: WP-13 merges Int -> Review PASS -> merge to Int -> WP-14 -> WP-15
    Agg->>Gem: FIFO: WP-12 (Keychain + K2 Seam) -> WP-06b (agy driver, mock-only) -> [agy IDLE TAIL]
    Note over Agg,Cur: WP-12 + WP-15 merged -> unlock WP-16 (T3 Settings UI) -> WP-17 (Desk + Consent Fallback)
    Note over Agg,Gem: Queued WP-15/16/17 Reviews + Delta Re-Reviews run cleanly during agy-idle tail!
    Cur-->>Agg: WP-17 DONE -> FIFO Review PASS -> merge to Int
    Agg->>Gem: Final FIFO: WP-18 on integration/nous-desktop (49-mig PG + E2E w/o live agy + Reconcile Docs)
    Gem-->>Agg: WP-18 PASS + Final Visual Report
    Agg-->>Adit: 07:00 WIB Digest (PR #17 Consolidated Review + OQ-1..OQ-7 + Main Merge + Optional Manual agy/grok Go)
```
