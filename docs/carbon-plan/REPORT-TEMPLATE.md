# Nous Control Plane Progress Report — `<YYYY-MM-DD HH:MM WIB>`

- **Trajectory:** `<ON_TRACK | AT_RISK | BLOCKED | READY_FOR_MERGE>`
- **Aggregator Checkpoint:** `<Cycle # / Cadence: Watchdog | Hourly | Morning Digest>`
- **Integration Branch (`integration/nous-desktop`):** `<HEAD 40-char SHA | awaiting Sync Gate A push of 63d3325>`
- **Gemini Branch (`gemini/agy-harness`):** `63d332509441c70ee41f7f115eb3cd2819deac67` (`WP-01` local DONE) / `<latest 40-char SHA>`
- **Cursor Branch (`cursor/tauri-host-run-8247`):** `<HEAD 40-char SHA>`
- **Single-`agy` FIFO Lock:** `agy_active_processes=<0|1>` (`MUST be <= 1`) · `fifo_queue=<empty | list>`
- **Subscription Account Health:** `agy=<OK|RATE_LIMIT|AUTH_REQ>` · `cursor=<OK|RATE_LIMIT|AUTH_REQ>` · `grok=<OK|RATE_LIMIT|AUTH_REQ|UNINSTALLED>` · `429_count=<0>`
- **Owner Decisions Needed:** `<Sync Gate A push of 63d332509441c70ee41f7f115eb3cd2819deac67 | None — executing autonomously | Action item>`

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
        WP01["WP-01 [Gemini]<br/>Split ACP + Hooks + Reap"]
        WP02["WP-02 [Gemini]<br/>Early Docs + Guards"]
    end

    subgraph GemCore["Gemini Serialized FIFO Lane (gemini/agy-harness -> integration/nous-desktop)"]
        WP03["WP-03 [Gemini]<br/>ACP vs HostControl ADR"]
        WP04["WP-04 [Gemini]<br/>Canonical Perms + Symlinks"]
        WP05["WP-05 [Gemini]<br/>Grok Extensions + Auth"]
        WP06["WP-06 [Gemini]<br/>agy Driver + K5 Bridge"]
        WP09["WP-09 [Gemini]<br/>Rebrand Aliasing"]
        WP10["WP-10 [Gemini]<br/>Jev LLM + Calibration"]
        WP11["WP-11 [Gemini]<br/>Multi-ACP K2 Pilot"]
        WP12["WP-12 [Gemini]<br/>Keychain + Settings Backend"]
    end

    subgraph CurLane["Cursor Lane (cursor/tauri-host-run-8247 -> Gemini FIFO Review -> integration/nous-desktop)"]
        WP07["WP-07 [Cursor]<br/>Cursor Driver + Replay"]
        WP08["WP-08 [Cursor]<br/>Cursor Real-Turn Smoke"]
        WP13["WP-13 [Cursor]<br/>WorkPage + Sidebar"]
        WP14["WP-14 [Cursor]<br/>Thinking + Tools + Plan"]
        WP15["WP-15 [Cursor]<br/>Diff Drawer + Perm Bar"]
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
    WP05 --> WP06
    WP05 --> WP11
    WP06 --> WP09
    WP06 --> WP11
    WP06 --> WP14
    WP06 --> WP17
    WP07 --> WP08
    WP07 --> WP11
    WP07 --> WP17
    WP08 --> WP13
    WP09 --> WP10
    WP09 --> WP18
    WP10 --> WP11
    WP11 --> WP12
    WP11 --> WP18
    WP12 --> WP16
    WP12 --> WP18
    WP13 --> WP14
    WP14 --> WP15
    WP15 --> WP16
    WP15 --> WP17
    WP16 --> WP17
    WP17 --> WP18

    %% --- Update live node statuses below ---
    class WP01 done
    class WP02,WP03,WP04,WP05,WP06,WP07,WP08,WP09,WP10,WP11,WP12,WP13,WP14,WP15,WP16,WP17,WP18 pending
```

---

## 2. Work Package Ledger

| WP | Owner | Status | Branch | Integration Merge SHA (`integration/nous-desktop`) | Static / Unit Checks | Gemini Review | Visual / DB / Live Proof |
|---|---|---|---|---|---|---|---|
| `WP-01` | Gemini | `DONE` | `gemini/agy-harness` | `pending Sync Gate A push of 63d332509441c70ee41f7f115eb3cd2819deac67` | `cargo test`, `cargo clippy`, `npm run typecheck`, `acp-desk`+`acp-replay` | Self + verified | Wire fixtures + reap unit proof |
| `WP-02` | Gemini | `<pending>` | `gemini/agy-harness` | `-` | `-` | N/A | Confinement guard suite |
| `WP-03` | Gemini | `<pending>` | `gemini/agy-harness` | `-` | `-` | N/A | Separation guard |
| `WP-04` | Gemini | `<pending>` | `gemini/agy-harness` | `-` | `-` | N/A | Symlink/drive-letter + non-blocking perm tests |
| `WP-05` | Gemini | `<pending>` | `gemini/agy-harness` | `-` | `-` | N/A | `_x.ai/*` + `messageId` unit tests |
| `WP-06` | Gemini | `<pending>` | `gemini/agy-harness` | `-` | `-` | N/A | Mock `agy` + K5 `start-context` test |
| `WP-07` | Cursor | `<pending>` | `cursor/tauri-host-run-8247` | `-` | `-` | `<PENDING>` | Mock `cursor-agent` + replay dedup |
| `WP-08` | Cursor | `<pending>` | `cursor/tauri-host-run-8247` | `-` | `-` | `<PENDING>` | `<1 real cursor-agent turn + SQL check>` |
| `WP-09` | Gemini | `<pending>` | `gemini/agy-harness` | `-` | `-` | N/A | `<48-mig alias view + guard pass>` |
| `WP-10` | Gemini | `<pending>` | `gemini/agy-harness` | `-` | `-` | N/A | `<49-mig PG pass + calibration metrics>` |
| `WP-11` | Gemini | `<pending>` | `gemini/agy-harness` | `-` | `-` | N/A | `<fake-ACP + cursor + grok + guarded agy>` |
| `WP-12` | Gemini | `<pending>` | `gemini/agy-harness` | `-` | `-` | N/A | `<keychain + redaction + security:audit>` |
| `WP-13` | Cursor | `<pending>` | `cursor/tauri-host-run-8247` | `-` | `-` | `<PENDING>` | `<screenshots: WorkPage + sidebar>` |
| `WP-14` | Cursor | `<pending>` | `cursor/tauri-host-run-8247` | `-` | `-` | `<PENDING>` | `<screenshots: thinking + tools + plan>` |
| `WP-15` | Cursor | `<pending>` | `cursor/tauri-host-run-8247` | `-` | `-` | `<PENDING>` | `<screenshots: SHA + Diff Drawer + Perm Bar>` |
| `WP-16` | Cursor | `<pending>` | `cursor/tauri-host-run-8247` | `-` | `-` | `<PENDING>` | `<screenshots: T3 Settings panels>` |
| `WP-17` | Cursor | `<pending>` | `cursor/tauri-host-run-8247` | `-` | `-` | `<PENDING>` | `<final dark/light screenshot matrix>` |
| `WP-18` | Gemini | `<pending>` | `integration/nous-desktop` | `-` | `-` | N/A (final gate) | `<49-mig PG + windowed Tauri E2E + docs>` |

---

## 3. Completed Since Last Report

- **Summary of completed deltas:** `WP-01` committed locally at `63d332509441c70ee41f7f115eb3cd2819deac67` (`src-tauri/src/acp/{mod,protocol,stderr_ring}.rs`, `src-tauri/src/acp/commands/mod.rs`, `src-tauri/build.rs`, `src-tauri/src/acp/harnesses/{mod,agy,cursor,grok}.rs`, `src/lib/acp-types.ts`, `src/lib/__fixtures__/acp-wire/`).
- **Captured Visual Proofs (UI WPs):** `<none yet — gated behind WP-08 and WP-13..WP-17>`

---

## 4. Gemini Code Review Log (Cursor Outputs — Single `agy` FIFO)

| WP | Review FIFO Slot | Attempt # | Verdict | Critical | Important | Minor | Key Symbol / File Notes |
|---|---|---|---|---:|---:|---:|---|
| `<WP-xx>` | `<fifo-seq / session-id>` | `1` | `<PASS \| REWORK_REQUIRED>` | `0` | `0` | `0` | `<summary>` |

---

## 5. K2/K3 Empirical Calibration & Subscription Budget Meter (`WP-10` / `WP-11`)

| Harness / Runner | Smallest Model Tested | Capsules Used / Ceiling | Schema Valid (`validateSemanticResult`) | Brier Score | 5-Bin ECE | Band-1 Abstention Accuracy | 429 / Auth Errors |
|---|---|---:|---:|---:|---:|---:|---:|
| `fake-acp` (CI/test) | `synthetic-deterministic` | `10 / 10` | `-` | `-` | `-` | `-` | `0` |
| `cursor-agent` | `<cheapest advertised>` | `0 / 10` | `-` | `-` | `-` | `-` | `0` |
| `grok-build` | `<lightweight/default>` | `0 / 10` | `-` | `-` | `-` | `-` | `0` |
| `agy` (FIFO-guarded) | `gemini-4-hydrogen` | `0 / 10` | `-` | `-` | `-` | `-` | `0` |

---

## 6. Next Directed Queue & Decisions for Adit

1. **Currently Executing:** `Awaiting Sync Gate A`
2. **Next Unblocked After Sync Gate A:** `WP-02` (`Gemini` — Early Governance/Doc Revisions + Guards)
3. **Critical Escalations / Decisions Needed from Adit:** `Push local gemini/agy-harness (63d332509441c70ee41f7f115eb3cd2819deac67) to GitHub, create integration/nous-desktop, and fast-forward cursor/tauri-host-run-8247.`
