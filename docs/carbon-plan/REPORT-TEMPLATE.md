# Nous Control Plane Progress Report — `<YYYY-MM-DD HH:MM WIB>`

- **Trajectory:** `<ON_TRACK | AT_RISK | BLOCKED | READY_FOR_MERGE>`
- **Aggregator Checkpoint:** `<Cycle # / Cadence: Watchdog | Hourly (clean integration worktree) | Morning Digest>`
- **Integration Branch (`integration/nous-desktop`):** `<HEAD 40-char SHA | tree SHA | awaiting Sync Gate A creation on origin>`
- **Gemini Branch (`gemini/agy-harness`):** `WP-01 (published 2dc0d1a; tree 4ae17a4)` / Plan v2.1 (`744dadb`; tree `504d4ca`) / `<latest HEAD + tree SHA>` (PR #18 empty/closed after Sync Gate A FF)
- **Cursor Branch (`cursor/tauri-host-run-8247`):** `044d98d51a78a8723e00e628c059f3614e258531` (PR #17 base: `docs/tauri-host-direction`, 41 ahead / 3 behind `main`) / `<latest HEAD + tree SHA>`
- **Single-`agy` FIFO Lock (Loop 1 Sole Launcher + `flock`):** `agy_active_processes=<0|1>` · `agy_owned_pid=<none|pid>` · `foreign_agy_detected=<false|true>` · `fifo_queue=<empty | list>`
- **Subscription Account Health:** `agy=<OK|RATE_LIMIT|AUTH_REQ>` · `cursor=<OK|RATE_LIMIT|AUTH_REQ>` · `grok=<OK|RATE_LIMIT|AUTH_REQ|UNINSTALLED>` · `429_count=<0>`
- **Owner Decisions Needed:** `OQ-1..OQ-7 (blocked-on-owner defaults active)` · `<Sync Gate A tree + merge-base 2dc0d1a | PR #17 + main merge path | Optional manual post-FIFO live agy/grok go>`

---

## 1. Directed Work Graph (Live Status)

> Update the `class <WP> <status>` lines below on every report (`done` = green, `in_progress` = blue, `in_review` = amber, `blocked` = red, `pending` = slate). Graph edges match [`PLAN.md`](./PLAN.md) and every `WP-xx.md` `depends_on=` header 1:1.

```mermaid
flowchart LR
    classDef done fill:#166534,stroke:#22c55e,color:#ffffff
    classDef in_progress fill:#1d4ed8,stroke:#60a5fa,color:#ffffff
    classDef in_review fill:#b45309,stroke:#f59e0b,color:#ffffff
    classDef blocked fill:#991b1b,stroke:#f87171,color:#ffffff
    classDef pending fill:#334155,stroke:#94a3b8,color:#e2e8f0

    subgraph GateA["Phase 0 / 1A: Modular Seam + Sync Gate A"]
        WP01["WP-01 [Gemini DONE]<br/>Split ACP + Hooks + Reap"]
        WP02["WP-02 [Gemini]<br/>Early Docs + Guards"]
    end

    subgraph GemCore["Gemini Serialized FIFO Lane (gemini/agy-harness -> integration/nous-desktop)"]
        WP03["WP-03 [Gemini]<br/>ACP vs HostControl ADR"]
        WP04["WP-04 [Gemini]<br/>Canonical Perms + tempfile"]
        WP05["WP-05 [Gemini]<br/>Grok Extensions + Auth"]
        WP06a["WP-06a [Gemini]<br/>Neutral Options + K5 Bridge"]
        WP09["WP-09 [Gemini]<br/>Rebrand Aliasing"]
        WP10["WP-10 [Gemini]<br/>Jev LLM + Calibration (CI)"]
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
        WP17["WP-17 [Cursor]<br/>Desk Settings + Evidence"]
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
    class WP01 done
    class WP02,WP03,WP04,WP05,WP06a,WP06b,WP07,WP08,WP09,WP10,WP11,WP12,WP13,WP14,WP15,WP16,WP17,WP18 pending
```

---

## 2. Work Package Ledger (19 WPs)

| WP | Owner | `depends_on` | Status | Branch | Integration Merge SHA (`integration/nous-desktop`) | Static / Unit Checks | Gemini Review | Visual / DB / Live Proof |
|---|---|---|---|---|---|---|---|---|
| `WP-01` | Gemini | `none` | `DONE` | `gemini/agy-harness` | `published 2dc0d1a (tree 4ae17a4) — awaiting Sync Gate A` | `cargo test`, `cargo clippy`, `npm run typecheck`, `acp-desk`+`acp-replay` | Self + verified | Wire fixtures + reap unit proof |
| `WP-02` | Gemini | `WP-01` | `<pending>` | `gemini/agy-harness` | `-` | `-` | N/A | Confinement guard suite + no-login spawn check |
| `WP-03` | Gemini | `WP-02` | `<pending>` | `gemini/agy-harness` | `-` | `-` | N/A | Separation guard |
| `WP-04` | Gemini | `WP-03` | `<pending>` | `gemini/agy-harness` | `-` | `-` | N/A | Symlink/drive-letter + expiring thread-allow + non-blocking perm tests |
| `WP-05` | Gemini | `WP-04` | `<pending>` | `gemini/agy-harness` | `-` | `-` | N/A | `mock-proven only` (`_x.ai/*` + `messageId` + 20s `"grok_not_honoring_permissions"` watchdog; live `grok` `UNPROVEN`) |
| `WP-06a` | Gemini | `WP-05` | `<pending>` | `gemini/agy-harness` | `-` | `-` | N/A | Mock `options.rs` + K5 `start-context` test |
| `WP-06b` | Gemini | `WP-12` | `<pending>` | `gemini/agy-harness` | `-` | `-` | N/A | Mock `agy` stdio + `OQ-2`/`OQ-5` tests (`0` live `agy` spawned) |
| `WP-07` | Cursor | `WP-02` | `<pending>` | `cursor/tauri-host-run-8247` | `-` | `-` | `<PENDING>` | Mock `cursor-agent` + replay dedup + `ALL_HARNESSES` no-login check |
| `WP-08` | Cursor | `WP-04, WP-07` | `<pending>` | `cursor/tauri-host-run-8247` | `-` | `-` | `<PENDING>` | `<acp_real_turn.rs mock + 1 real cursor-agent turn + SQL check>` |
| `WP-09` | Gemini | `WP-06a` | `<pending>` | `gemini/agy-harness` | `-` | `-` | N/A | `<48-mig alias view + empty-env test + guard pass>` |
| `WP-10` | Gemini | `WP-09` | `<pending>` | `gemini/agy-harness` | `-` | `-` | N/A | `<49-mig PG pass + n/n_min/CI default-off + activeSource column>` |
| `WP-11` | Gemini | `WP-05, WP-06a, WP-07, WP-10` | `<pending>` | `gemini/agy-harness` | `-` | `-` | N/A | `<fake-ACP + cursor + grok (agy dropped; manual deferred = PASS)>` |
| `WP-12` | Gemini | `WP-08, WP-11` | `<pending>` | `gemini/agy-harness` | `-` | `-` | N/A | `<self-provisioned Linux Secret Service or UNPROVEN + k2-dispatch-once.ts + Windows/macOS UNPROVEN>` |
| `WP-13` | Cursor | `WP-03, WP-07, WP-08` | `<pending>` | `cursor/tauri-host-run-8247` | `-` | `-` | `<PENDING>` | `<screenshots: WorkPage + sidebar (merge gated on WP-08 PASS)>` |
| `WP-14` | Cursor | `WP-06a, WP-13` | `<pending>` | `cursor/tauri-host-run-8247` | `-` | `-` | `<PENDING>` | `<screenshots: thinking + tools + plan>` |
| `WP-15` | Cursor | `WP-04, WP-14` | `<pending>` | `cursor/tauri-host-run-8247` | `-` | `-` | `<PENDING>` | `<malicious-.git/config RCE test + screenshots: SHA + Diff Drawer + Perm Bar>` |
| `WP-16` | Cursor | `WP-12, WP-15` | `<pending>` | `cursor/tauri-host-run-8247` | `-` | `-` | `<PENDING>` | `<screenshots: T3 Settings panels + jev fields + activeSource>` |
| `WP-17` | Cursor | `WP-06a, WP-07, WP-15, WP-16` | `<pending>` | `cursor/tauri-host-run-8247` | `-` | `-` | `<PENDING>` | `<final dark/light screenshot matrix + consent fallback banner>` |
| `WP-18` | Gemini | `WP-06b, WP-09, WP-11, WP-12, WP-17` | `<pending>` | `integration/nous-desktop` | `-` | `-` | N/A (final gate) | `<49-mig PG + windowed Tauri E2E w/o live agy + DoD UNPROVEN labels + PR #17 / OQ-6 sign-off>` |

---

## 3. Completed Since Last Report

- **Summary of completed deltas:** `WP-01 (published 2dc0d1a; tree 4ae17a4)` on PR #18 (`src-tauri/src/acp/{mod,protocol,stderr_ring}.rs`, `src-tauri/src/acp/commands/mod.rs`, `src-tauri/build.rs`, `src-tauri/src/acp/harnesses/{mod,agy,cursor,grok}.rs`, `src/lib/acp-types.ts`, `src/lib/__fixtures__/acp-wire/`).
- **Captured Visual Proofs (UI WPs):** `<none yet — WP-13 may start early on wire fixtures after WP-03 + WP-07; merges gated behind WP-08 PASS>`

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

1. **Currently Executing:** `Awaiting Sync Gate A`
2. **Next Unblocked After Sync Gate A:** `WP-02` (`Gemini` — Early Governance/Doc Revisions + Guards)
3. **Critical Escalations / Decisions Needed from Adit:**
   - **Sync Gate A:** Publish PLAN v2.2 to `PR #18`, create `origin/integration/nous-desktop`, fast-forward `cursor/tauri-host-run-8247` (closing PR #18 cleanly), verify matching `git rev-parse <ref>^{tree}`, and verify `git merge-base --is-ancestor 2dc0d1a origin/integration/nous-desktop`.
   - **Open Owner Questions (`OQ-1`–`OQ-7` in `PLAN.md`):** Confirm or keep `blocked-on-owner` safe defaults (desk `autoFallbackEnabled=false`, hide vs badged `"third-party via agy"`, `.env*`/`*.pem` `AskUser` never auto-allow, cross-harness `crossVendorFallbackConsent=false`, visible `useOsKeychain` + `authMode`, `PR #17` `docs/tauri-host-direction` + `main` merge landing path, and Grok `mock-proven only` vs hold `WP-05`).
