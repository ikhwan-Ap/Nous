# Nous Desktop & ACP Control Plane — Carbon Master Implementation Plan

- **Author:** Gemini / Carbon (`agy` Orchestrator — Lead Architect)
- **Audited Base Branch & SHA:** `cursor/tauri-host-run-8247` at `882595bb84342783b10669831c786752805c160a` (PR #17; verify current remote HEAD before starting any WP because active `agy`/desktop commits are in flight)
- **Active Gemini Implementation Branch:** `gemini/agy-harness` (branched from `cursor/tauri-host-run-8247`)
- **Active Cursor Implementation Branch:** `cursor/tauri-host-run-8247`
- **Companion Deliverables:**
  - [`SCHEDULE.md`](./SCHEDULE.md) — Autonomous monitoring cadence, Carbon busy-check protocol, and owner escalation rules
  - [`REPORT-TEMPLATE.md`](./REPORT-TEMPLATE.md) — Visual Mermaid work-graph progress report & proof ledger format
  - [`WP-01.md`](./WP-01.md)–[`WP-11.md`](./WP-11.md) — Ordered single-run Work Packages with strict ownership headers and verifiable gates

---

## Owner intent (decomposition)

### Verbatim Owner Messages (Adit)

> **Adit message 1:** "Dah gw approved lu kexnya butuh schedule deh jalanin deh schedule buat ngerjain ini sampe beres beneran thinking jalan itu tauri bener bener gw pengin jalan semua dimana lu tanya gke carbon aja kalau ini gimana bagusnyabbuat plannya gmna pengerjaannya gimana apa perlu audit dulu nggak dan pengerjaan rapinya gimana dari sisi skill gimana skrng superpower apa udah harus gari karphatiy aja biar bagus dan rapi ini tanya intinya gw btuh plannya carbon nentuin arahnya buat k3 atau k2 yang d bilang gak bisa silahkan bisa d uji coba pake model masing masing gpakenmodel terkecil biar jadi probabilitas aja dulu jangan maksa pake subscribtion uji coba malah nanti ke blockir intinya uji coba pake acp dulu aja isitu tapi siapin konfigurasi buat byoknya lalu gw btuh juga jelas thinkingnya ngapain buka apa aja diffnya apaa itu kan ada smua ada shanya juga disitu ini tasknya panjang kasih carbon langsung aja tapi cek dulu dia gawe nggak kalau dia kerja ya BKIN kex chat baru sambil mantap dan schedule harus ada konsepnya gini lu tuh aggregator gak usah kerja fokus lu cuman 1. Fokus ngsh tau ke si carbon buat nyelesein ini bkin plan implementasi sama dia kerjain pake orchestration di pimpin carbon 2.lu juga cuman nyuruh cursor ngerjain plannya yang dari carbon di pecah satu implementasi cursor doang dan ui ux di terapin 3.plan utama aplikasi cuman boleh sama carbon orchestration agy aja dia model kuat 4.gw mantau dan mutusin hasil yang Lu kerjain lu report bagus nggaknya 5.schedular harus ada buat mantau ini gw akan istirahat besok gw cek ..."

> **Adit message 2:** "Baca lagi bro cursor implementasi cursor agy ttp di pegang Gemini. Plan utama Gemini. Cursor selesain cursor doang. Agy sama Gemini bngerjain juga code review dari cursor juga Gemini plan hasil cursor pengecekan Gemini agy Gemini carbon juga dengan orchestration ngerjainnya lalu report hasil grafik kerjaan apa aja harus terarah apa aja dan harus pake schedule bahkan prompt gw ini banyak lu gak Nerima semua kan dua prompt ini mending lu kasih agy deh dua ini biar di pecah dan makd gw apaan jadi lu tau"

### Phrase-by-Phrase Linguistic & Technical Decoding

| Verbatim Casual Indonesian Phrase (with typo gloss) | Decoded Engineering & Operational Requirement |
|---|---|
| *"Dah gw approved lu kexnya [kayaknya] butuh schedule deh jalanin deh schedule buat ngerjain ini sampe beres beneran"* | Direction is approved by PM (Adit). Execution must not depend on manual nudges; a recurring monitoring schedule must drive the work continuously through genuine end-to-end completion while Adit rests overnight. |
| *"thinking jalan itu tauri bener bener gw pengin jalan semua"* | The Tauri desktop application must run genuinely end-to-end (no stubbed panes or disconnected composers), with live agent thinking/reasoning visibly streaming alongside every real harness capability. |
| *"tanya gke [ke] carbon aja kalau ini gimana bagusnyabbuat [bagusnya buat] plannya gmna pengerjaannya gimana apa perlu audit dulu nggak"* | Delegate master architectural planning to Carbon (Gemini Orchestrator on `agy`) to decide plan structure, execution order, and whether a standalone formal audit phase is needed first. |
| *"pengerjaan rapinya gimana dari sisi skill gimana skrng superpower apa udah harus gari [ganti/dari] karphatiy [Karpathy] aja biar bagus dan rapi"* | Evaluate engineering discipline: whether to keep `obra/superpowers` (`docs/superpowers/specs/2026-08-21-checkpoint-wave-execution-design.md`, `.claude/skills/nous-lifecycle/SKILL.md:54`) or adopt Andrej Karpathy's coding guidelines so Cursor and Gemini produce surgical, clean, minimal diffs. |
| *"nentuin arahnya buat k3 atau k2 yang d bilang gak bisa silahkan bisa d uji coba pake model masing masing gpakenmodel [pake model] terkecil biar jadi probabilitas aja dulu jangan maksa pake subscribtion uji coba malah nanti ke blockir intinya uji coba pake acp dulu aja isitu [disitu] tapi siapin konfigurasi buat byoknya"* | Define the K2/K3 direction (`Jev` / TypeSafe System One seam): anything previously claimed "cannot be done" (automated structured K2 classification, confidence/probability output, K3 relation shortlisting) must be empirically tested over ACP using each harness's **smallest/cheapest model**, treating outputs strictly as **calibrated probabilities first** (triage & abstention signals, never unchecked authority). Protect subscription logins against bans/blocks (low volume, serialized, strict pacing, zero hammering), while preparing a **BYOK (Bring Your Own Key)** configuration design for later cutover (`xAI`, `Cursor`, `Google/Gemini`, `Jev`). |
| *"jelas thinkingnya ngapain buka apa aja diffnya apaa itu kan ada smua ada shanya juga disitu"* | Tauri Agent Desk operator visibility must rival `.t3code-ref/`: clearly show live thinking, active step, opened/read files, edited files with inspectable diffs, and Git commit SHAs—while strictly honoring Nous's durable raw-data prohibition in PostgreSQL (`AGENTS.md` Rule 7). |
| *"cek dulu dia gawe [kerja] nggak kalau dia kerja ya BKIN kex [kayak] chat baru sambil mantap [mantau]"* | Before messaging Carbon (`agy`), the outer aggregator must check if Carbon's existing session is busy (`working`); if busy, spin up a new `agy` chat/session rather than blocking or colliding while continuing to monitor. |
| *"lu tuh aggregator gak usah kerja fokus lu cuman 1..5"* + Message 2 (*"cursor implementasi cursor agy ttp di pegang Gemini. Plan utama Gemini. Cursor selesain cursor doang. Agy sama Gemini bngerjain juga code review dari cursor juga Gemini ... report hasil grafik kerjaan apa aja harus terarah"*) | Enforces a **strict 4-actor operating model** with zero ambiguity about branch, implementation, and review ownership (table below). |

### Strict 4-Actor Role Split

| Actor | Owns | Explicitly Forbidden |
|---|---|---|
| **1. Adit (Owner / PM Authority)** | Approves master direction, inspects morning/checkpoint visual graph reports, resolves Tier C / escalation decisions, authorizes final PR #17 merge & release. | Day-to-day manual babysitting of every WP. |
| **2. Outer Aggregator / Scheduler** | Runs the monitoring schedule (`SCHEDULE.md`), checks Carbon busy state (`idle` vs `working`), dispatches one WP at a time, routes Cursor diffs to Gemini for code review, compiles visual Mermaid graph reports (`REPORT-TEMPLATE.md`) for Adit. | Writing product code directly, inventing architectural scope, bypassing Gemini review, or accepting unreviewed diffs. |
| **3. Gemini / Carbon (`agy` Orchestrator)** | **Sole author of the Main Plan** (`docs/carbon-plan/*`); implements the **`agy` (Antigravity) harness**, shared ACP core split, K2/K3 calibrated-probability + small-model ACP pilot, BYOK backend, and final convergence on branch `gemini/agy-harness` (using multi-agent orchestration); **code-reviews and gates every Cursor WP result** against this plan. | Letting Cursor edit `harnesses/agy.rs` or K2/K3 core policy; claiming done without live/DB proof. |
| **4. Cursor Coding Agent** | Implements **ONLY** Cursor CLI (`cursor-agent acp`) harness packages and Cursor-assigned UI/UX packages (`WP-03`, `WP-04`, `WP-05`, `WP-06`, `WP-10`) on branch `cursor/tauri-host-run-8247`, strictly one WP per run following Karpathy rules. | Editing `agy` harness code, modifying K2/K3 semantic contracts, creating its own master plan, bypassing Gemini code review, or running `git push` / merging independently. |

---

## 1. Grounded Repository Audit (`882595b`) & Verdict on Formal Audit Phase

### 1.1 Ground-Truth Findings from Live Source & `.t3code-ref/`

Audited at `cursor/tauri-host-run-8247` (`882595bb84342783b10669831c786752805c160a`) across Tauri host (`src-tauri/`), React UI (`src/`), TypeScript server/knowledge core (`architecture/`), skills (`.claude/skills/`), and the T3 Code reference (`.t3code-ref/`):

1. **Dual Parallel Host Subsystems in Rust (`src-tauri/src/bin/nous-host.rs`)**:
   - `nous-host.rs:53-57, 405-415, 441-457` wires two distinct runtimes: `HostState` (`PtyTransport` + `Supervisor` implementing `nous_local_host/v1` per [`NOUS_TAURI_HOST_ADAPTER_V1.md`](../plans/contracts/NOUS_TAURI_HOST_ADAPTER_V1.md), whose module doc at `nous-host.rs:7-18` notes K5 delivery and canonical pane binding remain unwired) and `AcpRuntime` (`src-tauri/src/acp.rs:302-328`), which drives `grok agent --always-approve stdio`, `cursor-agent acp`, and `agy acp` via nine Tauri commands (`acp_status`, `acp_open`, `acp_prompt`, `acp_interrupt`, `acp_resume`, `acp_catalog`, `acp_select`, `acp_model`, `acp_threads` registered in `src-tauri/build.rs:8-29` and `src-tauri/capabilities/operator.json:8-25`).
   - `AcpRuntime` (`acp.rs:1-1313`) is currently a single 1,313-line file containing all three harnesses (`grok-build`, `cursor-agent`, `agy`), stdio JSON-RPC framing, permission heuristics, and thread state. Editing `agy` and `cursor-agent` in parallel on this monolith guarantees merge conflicts (`SUBAGENTS.md` §3).

2. **Defect — Split-Brain Dual Composer & Cramped Viewport (`src/pages/WorkPage.tsx`, `src/components/workspace/AgentDesk.tsx`)**:
   - `WorkPage.tsx:467-476` mounts `<AgentDesk />` as a secondary upper card (`max-h-64` = 256px scrollable region at `AgentDesk.tsx:281`), while `WorkPage.tsx:517-624` simultaneously mounts a second floating `Work composer` and `<HostSessionPane />` below it. In Tauri, the operator sees two competing composers, and the bottom legacy pane surfaces `HOST_NOT_CONNECTED` / `NOT_ADMITTED` refusals even while the ACP desk works.

3. **Defect — Workspace-Contained Absolute File Paths Are Silently Dropped (`src-tauri/src/acp.rs:1182-1197`, `src/lib/acp-desk.ts:135`, `src/lib/acp-replay.ts:79`)**:
   - `relative_location()` (`acp.rs:1190`) rejects every path where `path.starts_with('/')`, whereas `path_in_workspace()` (`acp.rs:1246`) permits absolute paths under `cwd`. Real `cursor-agent acp` and `agy acp` emit absolute workspace paths in `locations[0].path` and `rawInput.path`. The frontend mirrors this drop (`acp-desk.ts:135`). As a result, **opened and edited files from live Cursor and Antigravity turns vanish from both `AgentDesk` and durable `file_changed` Nous events**.

4. **Defect — Unreaped ACP Child Processes & Unbounded Stderr Buffer (`src-tauri/src/bin/nous-host.rs:464-477`, `src-tauri/src/acp.rs:658-662, 793-795, 819-821`)**:
   - `tauri::RunEvent::Exit` (`nous-host.rs:464-477`) calls `transport.shutdown(SHUTDOWN_DEADLINE)` for `PtyTransport` only; it never shuts down or reaps `AcpRuntime`'s active CLI child. Likewise `select()` (`acp.rs:794`) and `fail()` (`acp.rs:820`) call `child.kill()` without `wait()`, leaking zombie processes. Stderr (`acp.rs:658-662`) calls `read_to_end(&mut sink)` into an unbounded `Vec<u8>`. Compare `.t3code-ref/packages/provider-acp/src/server/AcpSessionRuntime.ts` & `stderr.ts` (bounded ring + secret sanitization).

5. **Defect — Thread Harness Overwrite & Non-Persistent Thread Sidebar (`src-tauri/src/acp.rs:269-280, 358-375`)**:
   - `struct Thread` (`acp.rs:269-280`) stores no `harness` field. `AcpRuntime::threads()` (`acp.rs:367`) populates `harness: meta.harness.clone()` on every snapshot, relabeling previously opened Grok threads as Cursor or Antigravity whenever the user switches the picker. Threads exist only in Rust RAM and disappear on app restart, severing `acp_resume` (`session/load`) across restarts and breaking `permissions: []` (`acp-desk.ts:207`).

6. **Defect — Shell Commands Auto-Allowed by Default in `permission_result` (`src-tauri/src/acp.rs:89-91, 1199-1234`)**:
   - `permission_result()` (`acp.rs:1200`) evaluates `permission_path(params).map(|path| path_in_workspace(&path, cwd)).unwrap_or(true)`. Any ACP `session/request_permission` without a file `path`—such as terminal/shell commands supplying only `rawInput.command`—defaults to `true` (auto-allow) inside the stdout reader thread! Meanwhile `grok-build` passes `--always-approve` (`acp.rs:90`). There is zero interactive Approve/Decline click gate like `.t3code-ref/apps/web/src/components/chat/ComposerPendingApprovalActions.tsx`.

7. **Defect — Broken Mid-Session Model Switching & Static Harness Options (`src-tauri/src/acp.rs:104-122, 423-445, 807-813`, `src/components/workspace/AgentDesk.tsx:253-273`)**:
   - `set_model()` (`acp.rs:807-813`) mutates `meta.model` without sending `session/set_config_option` to open sessions. Dynamic `configOptions` advertised by `agy acp` and `cursor-agent acp` on `session/new` and `session/load` are ignored (`acp.rs:407-414` discards everything except `sessionId`; compare `.t3code-ref/packages/provider-acp/src/server/sessionConfig.ts:67-163`), and `AgentDesk.tsx:271-273` hardcodes `"Model: provider default"` for Cursor. Additionally, `choose_auth_method()` (`acp.rs:47-55`) always prefers `oauth-personal` over `gemini-api-key` even when a user supplies a Gemini API key.

8. **Defect — Missing T3-Grade Operator Transparency (Live Thinking Timer, Grouped Opened Files, Transient Diffs, Commit SHAs)**:
   - Compare `AgentDesk.tsx:281-339` against `.t3code-ref/`:
     - **Thinking:** T3 (`session-logic.ts:431-436`, `AgentElapsed.tsx`) shows streaming reasoning status and elapsed duration; Nous renders a static `<details><summary>Thought</summary>` with no timer or active preview.
     - **Opened vs Edited Files:** T3 (`session-logic.ts:21`, `formatReadToolLabel`) distinguishes read/search file access from file writes and tracks 5 tool lifecycle states (`inProgress`, `completed`, `failed`, `declined`, `stopped`). Nous lumps all `locations` into one flat `files` list.
     - **Diffs & Commit SHAs:** T3 (`DiffPanel.tsx`, `DiffStatLabel.tsx`) provides per-file unified diff inspection, `+`/`-` line counts, and commit visibility. Nous Desktop shows **zero diffs** and tracks **zero Git commit SHAs**, even though `docs/t3-comparison.md:28-29` allows transient bytes in the local window while keeping PostgreSQL strictly bounded (`acp-activity.ts:36-39`).

9. **Defect — Unwired K5 Context Pickup & K2/K3 Calibration Gaps (`architecture/src/server.ts:550-608`, `architecture/src/lib/knowledge/`)**:
   - `server.ts:550-601` already exposes `composeMandatoryTaskProjection` + `routeNativeStartContext` (`/api/host-control/admission/start-context`), and `AcpRuntime::open` already obtains an admitted `executionId` via `start_session` (`acp.rs:384`), yet `acp.rs` never fetches or delivers the K5 task context floor to the harness.
   - In K2/K3: all 47 SQL migrations (`architecture/db/migrations/` ending at `2026-09-16_compiled_context_cache_v2.sql`) and **16** deterministic worker lanes (`architecture/src/cli/lifecycle-worker.ts:128-150`, including `knowledge_publication` at line 53) are live in source. However: `result-validation.ts:171-175` rejects any probability/calibration field as `K2_FIELD_UNKNOWN`; `k2-grok-stand-in.ts` supports only `grok` (not `agy` or `cursor-agent`); `candidate-receipt-persistence.ts:13-19` persists no calibration columns; and `.env.example` documents neither `NOUS_K2_*` nor BYOK configuration. (Note: `README.md:36` and `AGENTS.md` still state 15 lanes and fail-closed `knowledge_publication` expectations—reconcile at `WP-11`.)

### 1.2 Verdict on Whether a Formal Audit Phase Is Needed First

**Decision: No standalone pre-implementation audit WP is required.**
Carbon has already completed the full codebase, `.t3code-ref/`, ACP, UI, server, migration, and K2/K3 audit above against `882595bb84342783b10669831c786752805c160a`. Creating an extra read-only WP would add idle latency and token spend without discovering new structural facts.

Instead, **`WP-01` (`owner=Gemini`) incorporates a bounded Phase 0 Protocol & Modularization Gate** that performs the only two remaining live prerequisites before parallel Gemini/Cursor coding begins:
1. **Sanitized Live Wire Schema Capture**: Run a 1-turn non-mutating handshake check (`initialize` + `session/new` keys) against installed CLIs (`agy acp`, `cursor-agent acp`, `grok agent stdio`) to commit redacted JSON-RPC schema fixtures (`src/lib/__fixtures__/acp-wire/`) capturing real `configOptions`, `modes`, and `locations` shapes with zero tokens or user text.
2. **File-Disjoint ACP Split**: Break `src-tauri/src/acp.rs` into `src-tauri/src/acp/{mod.rs, protocol.rs, stderr_ring.rs, harnesses/{mod.rs, agy.rs, cursor.rs, grok.rs}}` and freeze the v2 snapshot/event types in `src/lib/acp-types.ts`, guaranteeing Gemini (`agy`) and Cursor (`cursor-agent` + UI) never collide on files.

---

## 2. Phased Implementation Plan & Two-Channel Data Law

### 2.1 Architectural Invariant: The Two-Channel Data Law

Adit explicitly requires T3-grade operator visibility—live thinking, what files the agent opens, actual diffs, and commit SHAs—while preserving Nous's durability guarantee (`AGENTS.md` Rule 7, [`NOUS_TAURI_HOST_ADAPTER_V1.md`](../plans/contracts/NOUS_TAURI_HOST_ADAPTER_V1.md) §2, [`docs/t3-comparison.md`](../t3-comparison.md)). Both hold simultaneously by strictly isolating the two data channels:

| Property | Channel 1: Transient Operator Window (Rust <-> Tauri WebView IPC) | Channel 2: Durable Nous Lifecycle & Evidence Ledger (`nous_events` in PostgreSQL) |
|---|---|---|
| **Carries** | Live streamed messages, `agent_thought_chunk` reasoning + elapsed ms timer, full tool targets, interactive permission prompts, on-demand local `git diff` hunks, local `git log` / `HEAD` SHA, transient diff stats | Bounded `acp_activity/v1`: `executionId`, `observationId`, `harness`, `activity`, `toolName`, `toolCategory`, workspace-relative `path`, `baseSha` (40-hex), `headSha` (40-hex), `filesChangedCount`, `stepCount`, `byteCount`, `sha256` `digest` |
| **Retention & Storage** | **RAM only** inside Rust `AcpRuntime` + React state; cleared on `RunEvent::Exit` / thread dispose. Diffs computed on demand from workspace Git (`cwd`). Never written to `localStorage`, logs, or DB. | **PostgreSQL immutable ledger** (`nous_events`) + deterministic worker projections; secret-scanned (`containsBareSecret`) and capped at 10 KiB per event. |
| **Forbidden Content** | Secret files (`.env*`, `*.pem`, `*.key`, `*credentials*`, `*secret*`) blocked even from diff preview; no API keys cross IPC. | **Zero** raw prompts, chat transcripts, thinking prose, `diff`/`patch` hunks, source code bodies, `stdout`/`stderr`, or API keys (`acp-activity.ts:86-94` fails closed on unknown keys). |

### 2.2 Branch Topology & Convergence Flow

```mermaid
flowchart TD
    Base["cursor/tauri-host-run-8247 @ 882595b (PR #17)"] --> WP01["WP-01 [Gemini]: Split ACP core, path norm, reap, v2 types"]
    WP01 --> SyncA{{"Sync Gate A: Fast-forward WP-01 -> cursor branch & rebase gemini/agy-harness"}}

    SyncA --> GemBranch["Branch: gemini/agy-harness (Owner: Gemini + Orchestration)"]
    SyncA --> CurBranch["Branch: cursor/tauri-host-run-8247 (Owner: Cursor)"]

    subgraph GeminiLane["Gemini / Carbon Lane (gemini/agy-harness)"]
        WP02["WP-02: agy full driver, dynamic configOptions, K5 start-context bridge"]
        WP07["WP-07: Jev/System One CalibratedProbability, 3-band triage, Migration 48"]
        WP08["WP-08: Small-model ACP K2Adapter + 10-capsule rate-limited pilot"]
        WP09["WP-09: BYOK 0600 keyfile + per-child env isolation"]
        WP02 --> WP08
        WP07 --> WP08
        WP07 --> WP09
    end

    subgraph CursorLane["Cursor Lane (cursor/tauri-host-run-8247 — each gated by Gemini Review)"]
        WP03["WP-03: cursor-agent full driver, auth status, modes/models, replay resume"]
        WP04["WP-04: Unified WorkPage, T3 Thread Sidebar, restart continuity"]
        WP05["WP-05: Live thinking timer, opened-file grouping, tool & plan cards"]
        WP06["WP-06: Transient Diff Drawer, Git SHA tracker, interactive permission bar"]
        WP10["WP-10: BYOK readiness modal, Recorded-in-Nous links & screenshots"]
        WP03 --> WP04 --> WP05 --> WP06 --> WP10
    end

    GemBranch --> WP02
    GemBranch --> WP07
    CurBranch --> WP03

    WP02 & WP03 & WP08 & WP09 & WP10 --> SyncB{{"Sync Gate B (WP-11 [Gemini]): Serial fan-in + 48-mig PG + E2E Tauri smoke + Docs reconcile"}}
```

### 2.3 Phase Breakdown

- **Phase 0 & 1A — Shared Core & Parallelism Seam (`WP-01`, Gemini)**: Modularizes `src-tauri/src/acp.rs`, fixes absolute-within-`cwd` path stripping, fixes child process reaping & bounded stderr, freezes v2 thread/event DTOs, and captures redacted live ACP schema fixtures. Closes **Sync Gate A**.
- **Phase 1B — Harness Parity & K5 Context (`WP-02` Gemini || `WP-03` Cursor)**: `agy acp` gains dynamic `configOptions` switching, explicit `gemini-api-key` BYOK auth support, and real K5 `start-context` prompt injection (`WP-02`), while `cursor-agent acp` gains non-mutating `cursor-agent status` sign-in readiness, mode/model options, and replay-safe `session/load` resume (`WP-03`).
- **Phase 2 — T3-Grade Tauri Operator Experience (`WP-04` -> `WP-05` -> `WP-06`, Cursor, reviewed per WP by Gemini)**: Replaces the dual-composer split screen with a full-stage `WorkPage` + T3 thread sidebar (`WP-04`); adds live thinking duration/preview, grouped opened files, tool lifecycle cards, plan checklist, and context meter (`WP-05`); ships the transient local Diff Drawer, Git `baseSha`/`headSha` commit tracking, non-blocking interactive permission click gate, and bounded SHA metadata in `acp-activity.ts` (`WP-06`).
- **Phase 3 — K2/K3 Calibrated Probabilities, Safe ACP Small-Model Pilot & BYOK Backend (`WP-07` -> `WP-08` -> `WP-09`, Gemini, parallel with Phase 2)**: Upgrades `Jev`/System One & K3 validators for `CalibratedProbability` + Migration 48 (`WP-07`); runs low-volume rate-limited small-model ACP classification experiments (`WP-08`); adds local `0600` BYOK provider config + isolated child env injection (`WP-09`).
- **Phase 4 — BYOK UI, Nous Proof Links & Final Convergence (`WP-10` Cursor -> `WP-11` Gemini)**: Exposes BYOK status/config modal & `Recorded in Nous` deep links with full visual screenshot proofs (`WP-10`), then executes serial fan-in, 48-migration throwaway PostgreSQL acceptance, live desktop E2E verification, and living documentation reconciliation (`WP-11`).

---

## 3. Work Packages (Ordered Single-Run Specifications)

Each WP is sized for **one** bounded agent run with explicit `owner=Gemini` or `owner=Cursor`, exact branch, dependencies, owned files, UI/UX bar, and verifiable proof. Full specifications live in [`WP-01.md`](./WP-01.md)–[`WP-11.md`](./WP-11.md).

```mermaid
flowchart LR
    WP01["WP-01 (Gemini)<br/>Split ACP + Paths + Reap"] --> WP02["WP-02 (Gemini)<br/>agy Harness + K5 Bridge"]
    WP01 --> WP03["WP-03 (Cursor)<br/>cursor-agent Harness + Replay"]
    WP01 --> WP04["WP-04 (Cursor)<br/>Unified WorkPage + Sidebar"]
    WP04 --> WP05["WP-05 (Cursor)<br/>Thinking + Tools + Plan UI"]
    WP05 --> WP06["WP-06 (Cursor)<br/>Diff Drawer + SHA + Perms"]
    WP01 --> WP07["WP-07 (Gemini)<br/>Jev Calibrated Prob + Mig 48"]
    WP02 --> WP08["WP-08 (Gemini)<br/>Small-Model ACP Pilot"]
    WP07 --> WP08
    WP07 --> WP09["WP-09 (Gemini)<br/>BYOK Keyfile + Env Isolation"]
    WP06 --> WP10["WP-10 (Cursor)<br/>BYOK Modal + Nous Links"]
    WP09 --> WP10
    WP02 & WP03 & WP08 & WP09 & WP10 --> WP11["WP-11 (Gemini)<br/>Convergence + PG + E2E + Docs"]
```

| WP | Phase | Owner | Branch | Depends On | Single-Run Scope | Primary Owned Paths | Key Proof / Artifacts |
|---|---|---|---|---|---|---|---|
| [`WP-01`](./WP-01.md) | 0 / 1A | `Gemini` | `gemini/agy-harness` | `none` | Modularize `acp.rs`, fix workspace abs paths, reap child processes, bounded stderr, v2 DTOs & wire fixtures | `src-tauri/src/acp/*`, `src-tauri/src/bin/nous-host.rs` (exit), `src/lib/acp-types.ts`, `src/lib/__fixtures__/acp-wire/` | `cargo test`, `cargo clippy`, `npm run typecheck`, path-norm & reap tests |
| [`WP-02`](./WP-02.md) | 1B | `Gemini` | `gemini/agy-harness` | `WP-01` | Full `agy acp` config/model switching, `gemini-api-key` auth preference, K5 `start-context` bridge | `src-tauri/src/acp/harnesses/agy.rs`, `src-tauri/src/acp/context_bridge.rs`, `src-tauri/src/bridge.rs`, `src-tauri/src/endpoint.rs` | Mock `agy acp` stdio round-trip, `claude-*` block test, K5 readiness integration test |
| [`WP-03`](./WP-03.md) | 1B | `Cursor` | `cursor/tauri-host-run-8247` | `WP-01` | Full `cursor-agent acp` options/modes, non-mutating sign-in check, replay-safe `session/load`, Grok approve scoping | `src-tauri/src/acp/harnesses/cursor.rs`, `src-tauri/src/acp/harnesses/grok.rs`, `src/lib/acp-cursor-options.ts` | Mock `cursor-agent acp` handshake, replay dedupe test, `cargo test` + `tsx --test` |
| [`WP-04`](./WP-04.md) | 2 | `Cursor` | `cursor/tauri-host-run-8247` | `WP-01` | Eliminate split-brain composer on `WorkPage.tsx`, T3-style thread sidebar, durable thread history merge | `src/pages/WorkPage.tsx`, `src/components/workspace/AgentDesk.tsx`, `AgentThreadSidebar.tsx`, `src/lib/acp-desk.ts` | `npm run typecheck`, `npm run build`, UI tests + **screenshots (dark/light/focus)** |
| [`WP-05`](./WP-05.md) | 2 | `Cursor` | `cursor/tauri-host-run-8247` | `WP-04` | Streaming thinking card + ms timer, grouped opened/read files, 5-status tool cards, Plan checklist, context meter | `src/components/workspace/AgentTimeline.tsx`, `AgentThinkingCard.tsx`, `AgentToolCard.tsx`, `AgentPlanCard.tsx`, `src/lib/acp-replay.ts` | Extended `acp-replay.test.ts`, `npm run smoke:prod`, **screenshots (thinking, tools, plan)** |
| [`WP-06`](./WP-06.md) | 2 | `Cursor` | `cursor/tauri-host-run-8247` | `WP-01`, `WP-05` | Transient Git Diff Drawer, `baseSha`/`headSha` commit tracking, non-blocking interactive permission gate, bounded SHA in `acp-activity.ts` | `src-tauri/src/acp/git_inspector.rs`, `permissions.rs`, `build.rs`, `operator.json`, `AgentDiffDrawer.tsx`, `AgentPermissionBar.tsx`, `acp-activity.ts` | Traversal/secret diff refusal tests, non-blocking cancel-while-pending test, **screenshots (SHA, Diff, Perm)** |
| [`WP-07`](./WP-07.md) | 3 | `Gemini` | `gemini/agy-harness` | `WP-01` | `CalibratedProbability` schema, 3-band K3 triage/abstention, `k2-jev-adapter.ts` v1, Migration 48 + Brier/ECE | `architecture/src/lib/knowledge/*`, `architecture/db/migrations/2026-12-07_knowledge_candidate_calibration.sql` | Knowledge unit suite + guarded 48-mig PG acceptance (`127.0.0.1:55433`) |
| [`WP-08`](./WP-08.md) | 3 | `Gemini` | `gemini/agy-harness` | `WP-02`, `WP-07` | Harness-neutral small-model ACP K2 adapter + subscription-safe 10-capsule rate-limited calibration suite | `architecture/src/lib/knowledge/k2-acp-adapter.ts`, `k2-adapter-config.ts`, `scripts/evals/k2-acp-prob-pilot.ts` | Fake-ACP spacing/cap/429-abort tests + bounded live small-model telemetry |
| [`WP-09`](./WP-09.md) | 3 | `Gemini` | `gemini/agy-harness` | `WP-07` | BYOK `nous_byok_config/v1` + `0600` local keyfile loader (`xAI`, `Cursor`, `Google/Gemini`, `Jev`) + child env isolation | `src-tauri/src/provider_config.rs`, `src-tauri/src/lib.rs`, `architecture/src/lib/integrations/provider-byok-config.ts`, `.env.example` | `0644`/symlink rejection tests, child-env isolation tests, `security:audit` |
| [`WP-10`](./WP-10.md) | 4 | `Cursor` | `cursor/tauri-host-run-8247` | `WP-06`, `WP-09` | Agent Desk BYOK status/setup modal, upgraded `Recorded in Nous` panel (K5 badge, SHA/digest chips, `/evidence` & `/checks` links) | `src/components/workspace/AgentProviderModal.tsx`, `AgentRecordedPanel.tsx`, `AgentDesk.tsx`, `src/lib/acp-desk.browser.test.ts` | `npm run smoke:prod` + browser DOM matrix + **complete final UI screenshot bundle** |
| [`WP-11`](./WP-11.md) | 4 | `Gemini` | `gemini/agy-harness` | `WP-02`, `WP-03`, `WP-08`, `WP-09`, `WP-10` | Final branch convergence, fresh frontend->Rust bundle, 48-mig PG acceptance, live windowed Tauri E2E smoke, docs reconciliation | Integration merge + `scripts/acceptance/desktop-acp-e2e-smoke.ts` + `README.md`, `AGENTS.md`, `t3-comparison.md`, `NOUS_MASTER_PLAN.md`, `NOUS_DEFINITION_OF_DONE.md` | Full `smoke:prod`, `cargo test`, `cargo clippy`, `127.0.0.1:55433` PG pass, live Tauri E2E + reap proof, filled final report |

---

## 4. Engineering Discipline: `obra/superpowers` vs Andrej Karpathy Guidelines

### 4.1 Grounded Evaluation Against Nous Today

Nous already references `obra/superpowers`-style checkpoint-wave discipline at the orchestration level ([`docs/superpowers/specs/2026-08-21-checkpoint-wave-execution-design.md`](../superpowers/specs/2026-08-21-checkpoint-wave-execution-design.md) and [`.claude/skills/nous-lifecycle/SKILL.md`](../../.claude/skills/nous-lifecycle/SKILL.md#L54)). However, applying full `obra/superpowers` ceremony (`brainstorm -> spec -> plan -> subagent-fanout -> retrospective`) *inside* a single-WP coding agent run causes predictable failure modes when Cursor executes pre-planned packages:

| Dimension | `obra/superpowers` Inside Each WP | Andrej Karpathy Coding Guidelines Inside Each WP | Verdict |
|---|---|---|---|
| **Pre-Code Reasoning** | Re-runs full brainstorming and writes a mini-plan even though Carbon already froze the spec. | **Think before coding:** read target files, surface ambiguities (`NEEDS_CONTEXT`), verify assumptions before writing line 1. | **Karpathy wins** for WP execution; brainstorming belongs solely to Carbon at plan time. |
| **Abstraction Discipline** | Often builds reusable mini-frameworks, extra helper files, and speculative adapters prematurely. | **Simplicity first:** write the minimum clean code that solves the exact WP; reject speculative abstractions. | **Karpathy wins**—essential for keeping `src-tauri/src/` lean and mergeable. |
| **Diff Footprint** | Frequently refactors adjacent files, renames symbols, or rewrites formatting outside immediate scope. | **Surgical changes:** modify only lines strictly required by the WP, matching existing local conventions. | **Karpathy wins**—mandatory to avoid cross-branch conflicts between Gemini and Cursor. |
| **Verification Loop** | Heavy multi-step TDD ritual that occasionally stubs interfaces first just to satisfy ceremony. | **Goal-driven execution:** convert WP acceptance criteria into direct runnable checks/tests and iterate cleanly until green. | **Combine** Nous RED→GREEN ordering (`SUBAGENTS.md` §5) with Karpathy's zero-bloat verification loop. |
| **Multi-Agent / Authority Safety** | Strong orchestration/review gates at wave boundaries (`docs/superpowers/specs/2026-08-21-checkpoint-wave-execution-design.md`). | Silent on branch ownership, raw-data safety, PostgreSQL authority fences, and exact-SHA checkpoints. | **Nous Governance (`SUBAGENTS.md`) wins** at the orchestrator/coordinator macro layer. |

### 4.2 Recommendation: Hybrid Two-Tier Discipline

1. **Macro Layer (Gemini / Carbon Orchestrator & Aggregator):** Keep Nous's `SUBAGENTS.md` + checkpoint-wave governance—frozen base SHAs, disjoint `owned_paths`, serial fan-in, exact-SHA checkpointing, and mandatory independent code review.
2. **Micro Layer (Cursor & Every Coding Subagent inside a WP):** Switch completely from `obra/superpowers` ceremony to the **Karpathy-for-Nous 10-Rule Execution Card** (embedded into every WP):
   1. **Read before touching:** inspect exact target lines and callers first; never guess signatures from memory.
   2. **Stop on ambiguity:** if a contract or behavior is underspecified, return `NEEDS_CONTEXT` / `BLOCKED` immediately (`SUBAGENTS.md` §8) instead of inventing defaults.
   3. **Simplicity first:** write the most direct Rust/TypeScript/React code that satisfies the WP; no speculative hooks, factory-of-factories, or "future-proofing" abstractions.
   4. **Surgical diffs only:** touch ONLY files listed in `owned_paths`; do not reformat, reorder imports, or clean up unrelated neighbor code.
   5. **Match local idioms:** hand-written bounded Rust (`src-tauri/`), frozen plain-object validators (`architecture/src/`), Tailwind + Lucide + Radix primitives (`src/`).
   6. **Goal-driven RED → GREEN:** write one focused failing behavioral test (or ACP JSONL replay fixture) for the missing requirement, verify it fails, implement the minimal fix, and turn it green.
   7. **Preserve the Two-Channel Data Fence:** never write prompts, transcripts, diff bodies, source code, stdout/stderr, or secrets to PostgreSQL, `localStorage`, logs, or Git.
   8. **Fail closed honestly:** missing binaries, unauthenticated CLIs, unreadable keyfiles, or unreachable backend must surface explicit closed reason tokens—never fabricated answers.
   9. **Zero dependency / lockfile churn:** never install crates/npm packages or mutate lockfiles unless explicitly authorized in a dedicated primary-checkout WP.
   10. **Verify, prove, stop:** run the WP's exact checks, capture required screenshots, run `git diff --check`, and halt—never expand into the next WP.

---

## 5. K2/K3 Direction: `Jev` / System One Seam, Calibrated Probabilities, Safe ACP Pilot & BYOK

### 5.1 How the `Jev` / TypeSafe System One Seam Works

The existing K1→K2→K3 chain runs through:
`knowledge-dispatch-runtime.ts` → `k2-adapter-config.ts` (`createConfiguredK2Adapter`) → `k2-jev-adapter.ts` / `k2-acp-adapter.ts` → `k2-transport.ts` (`K2SemanticAdapter.dispatch`) → `result-validation.ts` (`validateSemanticResult`) → `admission-classification.ts` (`classifyKnowledgeAdmission`) → `candidate-receipt-persistence.ts` (`persistKnowledgeCandidateReceipt`) → `publication-bridge.ts` (`dispositionForCandidate`).

Today, `k2-jev-adapter.ts:10-68` sends an unversioned `{ model, capsule, capsuleId, capsuleDigest, resultContract }` POST body, and `result-validation.ts:171-175, 441-446` rejects any probability/confidence/calibration field on proposals as `K2_FIELD_UNKNOWN`. `WP-07` closes this seam cleanly without weakening Nous's zero-raw-data or non-self-ratification invariants:

1. **Outbound Request Envelope (`jev_classify_request/v1`)**:
   - Adds `contractVersion: 'jev_classify_request/v1'` plus an optional bounded `neighborhoodKeys?: ReadonlyArray<{ knowledgeId: string; knowledgeKind: KnowledgeKind; normalizedKey: string }>` (shortlist of at most 16 existing keys—no raw source bodies) so System One can propose `ProposedRelation` targets in one pass.
2. **Inbound Calibrated Output Shape (`CalibratedProbability`, optional on `SemanticProposal` and `ProposedRelation`)**:
   ```ts
   export type CalibratedProbability = {
     readonly pCalibrated: number; // finite in [0, 1]; isotonic/Platt calibrated
     readonly uncertainty?: number; // finite in [0, 1]; predictive entropy or disagreement spread
     readonly classDistribution?: Readonly<Record<string, number>>; // closed enum keys; each in [0, 1]; sum in [0.999, 1.001]
     readonly calibrationProfileId: string; // ID_RE e.g. 'jev.sys1.v1' or 'acp.hydrogen.v1'
   };
   ```
   - **Why this satisfies `result-validation.ts:105`:** `RAW_KEY_PART_RE` forbids `model`, `provider`, `account`, `prompt`, `transcript`, `path`, `secret`, `token`, `body`. The keys `calibration`, `pCalibrated`, `uncertainty`, `classDistribution`, and `calibrationProfileId` carry zero provider/model/raw-data leaks and maintain full harness neutrality (`validateSemanticResult` validates bounds, NaN/Infinity rejection, closed enum keys, and sum-to-one tolerance).
3. **Deterministic Triage & Abstention Law (Probabilities Guide Attention; They Never Mint Authority)**:
   - `authorityGranted` remains structurally locked to `false` (`admission-classification.ts:201`, PostgreSQL `CHECK (authority_granted = false)`).
   - Deterministic rules (`exact_duplicate` on stable identity / normalized lookup key, and `conflict_or_ambiguous` on multi-target disagreement in `admission-classification.ts:748`) **always outrank `pCalibrated`**—even `pCalibrated = 0.999` cannot overturn a deterministic conflict or exact duplicate.
   - **Three Calibrated Routing Bands**:
     - **Band 1 — Abstain / Hold (`pCalibrated < 0.50` OR top-2 `classDistribution` margin `< 0.15`):** Forces `requiresReview = true`, `reviewPriority = 'elevated'`, and attaches `reviewRequest = { kind: 'discussion_required', reason: 'insufficient_context' }`. `publication-bridge.ts:226` holds every `discussion_required` candidate at `disposition: 'awaiting_review'`, blocking uncertain outputs from entering K4/K5 context.
     - **Band 2 — Cautious Delegate Review (`0.50 <= pCalibrated < 0.85`):** Sets `reviewPriority = 'elevated'` and defaults missing `reviewRequest` to `{ kind: 'review_required', reason: 'ambiguous_meaning' }`. `publication-bridge.ts:235` writes only a Tier B `REVIEWER_DELEGATE_ID` publication (attributable and revocable by a human) unless conflict holds it.
     - **Band 3 — High-Confidence Candidate (`pCalibrated >= 0.85` and margin `>= 0.15`):** Sets `reviewPriority = 'normal'`. Descriptive Tier A kinds (`entity`, `glossary_term`, `relation`) flow to `REVIEWER_HOST_ID`; Tier C normative governance decisions **still require explicit human ratification** (`publication-bridge.ts:137`).
4. **Migration 48 (`2026-12-07_knowledge_candidate_calibration.sql`)**:
   - Persists `p_calibrated`, `uncertainty`, and `calibration_profile_id` with DB `CHECK` bounds on `knowledge_candidate_receipts`, enabling continuous offline **Brier Score** and **Expected Calibration Error (ECE)** evaluation in `calibration-metrics.ts` as human reviewers accept/correct/reject candidates.

### 5.2 Empirical ACP Test Plan for Everything Claimed "Can't Be Done" (`WP-08`)

Rather than arguing abstractly over whether small models over ACP can power K2/K3 before Jev goes live, `WP-08` tests each contested capability empirically over ACP using each harness's **smallest/cheapest model**:

| Contested Claim | Empirical ACP Experiment (`WP-08`) | Pass / Falsification Metric |
|---|---|---|
| **H1:** "Small CLI models over ACP fail strict `validateSemanticResult` JSON schema + forbidden-key/path checks." | Run 10 synthetic `SemanticCapsule` payloads (`accepted_discovery_checkpoint`, `prd_requirement`, `architecture`) sequentially through `k2-acp-adapter.ts` with `validateSemanticResult`. | Measure exact `schemaPassRate` (target `>= 8/10`) and classify failure reasons (`unknown_key`, `embedded_path`, `parse_error`). |
| **H2:** "Without token logprobs, ACP models cannot produce useful calibrated probabilities before Jev exists." | Prompt the small model to output `classDistribution` over `[stated, inferred, unknown, proposed_decision]` summing to `1.0` + scalar `pCalibrated` and `uncertainty`; score against known gold labels. | Compute **Brier Score**, **5-bin ECE**, and **Band-1 Abstention Precision** (whether low `pCalibrated < 0.50` correctly catches ambiguous capsules). |
| **H3:** "K3 relation shortlisting (`alias_candidate`, `related_distinct`, `conflict_or_ambiguous`) cannot run over ACP." | Include an 8-record `NeighborhoodRecord[]` key table in the capsule prompt and validate `ProposedRelation` via `classifyKnowledgeAdmission`. | Measure `relationValidityRate` and verify deterministic `exact_duplicate` always overrides model claims in code. |
| **H4:** "Could calibrated `pCalibrated = 1.0` let K2 auto-ratify Tier C decisions?" | Constitutional invariant test (unit + DB): feed `pCalibrated = 1.0` on a Tier C / `proposed_decision` candidate into `publication-bridge.ts` and `persistKnowledgeCandidateReceipt`. | **Must fail closed 100% (`authority_granted = false`, Tier C refused for automatic actor).** |

#### Smallest/Cheapest Model Selection & Hard Anti-Block Subscription Guardrails

- **Model Selection per Harness (`WP-08`)**:
  - **Antigravity (`agy acp`):** `gemini-4-hydrogen` (Flash-Lite tier; fallback `gemini-4-neon`) — *never* `gemini-pro-orchestrator` or `gemini-4-carbon-high`.
  - **Cursor (`cursor-agent acp`):** Smallest advertised fast model from live `configOptions` (e.g. fast/mini tier) — never frontier reasoning models.
  - **Grok Build (`grok agent stdio`):** Lightweight/mini option if advertised, single bounded turn.
- **Hard Guardrails Enforced in `scripts/evals/k2-acp-prob-pilot.ts` (Not Guidelines—Code Assertions)**:
  1. **Opt-in Only:** Never runs in `npm test`, scheduled loops, or CI. Default CLI mode is `--dry-run`; live execution requires explicit `--confirm-low-volume-pilot`.
  2. **Single Reused Session (`CONCURRENCY = 1`):** Opens **1** CLI process and **1** ACP session per harness per run (`<= 10` prompts). Never spawns parallel ACP handshakes (prevents login-burst account lockouts).
  3. **Strict Pacing:** `MIN_DELAY_MS = 12_000` + `0..3_000ms` random jitter between prompts (`<= 4–5` requests/minute).
  4. **Hard Caps:** `MAX_CAPSULES_PER_RUN = 10`, `MAX_PROMPT_BYTES = 2_048`, `TURN_TIMEOUT_MS = 30_000`.
  5. **Zero Tool Execution:** All `session/request_permission` callbacks from the CLI during a K2 turn are immediately rejected (`cancelled`), ensuring 1 pure text completion with zero recursive file-scanning loops.
  6. **1-Strike Circuit Breaker:** Aborts the entire pilot on the **first** `429`, `rate_limit`, `quota`, `auth_required`, or timeout (`0` automatic retries!).

### 5.3 BYOK Configuration Design Prepared for Later (`nous_byok_config/v1`, `WP-09` & `WP-10`)

Respecting `AGENTS.md` Rule 7 and `README.md:380` (Nous is never a cloud credential vault or model-routing gateway), BYOK uses a strict two-file local split loaded only by the Rust host and local Node K2 runtime:

1. **Non-Secret Profile (`~/.config/nous/providers.json` or `%LOCALAPPDATA%\nous\providers.json`)**:
   ```json
   {
     "schemaVersion": "nous_byok_config/v1",
     "providers": {
       "xai": { "authMode": "cli_login", "smallModel": "grok-3-mini", "defaultModel": "default" },
       "cursor": { "authMode": "cli_login", "smallModel": "auto-fast", "defaultModel": "auto" },
       "google_gemini": { "authMode": "cli_login", "smallModel": "gemini-4-hydrogen", "defaultModel": "gemini-pro-orchestrator" },
       "jev": { "authMode": "byok_env", "endpoint": "http://127.0.0.1:8088/classify", "model": "jev-sys1-small" }
     }
   }
   ```
   (`authMode` is strictly one of `'cli_login' | 'byok_env' | 'byok_keyfile'`).
2. **Restricted Local Keyfile (`~/.config/nous/providers.secrets.json` or `%LOCALAPPDATA%\nous\providers.secrets.json`)**:
   - Mirroring `src-tauri/src/endpoint.rs:20-52`: **fail closed** if symlink, `> 8192` bytes, malformed JSON, or POSIX mode is wider than `0600` (`mode & 0o077 != 0`).
   - Keys: optional `XAI_API_KEY`, `CURSOR_API_KEY`, `GEMINI_API_KEY`, `NOUS_K2_JEV_TOKEN`.
3. **Strict Per-Child Env Isolation & Zero-Secret IPC**:
   - When spawning `grok`, inject **only** `XAI_API_KEY` (if `authMode != 'cli_login'`); select `xai.api_key`.
   - When spawning `cursor-agent`, inject **only** `CURSOR_API_KEY`; select `cursor_login` (`acp.rs:40-41`).
   - When spawning `agy`, inject **only** `GEMINI_API_KEY`; update `choose_auth_method()` (`acp.rs:47`) so when `authMode != 'cli_login'` and a Gemini key is configured, `gemini-api-key` is selected *ahead of* `oauth-personal`!
   - When calling `jev`, inject `Bearer <NOUS_K2_JEV_TOKEN>` on the single loopback/TLS `POST` header (`k2-jev-adapter.ts:44`).
   - Tauri exposes `acp_provider_status` returning only booleans/enums (`keyConfigured`, `authMode`, `activeSource`, `smallModel`, `defaultModel`). **Raw API keys never enter React state, `localStorage`, PostgreSQL, logs, or `Debug` output.**

---

## 6. Risk Register & Gemini Code Review Procedure

### 6.1 Top 10 Risks & Mitigations

| ID | Risk | Severity | Concrete Mitigation Built Into Plan |
|---|---|---|---|
| **R1** | Merge conflicts between `gemini/agy-harness` and `cursor/tauri-host-run-8247` in `acp.rs` / `AgentDesk.tsx` | High | `WP-01` splits `acp.rs` into `harnesses/{agy,cursor,grok}.rs` before parallel work; Sync Gate A aligns both branches; `build.rs`/`operator.json` are reconciled serially at `WP-11`. |
| **R2** | Subscription account rate-limit or lockout during K2 ACP testing | High | `WP-08` hard-enforces `CONCURRENCY=1`, 12s+ jitter delay, single reused session, tool-call deny, `<=10` capsule cap, smallest models (`gemini-4-hydrogen`), and 1-strike circuit breaker + `WP-09` BYOK readiness. |
| **R3** | Raw diffs, file contents, or prompts leaking into `nous_events` (violating `AGENTS.md` Rule 7) | Critical | Two-Channel separation; `acp-activity.ts` strictly rejects unknown keys (`diff`, `patch`, `content`, `stdout`, `stderr`) and runs `containsBareSecret`; checked by unit tests + `npm run security:audit`. |
| **R4** | Interactive permission prompt blocks `acp.rs` stdout reader thread, deadlocking `session/cancel` and streaming | High | `WP-06` isolates pending approvals into `Arc<Mutex<HashMap<String, Sender<...>>>>` so the stdout reader never blocks waiting on the user click. |
| **R5** | Stale embedded WebView UI in Tauri (`custom-protocol` embeds `dist/` at Rust compile time, cf. commit `0be814f`) | Medium | Every UI/Tauri test gate requires `npm run build` *before* `cargo build --manifest-path src-tauri/Cargo.toml`. |
| **R6** | Runtime `"Command not found"` Tauri v2 ACL failure on new IPC commands | Medium | Every WP adding a `#[tauri::command]` (`WP-02`, `WP-06`, `WP-09`) must update `nous-host.rs`, `src-tauri/build.rs`, AND `src-tauri/capabilities/operator.json` in sync; verified by Gemini review item C3. |
| **R7** | Path traversal or `.env`/secret read via `acp_file_diff` or symlinked workspace entries | High | `WP-06` validates `canonicalize(cwd.join(rel))` starts with `canonicalize(cwd)` and blocks `.env*`, `*.pem`, `*.key`, `*secret*`, `*credentials*`. |
| **R8** | Orphaned CLI subprocesses (`grok`, `cursor-agent`, `agy`) surviving Tauri exit or harness switch | Medium | `WP-01` adds bounded `AcpRuntime::shutdown()` wired into `tauri::RunEvent::Exit` and `acp_select`/`fail` with explicit `try_wait()` reaping. |
| **R9** | Schema migration 48 or worker tests touching developer/production PostgreSQL | High | All DB tests run exclusively against guarded throwaway cluster `127.0.0.1:55433/nous_acceptance` (`scripts/acceptance/local-pg.ts start` -> test -> `stop`). |
| **R10** | Carbon (`agy`) session collision while Gemini runs both `WP-02/07/08` and reviews Cursor WPs overnight | Medium | `SCHEDULE.md` checks Carbon session `runState`; if `working`, spawns a dedicated fresh `agy` reviewer chat rather than blocking the primary orchestrator thread. |

### 6.2 Gemini's Mandatory Per-WP Code Review Procedure

After Cursor finishes any assigned WP (`WP-03`, `WP-04`, `WP-05`, `WP-06`, `WP-10`), the Aggregator halts advancement to the next Cursor WP until Gemini completes this exact procedure (spawning a fresh `agy` reviewer session if primary Carbon is `working` per `SCHEDULE.md`):

1. **Scope & Diff Inspection:** Run `git status -sb`, `git diff --stat <baseSha>..HEAD`, and `git diff --check`. Confirm every changed file is inside the WP's `owned_paths`. Any unowned edit triggers an automatic `REWORK_REQUIRED`.
2. **Independent Gate Execution:** Run `npm run typecheck`, focused Vitest/`tsx --test` targets, `npm run security:audit`, and `cargo test --manifest-path src-tauri/Cargo.toml` + `cargo clippy --all-targets` whenever `src-tauri/` changed.
3. **Visual / Replay Verification:** Inspect every required screenshot artifact and ACP JSONL replay output against `.t3code-ref/` UX requirements.
4. **18-Point Checklist Audit:** Grade all 18 items below. Record findings strictly with `file:line` + reproduction steps (`Critical` / `Important` / `Minor`).
5. **Verdict Emission:** Return exactly one of:
   - `PASS` — zero Critical/Important findings; Aggregator checkpoints SHA and unlocks dependent WPs.
   - `REWORK_REQUIRED` — list exact `file:line` fixes; Cursor fixes surgically (max 2 rework attempts before halting as `BLOCKED`).
   - `FOLLOW_UP_WP` — if a non-Cursor gap (e.g., shared protocol edge case) emerged, Gemini writes a scoped follow-up WP rather than letting Cursor improvise outside ownership.

#### Gemini 18-Point Review Checklist

**A. Scope & Karpathy Surgicality**
- [ ] **A1:** Diff touches **only** the WP's declared `owned_paths` (`SUBAGENTS.md` §3).
- [ ] **A2:** Zero speculative abstractions, unused helpers, or unrequested refactors of untouched lines.
- [ ] **A3:** Zero unauthorized dependencies added to `package.json`, `package-lock.json`, `Cargo.toml`, or `Cargo.lock`.
- [ ] **A4:** No unrelated deletion of existing comments, tests, or non-ACP legacy surfaces (`HostSessionPane` fallback preserved until convergence).

**B. Nous Authority & Raw-Data / Secret Safety**
- [ ] **B1:** PostgreSQL (`acp-activity.ts` / `nous_events`) receives **zero** raw prompts, chat text, thinking text, `diff`/`patch` hunks, file bodies, or `stdout`/`stderr`.
- [ ] **B2:** Zero API keys, bearer tokens, or cookies cross IPC into WebView state, `localStorage`, error messages, or Rust `Debug` formatting.
- [ ] **B3:** `npm run security:audit` reports 0 new Critical/High/Medium findings.
- [ ] **B4:** Missing binaries, unauthenticated CLIs, or unreachable backend fail closed with explicit closed reason strings (no fake/placeholder replies).

**C. Rust / Tauri v2 / ACP Correctness**
- [ ] **C1:** No blocking I/O or user-wait locks held inside the `acp` stdout reader loop (interactive permission waits use non-blocking channels).
- [ ] **C2:** Workspace path containment uses canonicalized path prefix checks; `.env`/secret files and `..` traversals fail closed.
- [ ] **C3:** Every new `#[tauri::command]` in `nous-host.rs` matches entries in **both** `src-tauri/build.rs` and `src-tauri/capabilities/operator.json`.
- [ ] **C4:** Spawned processes and stderr threads remain bounded and cleanly reaped on exit/switch.

**D. UI/UX & T3 Code Parity**
- [ ] **D1:** No split-brain dual composer on `WorkPage.tsx` inside Tauri; `Enter` submits, `Shift+Enter` newlines, IME `isComposing` prevents accidental send, draft survives refusal.
- [ ] **D2:** Thinking stream/timer, opened vs edited files, tool lifecycle states, Plan card, Diff Drawer, Commit SHA badges, and permission buttons match the WP's UX spec and dark/light theme tokens.
- [ ] **D3:** No layout overflow, clipped scroll containers (`max-h-64` gone), or dead unlabelled controls; ARIA roles intact.
- [ ] **D4:** All 6 rail pages (`Work`, `Evidence`, `Structure`, `Health`, `Alerts`, `Checks`) remain navigable and functional.

**E. Proof & Verification Sufficiency**
- [ ] **E1:** Focused RED → GREEN tests pass after the final edit with zero skipped/relaxed assertions; `git diff --check` is clean.
- [ ] **E2:** All WP-required visual screenshots / replay fixtures are attached, current (post-`npm run build`), and match the reported behavior.
