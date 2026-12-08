# Nous Control Plane Progress Report — `<YYYY-MM-DD HH:MM WIB>`

- **Trajectory:** `<ON_TRACK | AT_RISK | BLOCKED | READY_FOR_MERGE>`
- **Aggregator Checkpoint:** `<Cycle # / Cadence: Watchdog | Hourly (clean integration worktree) | Morning Digest>`
- **Integration Branch (`integration/nous-desktop`):** `<HEAD 40-char SHA | tree SHA>` (v2.4 baseline: Gate A `22f644519f55506a28014196fb11f0aa205d1325`, tree `f6f4df0`)
- **Gemini Branch (`gemini/agy-harness`):** `origin/gemini/agy-harness d069c74 (local HEAD d426343, shared tree 1d1cfa1) — WP-01..WP-04, WP-06a, WP-09, WP-10 DONE; WP-05 40a6c85 implemented, acceptance held (OQ-7)` (v2.4 observed: `origin/gemini/agy-harness` = Gate A `22f6445`, tree `f6f4df0`; PR #18 merged)
- **Cursor Branch (`cursor/tauri-host-run-8247`):** `22f644519f55506a28014196fb11f0aa205d1325` (Gate A, tree `f6f4df0`; PR #17 retargeted directly to `main` and open per `OQ-6`; `docs/tauri-host-direction` retired from landing path) / `<latest HEAD + tree SHA>`
- **Single-`agy` FIFO Lock (Loop 1 Sole Launcher + `flock`):** `agy_active_processes=<0|1>` · `agy_owned_pid=<none|pid>` · `foreign_agy_detected=<false|true>` · `fifo_queue=<empty | list>`
- **Subscription Account Health:** `agy=<OK|RATE_LIMIT|AUTH_REQ>` · `cursor=<OK|RATE_LIMIT|AUTH_REQ>` · `grok=<OK|RATE_LIMIT|AUTH_REQ|UNINSTALLED|DEFERRED_BY_OWNER>` (v2.4: installed 1.0.104, not signed in, `DEFERRED_BY_OWNER`) · `429_count=<0>`
- **Owner Decisions & Active Gates:** `OQ-1..OQ-4, OQ-6, OQ-7 decided (./inputs/adit-oq-answers.md); OQ-5 = default, owner skipped` · `<WP-05 live grok smoke or owner waiver (OQ-7; deferral ./inputs/adit-grok-deferral.md is NOT a waiver — ask Adit before WP-18 PASS) | final PR #17 -> main landing | optional manual post-FIFO live agy go>`

---

## 1. Directed Work Graph (Live Status)

> Update the `class <WP> <status>` lines below on every report (`done` = green, `in_progress` = blue, `in_review` = amber, `blocked` = red, `held` = rust/orange — code merged, acceptance held, `pending` = slate). Graph edges match [`PLAN.md`](./PLAN.md) and every `WP-xx.md` `depends_on=` header 1:1.

```mermaid
flowchart LR
    classDef done fill:#166534,stroke:#22c55e,color:#ffffff
    classDef in_progress fill:#1d4ed8,stroke:#60a5fa,color:#ffffff
    classDef in_review fill:#b45309,stroke:#f59e0b,color:#ffffff
    classDef blocked fill:#991b1b,stroke:#f87171,color:#ffffff
    classDef pending fill:#334155,stroke:#94a3b8,color:#e2e8f0
    classDef held fill:#7c2d12,stroke:#fb923c,color:#ffffff

    subgraph GateA["Phase 0 / 1A: Modular Seam + Sync Gate A"]
        WP01["WP-01 [Gemini DONE]<br/>Split ACP + Hooks + Reap"]
        WP02["WP-02 [Gemini DONE]<br/>Early Docs + Guards"]
    end

    subgraph GemCore["Gemini Serialized FIFO Lane (gemini/agy-harness -> integration/nous-desktop)"]
        WP03["WP-03 [Gemini DONE]<br/>ACP vs HostControl ADR"]
        WP04["WP-04 [Gemini DONE]<br/>Canonical Perms + tempfile"]
        WP05["WP-05 [Gemini HELD]<br/>Grok (Live Smoke Pending)"]
        WP06a["WP-06a [Gemini DONE]<br/>Neutral Options + K5 Bridge"]
        WP09["WP-09 [Gemini DONE]<br/>Rebrand Aliasing"]
        WP10["WP-10 [Gemini DONE]<br/>Jev LLM + Calibration (CI)"]
        WP11["WP-11 [Gemini]<br/>K2 ACP (Grok/Cursor) + Pilot"]
        WP12["WP-12 [Gemini]<br/>Keychain + K2 Seam + Policy"]
        WP06b["WP-06b [Gemini]<br/>agy Driver (No Live Run)"]
    end

    subgraph CurLane["Cursor Lane (cursor/tauri-host-run-8247 -> Gemini FIFO Review -> integration/nous-desktop)"]
        WP07["WP-07 [Cursor]<br/>Cursor Driver + Replay"]
        WP08["WP-08 [Cursor]<br/>Rust Smoke + Cursor Turn"]
        WP13["WP-13 [Cursor]<br/>WorkPage + Sidebar"]
        WP14["WP-14 [Cursor]<br/>Thinking + Tools + Plan"]
        WP15["WP-15 [Cursor]<br/>Hardened Diff + Perm Bar"]
        WP16["WP-16 [Cursor]<br/>T3 Settings UI"]
        WP17["WP-17 [Cursor]<br/>Desk Settings + ReplayGate"]
    end

    subgraph FinalGate["Final Acceptance (integration/nous-desktop)"]
        WP18["WP-18 [Gemini]<br/>49-Mig PG + E2E + Docs"]
    end

    WP01 --> WP02
    WP02 --> WP03
    WP02 --> WP07
    WP03 --> WP04
    WP03 --> WP13
    WP04 --> WP05
    WP04 --> WP08
    WP04 --> WP15
    WP05 --> WP06a
    WP05 --> WP11
    WP06a --> WP09
    WP06a --> WP11
    WP06a --> WP14
    WP06a --> WP17
    WP06a --> WP07
    WP07 --> WP08
    WP07 --> WP11
    WP07 --> WP13
    WP07 --> WP17
    WP08 --> WP12
    WP08 --> WP13
    WP09 --> WP10
    WP09 --> WP18
    WP10 --> WP11
    WP11 --> WP12
    WP11 --> WP18
    WP12 --> WP06b
    WP12 --> WP16
    WP12 --> WP18
    WP06b --> WP18
    WP13 --> WP14
    WP14 --> WP15
    WP15 --> WP16
    WP15 --> WP17
    WP16 --> WP17
    WP17 --> WP18

    %% --- Update live node statuses below ---
    class WP01,WP02,WP03,WP04,WP06a,WP09,WP10 done
    class WP05 held
    class WP06b,WP07,WP08,WP11,WP12,WP13,WP14,WP15,WP16,WP17,WP18 pending
```

---

## 2. Work Package Ledger (19 WPs)

| WP | Owner | `depends_on` | Status | Branch | Integration Merge SHA (`integration/nous-desktop`) | Static / Unit Checks | Gemini Review | Visual / DB / Live Proof |
|---|---|---|---|---|---|---|---|---|
| `WP-01` | Gemini | `none` | `DONE` | `gemini/agy-harness` | `published 2dc0d1a (tree 4ae17a4) — in Gate A 22f6445` | `cargo test`, `cargo clippy`, `npm run typecheck`, `acp-desk`+`acp-replay` | Self + verified | Wire fixtures + reap unit proof |
| `WP-02` | Gemini | `WP-01` | `DONE` | `gemini/agy-harness` | `published c7b4caf (local c4929e1) — in Gate A 22f6445` | Guard suite + `npm run typecheck` | Self + verified | Confinement guard suite + no-login spawn check (pre-v2.3 OQs reconciled in `WP-18`) |
| `WP-03` | Gemini | `WP-02` | `DONE` | `gemini/agy-harness` | `published dcd7e6e (local 23479b0) — in Gate A 22f6445` | Separation guard + `host-control-surface` tests | Self + verified | Separation ADR & selector tests |
| `WP-04` | Gemini | `WP-03` | `DONE` | `gemini/agy-harness` | `published f5daaca (local 78f75f1) — in Gate A 22f6445` | `cargo test`, `cargo clippy`, `permission-policy` guard | Self + verified | Symlink/drive-letter + `OQ-3` sensitive-file `AskUser` (`60s`) + expiring thread-allow tests |
| `WP-05` | Gemini | `WP-04` | `implemented, acceptance held (live smoke pending)` | `gemini/agy-harness` | `published 40a6c85 (local 9b7f7ba) — in Gate A 22f6445; acceptance held per OQ-7` | `cargo test`, `cargo clippy` (mock-ACP stdio only) | Held (`OQ-7`) | `mock-proven only` (`_x.ai/*` + `messageId` + `20s` `"grok_not_honoring_permissions"` watchdog; live `grok` `UNPROVEN` — `WP-05` §5.4 smoke required) |
| `WP-06a` | Gemini | `WP-05` | `DONE` | `gemini/agy-harness` | `published 0b1b181 (local 815a30a) — in Gate A 22f6445` | `cargo test`, `cargo clippy`, `native-start-context-acp` | Self + verified | Mock `options.rs` + K5 `start-context` bridge test |
| `WP-06b` | Gemini | `WP-12` | `<pending>` | `gemini/agy-harness` | `-` | `-` | N/A | Mock `agy` stdio + `OQ-2` (`"third-party via agy"`, never default/fallback) + `OQ-5` (`default, owner skipped`) tests (`0` live `agy` spawned) |
| `WP-07` | Cursor | `WP-02, WP-06a` | `<pending>` | `cursor/tauri-host-run-8247` | `-` | `-` | `<PENDING>` | Mock `cursor-agent` + replay dedup + `ALL_HARNESSES` no-login check |
| `WP-08` | Cursor | `WP-04, WP-07` | `<pending>` | `cursor/tauri-host-run-8247` | `-` | `-` | `<PENDING>` | `<acp_real_turn.rs mock + 1 real cursor-agent turn + SQL check>` |
| `WP-09` | Gemini | `WP-06a` | `DONE` | `gemini/agy-harness` | `published 1090357 (local 27a6dea) — in Gate A 22f6445` | `cargo test`, `npm test`, 48-mig PG check | Self + verified | 48-mig `lifecycle_events` alias view + empty-env non-shadowing + guard pass |
| `WP-10` | Gemini | `WP-09` | `DONE` | `gemini/agy-harness` | `published d069c74 (local d426343, tree 1d1cfa1) — in Gate A 22f6445` | `npm run typecheck`, knowledge suites, 49-mig PG check | Self + verified | 49-mig PG pass + `n`/`n_min`/CI default-off + `active_source` column |
| `WP-11` | Gemini | `WP-05, WP-06a, WP-07, WP-10` | `<pending>` | `gemini/agy-harness` | `-` | `-` | N/A | `<fake-ACP + live cursor only; grok row deferred_by_owner (0 grok spawned, adit-grok-deferral.md); agy dropped; manual agy deferred = PASS>` |
| `WP-12` | Gemini | `WP-08, WP-11` | `<pending>` | `gemini/agy-harness` | `-` | `-` | N/A | `<self-provisioned Linux Secret Service or UNPROVEN + k2-dispatch-once.ts + per-replay fallback confirmation + Windows/macOS UNPROVEN>` |
| `WP-13` | Cursor | `WP-03, WP-07, WP-08` | `<pending>` | `cursor/tauri-host-run-8247` | `-` | `-` | `<PENDING>` | `<screenshots: WorkPage + sidebar (merge gated on WP-08 PASS)>` |
| `WP-14` | Cursor | `WP-06a, WP-13` | `<pending>` | `cursor/tauri-host-run-8247` | `-` | `-` | `<PENDING>` | `<screenshots: thinking + tools + plan + "third-party via agy" picker>` |
| `WP-15` | Cursor | `WP-04, WP-14` | `<pending>` | `cursor/tauri-host-run-8247` | `-` | `-` | `<PENDING>` | `<malicious-.git/config RCE test + screenshots: SHA + Diff Drawer + Perm Bar>` |
| `WP-16` | Cursor | `WP-12, WP-15` | `<pending>` | `cursor/tauri-host-run-8247` | `-` | `-` | `<PENDING>` | `<screenshots: T3 Settings panels (autoFallback=true, third-party agy visible, OQ-5 default/owner skipped, no per-project consent) + activeSource>` |
| `WP-17` | Cursor | `WP-06a, WP-07, WP-15, WP-16` | `<pending>` | `cursor/tauri-host-run-8247` | `-` | `-` | `<PENDING>` | `<final dark/light screenshot matrix + per-replay prompt+context confirmation banner>` |
| `WP-18` | Gemini | `WP-06b, WP-09, WP-11, WP-12, WP-17` | `<pending>` | `integration/nous-desktop` | `-` | `-` | N/A (final gate) | `<49-mig PG + 3-layer E2E (Rust desktop_acp_e2e + google-chrome dist/ + xvfb nous-host smoke) w/o live agy/grok + WP-05 live grok smoke PASS or Adit's answer to the waiver ask (OQ-7) + DoD UNPROVEN labels + PR #17 -> main sign-off (OQ-6)>` |

---

## 3. Completed Since Last Report

- **Summary of completed deltas:** `WP-01` (`2dc0d1a`), `WP-02` (`c7b4caf`), `WP-03` (`dcd7e6e`), `WP-04` (`f5daaca`), `WP-05` (`40a6c85` — **`implemented, acceptance held (live smoke pending)`** per `OQ-7`), `WP-06a` (`0b1b181`), `WP-09` (`1090357`), and `WP-10` (`d069c74` / local `d426343`, shared tree `1d1cfa1`) published on `origin/gemini/agy-harness` (PR #18).
- **Captured Visual Proofs (UI WPs):** `<none yet — WP-13 may start early on wire fixtures after Sync Gate A + WP-07; merges gated behind WP-08 PASS>`

---

## 4. Gemini Code Review Log (Cursor Outputs — Single `agy` FIFO)

| WP | Review FIFO Slot | Attempt # | Rework Merge SHA | Verdict | Critical | Important | Minor | Key Symbol / File Notes |
|---|---|---|---|---|---:|---:|---:|---|
| `<WP-xx>` | `<fifo-seq / session-id>` | `1` | `<n/a \| merge SHA>` | `<PASS \| REWORK_REQUIRED>` | `0` | `0` | `0` | `<summary>` |

---

## 5. K2/K3 Empirical Calibration & Subscription Budget Meter (`WP-10` / `WP-11`)

> **Item 4b:** `agy` is excluded from `NOUS_K2_ADAPTER` and K2 batch pilots (`agy` stays an interactive desk harness only).

| Harness / Runner | Smallest Model Tested | `n / n_min` | Capsules Used / Ceiling | Schema Valid (`validateSemanticResult`) | Brier Score (`95% CI`) | 5-Bin ECE (`>=10/bin`) | Band-1 Abstention (`95% CI`) | 429 / Auth Errors |
|---|---|---|---:|---:|---:|---:|---:|---:|
| `fake-acp` (CI/test) | `synthetic-deterministic` | `0 / 100` | `10 / 10` | `-` | `-` | `insufficient_sample` | `-` | `0` |
| `cursor-agent` | `<cheapest advertised>` | `0 / 100` | `0 / 10` | `-` | `-` | `insufficient_sample` | `-` | `0` |
| `grok-build` | `<lightweight/default>` | `0 / 100` | `0 / 10` | `-` | `-` | `insufficient_sample` | `-` | `0` |

- **Post-FIFO Manual `agy` Interactive Check (outside FIFO, ONLY on Adit's explicit go):** `status=deferred (PASS for automated gate)`

---

## 6. Next Directed Queue & Decisions for Adit

1. **Currently Executing:** `<WP id>` (v2.4 baseline: Sync Gate A executed at `22f6445`; PLAN v2.4 docs commit pending owner push approval)
2. **Next Unblocked (Gate A done):** `WP-07` (`Cursor` — Cursor Driver + Replay; unlocks `WP-08`, `WP-11`, and offline `WP-13`)
3. **Owner Approvals & Acceptance Gates:**
   - **Sync Gate A (`OQ-6`) — EXECUTED at `22f6445` (v2.4 `M10`): PR #18 merged, PR #17 → `main` open, `integration/nous-desktop` created.** Historical approval scope: pushing PLAN v2.3, merging `origin/main` + `origin/gemini/agy-harness` into `cursor/tauri-host-run-8247`, creating `origin/integration/nous-desktop`, fast-forwarding `gemini/agy-harness`, retargeting **PR #17 directly to `main`** (`docs/tauri-host-direction` retired), merging PR #18, and verifying `git merge-base --is-ancestor` + `^{tree}` equality.
   - **`WP-05` Held Acceptance Gate (`OQ-7`):** Code `40a6c85` stays on branch, but `WP-05` remains **`implemented, acceptance held (live smoke pending)`** until `grok` is installed and `WP-05` §5.4 live smoke passes (or Adit grants an explicit owner waiver before `WP-18` final acceptance). v2.4: `grok` 1.0.104 installed but not signed in; owner deferral on file ([`./inputs/adit-grok-deferral.md`](./inputs/adit-grok-deferral.md)) blocks live `grok` in `WP-11` but is NOT the `WP-18` written waiver — ask Adit before `WP-18` `PASS`.
   - **Settled OQ Policy Active (`./inputs/adit-oq-answers.md`):** `OQ-1` (`autoFallbackEnabled = true`), `OQ-2` (`hideThirdPartyAgyModels = false`, `"third-party via agy"`, never default/fallback, explicit pick allowed), `OQ-3` (in-workspace sensitive files `AskUser` `60s`, outside `Denied`), `OQ-4` (per-project consent OFF / drop `crossVendorFallbackConsent`, confirm each replay of prompt + context via `fallback_replay_pending` / `acp_respond_fallback_replay`), `OQ-5` (`default, owner skipped`: `useOsKeychain = true`, `authMode = 'cli_login'`, badged env override only).
