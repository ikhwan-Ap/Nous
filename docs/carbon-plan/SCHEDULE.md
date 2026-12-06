# Nous Desktop & ACP Plan (v2) — Single-`agy` FIFO Schedule & Integration Runbook

- **Owner:** Outer Aggregator / Scheduler (acting strictly under [`PLAN.md`](./PLAN.md))
- **Authority Model:** Adit (PM) → Outer Aggregator (Scheduler) → Gemini/Carbon (Lead Planner + Serialized Gemini WPs + Serialized Cursor Reviews) & Cursor (Cursor Harness + Real-Turn Smoke + T3 Settings/Desk UI)
- **Shared Integration Branch:** `integration/nous-desktop`
- **Default Timezone:** `UTC+7` (`Asia/Jakarta`, WIB)

---

## 1. Mandatory Pre-Launch Gate: Sync Gate A (GitHub Push + Branch Alignment)

`WP-01` is **DONE** at local commit `63d332509441c70ee41f7f115eb3cd2819deac67` (`63d3325`) on `gemini/agy-harness`, which is currently **local-only** because the execution host holds no GitHub push credentials (`origin/cursor/tauri-host-run-8247` remains at `044d98d51a78a8723e00e628c059f3614e258531`).

**Sync Gate A Checklist (Owner / Cloud Agent MUST complete BEFORE dispatching `WP-02` or any Cursor WP):**
1. Push local `gemini/agy-harness` (`63d332509441c70ee41f7f115eb3cd2819deac67`) to GitHub (`origin/gemini/agy-harness`).
2. Create and push **`integration/nous-desktop`** pointing at `63d332509441c70ee41f7f115eb3cd2819deac67`.
3. Fast-forward `cursor/tauri-host-run-8247` (both local and `origin`) onto `integration/nous-desktop` (`63d332509441c70ee41f7f115eb3cd2819deac67`).
4. Verify `git rev-parse` returns the identical 40-char SHA `63d332509441c70ee41f7f115eb3cd2819deac67` for all three refs (`origin/integration/nous-desktop`, `origin/gemini/agy-harness`, `origin/cursor/tauri-host-run-8247`).

---

## 2. Hard `agy` FIFO & No-Login Operating Invariants

1. **Strict `MAX_AGY_PROCESSES = 1` (Ever):**
   - Never run two `agy` sessions simultaneously.
   - Never spawn a secondary `agy` review chat while Gemini is actively running a Gemini implementation WP.
   - Never execute `WP-11`'s live `agy acp` pilot (`--harness agy`) while Carbon or any other `agy` orchestrator/review session is open; wait until `pgrep -x agy` (or host process list) shows **0** active `agy` processes, run the single-session pilot, let it exit completely, and only then resume the FIFO queue.
2. **Never Invoke Login Commands:**
   - Never run `agy login`, `agy acp --login`, `cursor-agent login`, or `grok login`.
   - Any `auth_required` signal immediately sets the lane `BLOCKED`, preserves work untouched, and alerts Adit.
3. **Incremental Integration Merges (No Big-Bang Merge):**
   - **Every passed WP merges immediately into `integration/nous-desktop`.**
   - Before dispatching the next WP on `gemini/agy-harness` or `cursor/tauri-host-run-8247`, fast-forward that branch to `origin/integration/nous-desktop` so every WP builds directly on the latest integrated state.
4. **Zero Cost Watchdog Polling:**
   - Scheduler health checks inspect local `git`, filesystem timestamps, process counts, and test logs—zero LLM/ACP calls on watchdog ticks.

---

## 3. Single `agy` FIFO Queue Protocol

When a Cursor WP (`WP-07`, `WP-08`, `WP-13`, `WP-14`, `WP-15`, `WP-16`, `WP-17`) finishes OR a Gemini WP (`WP-02`..`WP-06`, `WP-09`..`WP-12`, `WP-18`) becomes ready, **all Gemini work enters ONE serialized FIFO queue** (with completed Cursor reviews prioritized ahead of starting a *new* Gemini WP once the currently running Gemini WP finishes its turn):

```mermaid
flowchart TD
    Event["Scheduler Tick / Completion Event"] --> Check{"Active agy process running?"}
    Check -->|"Yes (busy working on current Gemini WP or Review)"| Enqueue["Enqueue request into single agy FIFO (DO NOT spawn a 2nd agy process)"]
    Check -->|"auth_required / 429 / unreachable"| Halt["Halt lane + Alert Adit immediately (NEVER run agy login)"]
    Check -->|"No (idle, 0 agy processes running)"| Pick{"Cursor Review waiting in FIFO?"}
    Pick -->|"Yes (priority to keep Cursor lane moving)"| RunReview["Dispatch single agy session: Gemini Review of Cursor WP-xx"]
    Pick -->|"No"| NextGem{"Next Gemini WP eligible (depends_on merged in integration/nous-desktop)?"}
    NextGem -->|"Yes"| RunGem["Fast-forward gemini/agy-harness -> integration/nous-desktop; Dispatch next Gemini WP"]
    NextGem -->|"No"| Sleep["Idle (0 agy processes)"]
    RunReview --> Verdict{"Verdict"}
    Verdict -->|"PASS"| MergeCur["Merge Cursor WP -> integration/nous-desktop; unlock Cursor dependents"]
    Verdict -->|"REWORK_REQUIRED (attempt <= 2)"| BackCur["Return symbol/file findings to Cursor"]
    Verdict -->|"REWORK_REQUIRED (attempt > 2)"| Halt
    RunGem --> GemDone{"Checks Green?"}
    GemDone -->|"Yes"| MergeGem["Merge Gemini WP -> integration/nous-desktop; release agy slot"]
    GemDone -->|"No (attempt > 2)"| Halt
```

**Mandatory Review Payload Passed to Gemini (on its FIFO turn):**
- Exact base SHA (`integration/nous-desktop` before WP) and head SHA on `cursor/tauri-host-run-8247`
- Target WP file (`docs/carbon-plan/WP-xx.md`) and `PLAN.md` §8.2 checklist
- `git diff --stat <base>..HEAD` and scoped diff of `owned_paths`
- Raw post-edit outputs of `npm run typecheck`, focused tests, `npm run security:audit`, `cargo test` / `cargo clippy` (when `src-tauri/` changed), and UI screenshots (when UI changed)

---

## 4. Serialized Lane Order & Cross-Lane Synchronization Gates

- **Gemini Serialized Chain (inside single `agy` FIFO):**
  `WP-01` (DONE @ `63d3325`) → Sync Gate A → `WP-02` → `WP-03` → `WP-04` → `WP-05` → `WP-06` → `WP-09` → `WP-10` → `WP-11` → `WP-12` → `WP-18` (with Cursor reviews interleaved between completed Gemini WPs, never in parallel).
- **Cursor Serialized Chain (on `cursor/tauri-host-run-8247`, gated by Gemini FIFO review + `integration/nous-desktop` merge):**
  `WP-07` (after `WP-02`) → `WP-08` (Real-Turn Smoke, after `WP-04`+`WP-07`) → `WP-13` (after `WP-03`+`WP-08`) → `WP-14` (after `WP-06`+`WP-13`) → `WP-15` (after `WP-04`+`WP-14`) → `WP-16` (after `WP-12`+`WP-15`) → `WP-17` (after `WP-06`+`WP-07`+`WP-15`+`WP-16`).
- **Key Cross-Lane Sync Points:**
  1. **Sync Gate A:** `WP-01` pushed & aligned across `integration/nous-desktop`, `gemini/agy-harness`, and `cursor/tauri-host-run-8247` → unlocks `WP-02`.
  2. **Docs & Guard Gate (`WP-02` merged):** Unlocks `WP-03` (Gemini) and `WP-07` (Cursor).
  3. **Canonical Permissions Gate (`WP-04` merged) + `WP-07` merged:** Unlocks `WP-08` (Cursor Real-Turn Smoke) — **required before any Cursor UI WP (`WP-13`..`WP-17`) begins**.
  4. **Keychain/Settings Backend Gate (`WP-12` merged) + `WP-15` merged:** Unlocks `WP-16` (T3 Settings UI).
  5. **Convergence Gate (`WP-09`, `WP-11`, `WP-12`, `WP-17` all merged into `integration/nous-desktop`):** Unlocks `WP-18` (Final PG + Tauri E2E + Docs Reconcile directly on `integration/nous-desktop`).

---

## 5. Scheduled Cadences (WIB / `Asia/Jakarta`)

### Loop 1 — Active WP Watchdog & FIFO Dispatcher (`*/15 * * * *`, jittered, zero LLM cost)
1. Check local process table (`agy` active count MUST be `0` or `1`; `> 1` is an immediate scheduler fault halt).
2. Inspect active Cursor or Gemini worker completion status:
   - If **Gemini WP** finished green: verify `owned_paths`, `git diff --check`, merge into `integration/nous-desktop`, update `REPORT-TEMPLATE.md`, pop highest-priority FIFO item (queued Cursor review first, else next eligible Gemini WP).
   - If **Cursor WP** finished: verify `owned_paths`, `git diff --check`, enqueue `Review(WP-xx)` into the single `agy` FIFO. When `agy` turns idle, execute `Review(WP-xx)`. On `PASS`, merge into `integration/nous-desktop`, fast-forward `cursor/tauri-host-run-8247`, and dispatch the next eligible Cursor WP. On `REWORK_REQUIRED`, return findings (`rework_count <= 2`; `> 2` sets `BLOCKED` and alerts Adit).
3. Stale-worker detection: zero file/git/log changes for `> 25 minutes` marks `STALLED`, inspects last output for `auth_required` / `429` before single retry or escalation.

### Loop 2 — Hourly Health & Integration Check (`0 * * * *`)
1. Verify `git status -sb` is clean on quiescent branches and `integration/nous-desktop` advances monotonically.
2. Verify zero orphaned child processes (`grok`, `cursor-agent`, stray `agy`, stray `postgres` on `55433`).
3. On any branch whose HEAD moved in the last hour, run `npm run typecheck` and `cargo check --manifest-path src-tauri/Cargo.toml`.
4. Emit a timestamped snapshot using [`REPORT-TEMPLATE.md`](./REPORT-TEMPLATE.md).

### Loop 3 — Morning Owner Digest (`0 7 * * *` WIB) & Immediate Escalation Triggers
- **Immediate Alerts (Do Not Guess — Stop Lane & Notify Adit):**
  1. **Sync Gate A Missing:** `origin/integration/nous-desktop` does not point at `63d332509441c70ee41f7f115eb3cd2819deac67`.
  2. **`auth_required`:** Any CLI (`agy`, `cursor-agent`, `grok`) reports `auth_required` (never auto-run login).
  3. **Quota / Rate Limit (`429` / `rate_limit` / `quota`):** Any circuit breaker trip in `WP-08`, `WP-11`, or interactive runs.
  4. **Duplicate `agy` Guard Violation:** More than 1 `agy` process detected simultaneously.
  5. **`rework_count > 2` or Contract Conflict.**
  6. **`WP-18 PASS`:** `integration/nous-desktop` ready for Adit's final sign-off.
- **Quiet Overnight Rule:** Do not alert Adit for normal WP completions, incremental merges to `integration/nous-desktop`, first-attempt review fixes, or green hourly checks.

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

    Note over Adit,Int: Sync Gate A: Owner/Cloud pushes WP-01 (63d3325), creates integration/nous-desktop, FFs cursor branch
    Adit->>Agg: Sync Gate A Ready + Approve PLAN v2
    Agg->>Gem: FIFO #1: WP-02 (Early Docs + Guards)
    Gem-->>Agg: WP-02 PASS -> merge to Int
    Int-->>Cur: FF cursor branch from Int
    par Independent Cursor Execution + Serialized Gemini Chain
        Agg->>Cur: Dispatch WP-07 (cursor-agent driver)
    and
        Agg->>Gem: FIFO #2: WP-03 (ADR) -> WP-04 (Perms) -> WP-05 (Grok) -> WP-06 (agy)
    end
    Cur-->>Agg: WP-07 DONE -> queued in Gemini FIFO
    Gem-->>Agg: Active Gemini WP DONE -> merge to Int -> pop Review(WP-07)
    Gem-->>Agg: Review(WP-07) PASS -> merge WP-07 to Int
    Agg->>Cur: Dispatch WP-08 (Real-Turn Cursor Smoke) -> Review -> merge to Int
    Agg->>Gem: Continue FIFO: WP-09 (Rebrand) -> WP-10 (Jev/K3) -> WP-11 (Pilot, agy idle!) -> WP-12 (Keychain)
    Agg->>Cur: Parallel UI (after WP-08): WP-13 -> Review -> WP-14 -> Review -> WP-15 -> Review
    Note over Agg,Cur: WP-12 merged + WP-15 merged -> unlock WP-16 (T3 Settings UI) -> WP-17 (Desk + Browser Matrix)
    Cur-->>Agg: WP-17 DONE -> FIFO Review PASS -> merge to Int
    Agg->>Gem: Final FIFO: WP-18 on integration/nous-desktop (49-mig PG + Tauri E2E + Reconcile Docs)
    Gem-->>Agg: WP-18 PASS + Final Visual Report
    Agg-->>Adit: 07:00 WIB Morning Digest (Mermaid DAG + Proofs + PR Sign-Off)
```
