# Nous Desktop & ACP Plan (v2.4) — Single-`agy` FIFO Schedule & Integration Runbook

- **Owner:** Outer Aggregator / Scheduler (acting strictly under [`PLAN.md`](./PLAN.md))
- **Authority Model:** Adit (PM) → Outer Aggregator (Scheduler) → Gemini/Carbon (Lead Planner + Serialized Gemini WPs + Serialized Cursor Reviews) & Cursor (Cursor Harness + Headless Rust Smoke + T3 Settings/Desk UI)
- **Shared Integration Branch:** `integration/nous-desktop`
- **Default Timezone:** `UTC+7` (`Asia/Jakarta`, WIB)

---

## 1. Mandatory Pre-Launch Gate: Sync Gate A (Owner-Approved GitHub Alignment, Ancestry & `OQ-6` PR #17 → `main`)

**Observed Remote State at v2.4 (`M10`, `git ls-remote` 2026-12-07 WIB) — Sync Gate A EXECUTED:**
- Gate A merge commit **`22f6445`** (`22f644519f55506a28014196fb11f0aa205d1325`; parents `5772067` + `1ff7fcc`; tree **`f6f4df0`**) is the head of `origin/cursor/tauri-host-run-8247`, `origin/gemini/agy-harness`, and `origin/integration/nous-desktop` (which now exists); `origin/main` = `1ff7fcc`; `docs/tauri-host-direction` = `0be814f` (retired from landing path).
- **PR #18 is merged**; **PR #17 is retargeted to `main` and open**. The only remaining `OQ-6` landing step is step 6 below (PR #17 → `main` after `WP-18`, with Adit's approval).
- Gate A also landed `LICENSE` (`AGPL-3.0-only`), `NOTICE` (Ikhwan Aditya Putra), and `package.json` `"license": "AGPL-3.0-only"`; `WP-12` adds the same to `src-tauri/Cargo.toml`.
- **Host fact (`R3`):** `grok` 1.0.104 is installed but NOT signed in and NOT accepted; Grok is **deferred by owner** ([`./inputs/adit-grok-deferral.md`](./inputs/adit-grok-deferral.md)) — Cursor and `agy` first.

**Pre-Gate-A Remote State (historical record, superseded by the block above):**
- **PR #18 (`origin/gemini/agy-harness` → `cursor/tauri-host-run-8247`):** Published on GitHub through `WP-10` (`origin/gemini/agy-harness` at **`d069c74`**; local `HEAD` `d426343`, identical shared tree **`1d1cfa1`**), carrying `WP-01` (`2dc0d1a`; tree `4ae17a4`), `WP-02` (`c7b4caf`), `WP-03` (`dcd7e6e`), `WP-04` (`f5daaca`), `WP-05` (`40a6c85` — **`implemented, acceptance held (live smoke pending)`** per `OQ-7`), `WP-06a` (`0b1b181`), `WP-09` (`1090357`), and `WP-10` (`d069c74`).
- **PR #17 (`origin/cursor/tauri-host-run-8247`):** Currently at `044d98d51a78a8723e00e628c059f3614e258531` with base `docs/tauri-host-direction` (`0be814f`). Per owner decision **`OQ-6`**, **`docs/tauri-host-direction` is retired from the landing path** and PR #17 is retargeted directly to **`main`** (`1ff7fcc`) after merging `main` into `cursor/tauri-host-run-8247`.
- **`origin/integration/nous-desktop`:** Retained under `OQ-6` as the clean incremental WP convergence & hourly check branch; does **not** exist on `origin` yet and is created at Sync Gate A.

**Sync Gate A Checklist (Strictly Gated — Requires Explicit Owner Approval Before Any Push / Merge / Retarget; NEVER Auto-Run Before Dispatching `WP-07`+) — steps 1–5 EXECUTED at `22f6445`; re-run the step 5 assertions before each dispatch:**
1. Publish PLAN v2.3 (`docs/carbon-plan/*`) onto `origin/gemini/agy-harness` (PR #18) on top of `d069c74` (`WP-10`).
2. Merge `origin/main` (`1ff7fcc`) and `origin/gemini/agy-harness` (`d069c74` + PLAN v2.3) into `cursor/tauri-host-run-8247` (both local and `origin`).
3. Create and push **`origin/integration/nous-desktop`** pointing at that converged `origin/cursor/tauri-host-run-8247` tip, and fast-forward `gemini/agy-harness` to `origin/integration/nous-desktop`.
4. **Retarget PR #17 directly to `main` & Auto-Close PR #18 (`OQ-6`):**
   - Retarget GitHub **PR #17 (`cursor/tauri-host-run-8247`)** base directly to **`main`** (leaving `docs/tauri-host-direction` untouched and off the landing path).
   - Because `origin/cursor/tauri-host-run-8247` now contains `origin/gemini/agy-harness`'s full ancestry (`2dc0d1a`..`d069c74` + PLAN v2.3), **PR #18 (`gemini/agy-harness` → `cursor/tauri-host-run-8247`) is merged** (observed at `22f6445`) (`gemini/agy-harness` remains Gemini's active WP working branch for `WP-11`, `WP-12`, and `WP-06b`).
5. **Verify Commit Ancestry & Tree Identity with Runnable Git Commands:**
   - Assert commit ancestry on real commit refs (never speak of a tree SHA as an ancestor):
     - `git merge-base --is-ancestor 2dc0d1a origin/integration/nous-desktop`
     - `git merge-base --is-ancestor d069c74 origin/integration/nous-desktop`
     - `git merge-base --is-ancestor origin/main origin/integration/nous-desktop`
     - `git merge-base --is-ancestor origin/main origin/cursor/tauri-host-run-8247`
     - `git merge-base --is-ancestor d069c74 origin/cursor/tauri-host-run-8247`
   - Assert `git rev-parse origin/integration/nous-desktop^{tree}`, `git rev-parse origin/gemini/agy-harness^{tree}`, and `git rev-parse origin/cursor/tauri-host-run-8247^{tree}` return the identical 40-char tree SHA.
6. **Post-`WP-18` Final Landing Gate (`OQ-6` + `OQ-7`):** After `WP-18` `PASS` on `integration/nous-desktop` (including `WP-05` §5.4 live `grok` smoke `PASS` or an explicit written owner waiver per `OQ-7` — v2.4.1: [`./inputs/adit-grok-deferral.md`](./inputs/adit-grok-deferral.md) is NOT that waiver; ask Adit before `WP-18` `PASS`), fast-forward `cursor/tauri-host-run-8247` to `origin/integration/nous-desktop`, re-verify `git merge-base --is-ancestor origin/main origin/cursor/tauri-host-run-8247`, and land **PR #17 directly to `main`** ONLY upon Adit's explicit approval.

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
   - Any `auth_required` signal immediately sets the lane `BLOCKED`, preserves work untouched, and alerts Adit. **Exception (v2.4 `B2`):** a harness the owner has deferred (`grok-build`, per [`./inputs/adit-grok-deferral.md`](./inputs/adit-grok-deferral.md)) is never spawned; its row records `deferred_by_owner`, which is NOT `auth_required`, NOT a circuit-breaker strike, and NOT lane-halting.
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
  `WP-01` (`2dc0d1a`) → `WP-02` (`c7b4caf`) → `WP-03` (`dcd7e6e`) → `WP-04` (`f5daaca`) → `WP-05` (`40a6c85` — **`implemented, acceptance held (live smoke pending)` per `OQ-7`**) → `WP-06a` (`0b1b181`) → `WP-09` (`1090357`) → `WP-10` (`d069c74`) *(all published on `origin/gemini/agy-harness`; tree `1d1cfa1`)* → **Sync Gate A (`OQ-6`, owner-approved)** → `WP-11` (after `WP-07` PASS; no `agy` pilot; records missing `grok` honestly while `WP-05` held) → `WP-12` (after `WP-08` PASS) → `WP-06b` (`agy` driver mock-only) → *(**`agy`-idle tail during `WP-16` → `WP-17`**, dedicated to queued Cursor reviews)* → `WP-18` (final acceptance gated on `WP-05` live `grok` smoke `PASS` or explicit owner waiver per `OQ-7`).
- **Cursor Serialized Chain (on `cursor/tauri-host-run-8247`, gated by Gemini FIFO review + `integration/nous-desktop` merge after Sync Gate A):**
  `WP-07` → `WP-08` (Headless Rust Smoke + Real Cursor Turn) → `WP-13` (**may start early on wire fixtures after Sync Gate A [`WP-03` already in base] + `WP-07` merge; merges ONLY after `WP-08` `PASS`**) → `WP-14` (after `WP-06a`+`WP-13`) → `WP-15` (after `WP-04`+`WP-14`) → `WP-16` (after `WP-12`+`WP-15`) → `WP-17` (after `WP-06a`+`WP-07`+`WP-15`+`WP-16`).
- **Key Cross-Lane Sync Points:**
  1. **Sync Gate A (Owner-Approved, Not Auto-Run):** Merge `origin/main` (`1ff7fcc`) + `origin/gemini/agy-harness` (`d069c74` + PLAN v2.3) into `cursor/tauri-host-run-8247`, create `origin/integration/nous-desktop`, fast-forward `gemini/agy-harness`, retarget PR #17 directly to `main` (`OQ-6`), close empty PR #18, verify `git merge-base --is-ancestor` + `^{tree}` equality → unlocks `WP-07` (`Cursor`) and readies `WP-06a`/`WP-10` base for `WP-11` once `WP-07` passes.
  2. **`WP-07` Merged Gate:** Unlocks `WP-08`, `WP-11` (`WP-05` code on branch + `WP-06a` + `WP-07` + `WP-10`), and early offline `WP-13` fixture authoring; **`WP-08` `PASS` + merge is strictly required before `WP-13` merges**.
  3. **Cargo + Keychain Backend Gate (`WP-08` merged + `WP-11` merged → `WP-12` merged):** Serializes `Cargo.toml` (`WP-04` → `WP-08` → `WP-12`) and unlocks `WP-06b` (Gemini) and `WP-16` (Cursor).
  4. **Convergence & `OQ-7` Acceptance Gate (`WP-06b`, `WP-09`, `WP-11`, `WP-12`, `WP-17` merged into `integration/nous-desktop` + `WP-05` live `grok` smoke `PASS` or owner waiver):** Unlocks `WP-18` final sign-off (49-mig PG + Tauri E2E without live `agy` + living docs reconcile), followed by optional **manual post-FIFO live `agy` check ONLY on Adit's explicit go** and owner-approved PR #17 → `main` landing (`OQ-6`).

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
  1. **Sync Gate A Missing / Ancestry or Tree Drift:** `origin/integration/nous-desktop` does not exist on `origin`, `git merge-base --is-ancestor 2dc0d1a origin/integration/nous-desktop` or `d069c74` or `origin/main` ancestry check fails, or pre-dispatch tree alignment (`git rev-parse <ref>^{tree}`) fails.
  2. **Foreign `agy` / Login Conflict (`BUSY_FOREIGN_AGY`):** Non-owned `agy` process (or `agy ... --login`) occupies host; scheduler halts `agy` launch without touching foreign PID.
  3. **`auth_required`:** Any spawned CLI (`agy`, `cursor-agent`, `grok`) reports `auth_required` (never auto-run login). `deferred_by_owner` rows (unspawned `grok-build`) never alert.
  4. **Quota / Rate Limit (`429` / `rate_limit` / `quota`):** Any circuit breaker trip in `WP-08`, `WP-11`, or interactive runs.
  5. **Duplicate `agy` Guard Violation:** More than 1 `agy` process detected simultaneously.
  6. **`rework_count > 2` or Contract Conflict.**
  7. **`WP-18` Ready / `OQ-7` Live `grok` Gate:** If `WP-05` live `grok` smoke (`WP-05` §5.4) is still pending when `WP-17` merges, stop and notify Adit before `WP-18` sign-off (requires `grok` binary + live smoke `PASS` or explicit owner waiver — v2.4.1: [`./inputs/adit-grok-deferral.md`](./inputs/adit-grok-deferral.md) only defers the smoke and keeps `WP-11` from spawning `grok`; it is NOT a pre-approved waiver, so this is a halt: ask Adit whether the 2026-12-07 remark waives finishing with `H0-ACP` `mock-proven only` or `WP-05` §5.4 must still run); once `WP-18` `PASS` completes, notify Adit for final **PR #17 (`cursor/tauri-host-run-8247` → `main`)** merge approval (`OQ-6`) and optional manual post-FIFO `agy` verification go.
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

    Note over Adit,Int: Gate A executed at 22f6445 (WP-01..WP-10; WP-05 acceptance held per OQ-7, grok deferred by owner)
    Adit->>Agg: Gate A done (main + gemini -> cursor at 22f6445, Int created, PR #17 -> main open, PR #18 merged)
    Agg->>Cur: Fast-forward cursor branch from Int + Dispatch WP-07 (cursor-agent driver + no-login check)
    Cur-->>Agg: WP-07 DONE -> Review(WP-07) PASS -> merge WP-07 to Int (unlocks WP-11 & early WP-13!)
    par Cursor Smoke & Early Fixture Work + Gemini K2 Pilot
        Agg->>Cur: Dispatch WP-08 (Headless Rust Smoke) + allow WP-13 offline start on wire fixtures
    and
        Agg->>Gem: Loop 1 (flock + owned-PID): FIFO WP-11 (K2 Cursor live; grok deferred_by_owner, NO agy)
    end
    Cur-->>Agg: WP-08 DONE -> FIFO Review PASS -> merge WP-08 to Int (unlocks WP-13 merge & WP-12!)
    Gem-->>Agg: WP-11 DONE -> merge WP-11 to Int
    par Cursor T3 UI Timeline & Diff Drawer + Serialized Gemini Keychain & Agy Driver
        Agg->>Cur: WP-13 merges Int -> Review PASS -> WP-14 (Models + "third-party via agy") -> WP-15
    and
        Agg->>Gem: FIFO: WP-12 (Keychain + K2 Seam + Per-Replay Gate) -> WP-06b (agy driver, mock-only) -> [agy IDLE TAIL]
    end
    Note over Agg,Cur: WP-12 + WP-15 merged -> unlock WP-16 (T3 Settings, autoFallback=true) -> WP-17 (Per-Replay Prompt+Ctx Banner)
    Note over Agg,Gem: Queued WP-15/16/17 Reviews + Delta Re-Reviews run cleanly during agy-idle tail!
    Cur-->>Agg: WP-17 DONE -> FIFO Review PASS -> merge to Int
    Note over Adit,Gem: OQ-7 Acceptance Gate: WP-05 §5.4 live grok smoke PASS or explicit owner waiver (ask Adit; deferral file is not a waiver) before WP-18 closes
    Agg->>Gem: Final FIFO: WP-18 on integration/nous-desktop (49-mig PG + E2E w/o live agy + Reconcile Docs)
    Gem-->>Agg: WP-18 PASS + Final Visual Report
    Agg-->>Adit: 07:00 WIB Digest (Approve PR #17 -> main landing [OQ-6] + Optional Manual Post-FIFO Live agy Check)
```
