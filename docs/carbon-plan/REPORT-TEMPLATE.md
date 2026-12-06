# Nous Control Plane Progress Report — `<YYYY-MM-DD HH:MM WIB>`

- **Trajectory:** `<ON_TRACK | AT_RISK | BLOCKED | READY_FOR_MERGE>`
- **Aggregator Checkpoint:** `<Cycle # / Cadence: Watchdog | Hourly | Morning Digest>`
- **Gemini Branch (`gemini/agy-harness`):** `<HEAD 40-char SHA or not yet created>`
- **Cursor Branch (`cursor/tauri-host-run-8247`):** `<HEAD 40-char SHA>`
- **Subscription Account Health:** `agy=<OK|RATE_LIMIT|AUTH_REQ>` · `cursor=<OK|RATE_LIMIT|AUTH_REQ>` · `grok=<OK|RATE_LIMIT|AUTH_REQ>` · `429_count=<0>`
- **Owner Decisions Needed:** `<None — executing autonomously | Action item #1...>`

---

## 1. Directed Work Graph (Live Status)

> Update the `class <WP> <status>` lines below on every report (`done` = green, `in_progress` = blue, `in_review` = amber, `blocked` = red, `pending` = slate).

```mermaid
flowchart LR
    classDef done fill:#166534,stroke:#22c55e,color:#ffffff
    classDef in_progress fill:#1d4ed8,stroke:#60a5fa,color:#ffffff
    classDef in_review fill:#b45309,stroke:#f59e0b,color:#ffffff
    classDef blocked fill:#991b1b,stroke:#f87171,color:#ffffff
    classDef pending fill:#334155,stroke:#94a3b8,color:#e2e8f0

    subgraph GateA["Phase 0 / 1A: Shared Gate"]
        WP01["WP-01 [Gemini]<br/>ACP Split + Paths + Reap"]
    end

    subgraph GemLane["Gemini / Carbon Lane (gemini/agy-harness)"]
        WP02["WP-02 [Gemini]<br/>agy Harness + K5 Bridge"]
        WP07["WP-07 [Gemini]<br/>Jev Calibrated Prob + Mig 48"]
        WP08["WP-08 [Gemini]<br/>Small-Model ACP Pilot"]
        WP09["WP-09 [Gemini]<br/>BYOK Keyfile + Env Isolation"]
    end

    subgraph CurLane["Cursor Lane (cursor/tauri-host-run-8247)"]
        WP03["WP-03 [Cursor]<br/>cursor-agent + Replay"]
        WP04["WP-04 [Cursor]<br/>Unified WorkPage + Sidebar"]
        WP05["WP-05 [Cursor]<br/>Thinking + Tools + Plan"]
        WP06["WP-06 [Cursor]<br/>Diff Drawer + SHA + Perms"]
        WP10["WP-10 [Cursor]<br/>BYOK Modal + Nous Links"]
    end

    subgraph GateB["Phase 4: Final Convergence"]
        WP11["WP-11 [Gemini]<br/>Merge + 48-Mig PG + E2E + Docs"]
    end

    WP01 --> WP02
    WP01 --> WP03
    WP01 --> WP04
    WP04 --> WP05
    WP05 --> WP06
    WP01 --> WP07
    WP02 --> WP08
    WP07 --> WP08
    WP07 --> WP09
    WP06 --> WP10
    WP09 --> WP10
    WP02 & WP03 & WP08 & WP09 & WP10 --> WP11

    %% --- Update live node statuses below ---
    class WP01,WP02,WP03,WP04,WP05,WP06,WP07,WP08,WP09,WP10,WP11 pending
```

---

## 2. Work Package Ledger

| WP | Owner | Status | Branch | Base SHA -> Head SHA | Static / Unit Checks | Gemini Review | Visual / DB Proof |
|---|---|---|---|---|---|---|---|
| `WP-01` | Gemini | `<pending>` | `gemini/agy-harness` | `-` | `-` | N/A (self + checks) | `-` |
| `WP-02` | Gemini | `<pending>` | `gemini/agy-harness` | `-` | `-` | N/A (self + checks) | `-` |
| `WP-03` | Cursor | `<pending>` | `cursor/tauri-host-run-8247` | `-` | `-` | `<PENDING>` | `-` |
| `WP-04` | Cursor | `<pending>` | `cursor/tauri-host-run-8247` | `-` | `-` | `<PENDING>` | `<screenshots>` |
| `WP-05` | Cursor | `<pending>` | `cursor/tauri-host-run-8247` | `-` | `-` | `<PENDING>` | `<screenshots>` |
| `WP-06` | Cursor | `<pending>` | `cursor/tauri-host-run-8247` | `-` | `-` | `<PENDING>` | `<screenshots>` |
| `WP-07` | Gemini | `<pending>` | `gemini/agy-harness` | `-` | `-` | N/A (self + checks) | `<48-mig PG pass>` |
| `WP-08` | Gemini | `<pending>` | `gemini/agy-harness` | `-` | `-` | N/A (self + checks) | `<pilot metrics>` |
| `WP-09` | Gemini | `<pending>` | `gemini/agy-harness` | `-` | `-` | N/A (self + checks) | `<security:audit>` |
| `WP-10` | Cursor | `<pending>` | `cursor/tauri-host-run-8247` | `-` | `-` | `<PENDING>` | `<screenshot bundle>` |
| `WP-11` | Gemini | `<pending>` | `gemini/agy-harness` | `-` | `-` | N/A (final gate) | `<E2E + PG + Docs>` |

---

## 3. Completed Since Last Report

- **Summary of completed deltas:** `<bullet list with exact commit SHAs and changed components>`
- **Captured Visual Proofs (UI WPs):**
  - `<link or path to dark/light screenshots, diff drawer, thinking timer, permission bar>`

---

## 4. Gemini Code Review Log (Cursor Outputs)

| WP | Review Session (`agy` ID) | Attempt # | Verdict | Critical | Important | Minor | Key `file:line` Notes |
|---|---|---|---|---:|---:|---:|---|
| `<WP-xx>` | `<conversation-id>` | `1` | `<PASS \| REWORK_REQUIRED>` | `0` | `0` | `0` | `<summary>` |

---

## 5. K2/K3 Empirical Calibration & Subscription Budget Meter (`WP-07` / `WP-08`)

| Harness | Smallest Model Tested | Capsules Used / Ceiling | Schema Valid (`validateSemanticResult`) | Brier Score | 5-Bin ECE | Band-1 Abstention Accuracy | 429 / Auth Errors |
|---|---|---:|---:|---:|---:|---:|---:|
| `agy` | `gemini-4-hydrogen` | `0 / 10` | `-` | `-` | `-` | `-` | `0` |
| `cursor-agent` | `<advertised-fast>` | `0 / 10` | `-` | `-` | `-` | `-` | `0` |
| `grok-build` | `<lightweight-default>` | `0 / 10` | `-` | `-` | `-` | `-` | `0` |

---

## 6. Next Directed Queue & Decisions for Adit

1. **Currently Executing:** `<WP-xx (Owner) on branch>`
2. **Next Unblocked on Review Pass:** `<WP-yy>`
3. **Critical Escalations / Decisions Needed from Adit:** `<None — sleep undisturbed | Specific Yes/No or Login instruction>`
