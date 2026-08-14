# Hermes Living Orchestration Plan

**Status:** PLAN (ACC pending → implement)  
**Date:** 2026-08-07  
**Audience:** PM + Nous  
**Replaces as product direction:** “composer-primary Model B” for default Cursor/Claude work.  
**Does not delete code day-1** — hide / demote / gate first.

**SoT angka tool:** `architecture/src/mcp/tool-schemas.ts` (`REGISTERED_TOOL_COUNT`, `SOFT_DEPRECATED_TOOLS`) — bukan AGENTS.md, bukan folder `achieved/`.

**Related (secondary, may be stale):** `MCP_HAPPY_PATH.md`, `MCP_MEMORY_HOOKS_IDE_ADAPTER_GUIDE.md`, `MCP_LAYER_FOLDERS.md`, `MCP_SURFACE_VS_PLAN.md`, `MCP_ROUTING_SIMPLIFY_PROPOSAL.md`.

---

## 1. Verdict (audit)

| Dimensi | Score | Ringkas |
| --- | ---: | --- |
| Vision | 8/10 | Anti-halu + evidence layering koheren |
| Code craft | 7/10 | Kontrak/tests kuat; handler gemuk; dual promote |
| Operator UX | 3/10 | MCP sering tidak wired; memory OFF; migrate manual |
| Docs honesty | 4/10 | 72 vs 74; post_tool “not shipped” vs code; `achieved/` vs PARTIAL |
| **Product** | **~5.5/10** | Lab bagus, produk operator jelek |

**Lifecycle hari ini:** ~90% urutan = LLM patuh `AGENTS.md` (hope). Automasi nyata sempit: signal tier gate, synthesize worker-first hard-block, **auto-promote parallel tanpa PM OK**, memory `post_tool` hook (**default OFF**).

**Lanjut:** cut surface + living lifecycle (skill + hook + thin MCP). Jangan expand cathedral.

---

## 2. Success UX (locked)

```text
PM: "halo"
  → memory_status (lastBriefings / lastDecisions)
  → projects/<active>/nous-workspace/WORKSPACE.md (+ INDEX singkat)
  → jawab: project aktif, status, next — JELAS
  → BUKAN dump runtime/evidence/*

PM: "mau bahas my-monorepo"
  → project_ensure jika slug baru / belum scaffold
  → classify + BIND projectSlug ke session
  → memory_* scoped + WORKSPACE summary sempit
  → evidence / graphify / repo_* hanya kalau klaim butuh bukti
```

**Patokan sempit sesi = memory + `nous-workspace`.** Evidence on-demand.

---

## 3. Model arsitektur (locked)

| Layer | Bentuk | Tanggung jawab |
| --- | --- | --- |
| **Skill** | `hermes-workspace`, `hermes-memory`, host Task/sub-agent, Superpowers-style proses | Urutan hidup, kerja patch/test, ritual PM OK→promote |
| **Hook** | MCP `post_tool` / SessionStart | Deterministic: promote→`memory_checkpoint`; SessionStart→`memory_status`; (nanti) empty search→`retrieval_failure_message` |
| **MCP (thin)** | Mutasi + gate + live SoT | `project_ensure`, `promote_*`, `evidence_inspect`, `memory_*`, `repo_*`, `graphify_*`, `job_status`, anti-halu tools |

**Kerja** = host CLI / Cursor Task / Claude Code sub-agent — **bukan** default `parallel_composer_chain`.  
**Composer/executor Hermes** = legacy / power / audit internal — soft-demote dari primary.  
**Hindsight / Mnemosyne / dual-store / shadow-git** = out of scope wajib MCP (optional Hermes Agent saja; bukan project SoT).

```mermaid
flowchart LR
  H[Halo] --> S[detect_signal]
  S --> C[classify + bind slug]
  C --> M[memory_status + WORKSPACE]
  M --> W[Skill subagent KERJA]
  W --> OK[PM OK]
  OK --> PR[promote MCP]
  PR --> EI[evidence_inspect]
  EI --> CK[memory_checkpoint hook]
  CK --> RV{klaim now?}
  RV -->|ya| REPO[repo_*]
  GF[graphify_*] -.->|optional| M
```

---

## 4. Satu Source of Truth + auto-update angka

| Apa | SoT | Lainnya |
| --- | --- | --- |
| Daftar tool / count / soft-dep | `architecture/src/mcp/tool-schemas.ts` | Generate `docs/mcp/TOOL_SURFACE.generated.md` + `projects/hermes/nous-workspace/TOOL_SURFACE.md` |
| Sync | `npm run hermes:mcp:surface` + test drift | AGENTS.md / HAPPY_PATH **pointer saja** — dilarang hardcode 72/74 tanpa generator |

**72 vs 74:** docs ketinggalan (+2 `graphify_status` / `graphify_query`). Percaya code.

**Soft-deprecated (23) — hide dari default `tools/list`:**

- browser×12: `browser_connect`, `browser_disconnect`, `browser_status`, `browser_get_selected`, `browser_get_selection_by_id`, `browser_get_evidence_by_task`, `browser_get_evidence_by_job`, `browser_screenshot`, `browser_navigate`, `browser_click`, `browser_type`, `browser_read`
- task×9: `task_create`, `task_claim`, `task_release`, `task_update_status`, `task_heartbeat`, `task_get`, `task_list`, `task_append_activity`, `task_reconcile_stale_locks`
- other×2: `executor_list`, `feedback_rules`

Break-glass: `HERMES_MCP_INCLUDE_DEPRECATED=true`.

**Facade (bukan hapus):** `parallel_composer_status`, `executor_status`, (+ soft-dep list tools) → prefer **`job_status`**. Hide legacy pollers dari default surface.

**Default agent surface ≈** registered − soft-dep − legacy pollers (hari ini ~49 jika 74−23−2).

---

## 5. Per-tool truth (bukan omdo)

### Signal / project

| Tool | Apa sebenarnya | Omdo / gap | Target |
| --- | --- | --- | --- |
| `detect_signal` | Tier/lane deterministic; server re-detect + gate tiap tool call | Tidak chain tool berikutnya | MCP stay; skill honor lane |
| `classify_project_context` | Regex scope card | **Tidak** bind `HERMES_PROJECT_SLUG`; PM tidak auto-lihat | MCP stay + **session slug bind**; skill pass `projectSlug` / `manualOverride` |
| `project_ensure` | Scaffold FS (+ DB soft) sekali + seed WORKSPACE | Nama oversell | MCP stay; skill once per new slug |
| `project_brief` | Dump TASK_LEDGER ≤500 token | **Bukan** decision memory | Demote = task queue; orient = **`memory_status` + WORKSPACE** |

### Live

| Tool | Apa | Target |
| --- | --- | --- |
| `repo_*` (8) | Live git/FS SoT | Stay MCP — PASS anchor; skill playbook status→diff→hunks |

### Evidence

| Tool | Apa | Gap | Target |
| --- | --- | --- | --- |
| `evidence_inspect` | Freshness; `current_state` → `maySupportClaim=false` | Honest | Stay MCP |
| `promote_to_evidence` | Mutasi FS evidence (+ optional DB knowledge) | Auto-promote parallel **tanpa PM OK** | **Skill** = ritual setelah PM OK; MCP = mutation; **gate/kill auto-promote** tanpa `pmApproved`; path/case-lite untuk kerja host |

### Memory

| Tool | Fungsi |
| --- | --- |
| `memory_status` | Counts + `lastDecisions` / `lastBriefings` — **orient session** |
| `memory_recall` | Cari continuity; never PASS |
| `memory_retain` | Catat briefing / decision / continuity |
| `memory_checkpoint` | Pointer ke evidence (wajib resolvable via inspect) |
| `memory_forget_*` | Soft-delete; env OFF |

Hook `HERMES_MEMORY_AUTO_HOOK` (default OFF) → nyalakan saat wiring IDE.

### Structure / anti-halu / jobs

| Tool | Kapan sekarang | Target |
| --- | --- | --- |
| `graphify_status` / `graphify_query` | Agent optional; stale-risk | Stay MCP; never PASS; optional cabang |
| `critique_answer` | Hanya jika agent panggil | Skill wajib high-risk ke PM |
| `retrieval_failure_message` | Hanya jika agent panggil | Skill/hook wajib saat `needs_evidence` + kosong |
| `job_status` | Poll composer/executor | Stay selama legacy async; jarang di path host-subagent |

---

## 6. Promote ownership

| Actor | Promote evidence? | Tulis memory? |
| --- | --- | --- |
| Worker / sub-agent | **Tidak** | Tidak |
| Main agent | **Ya** setelah PM OK | Manual decision/briefing |
| Hook engine | Tidak promote | **Ya** checkpoint/retain deterministic (bukan LLM) |

```text
PM OK → main: promote_to_evidence → evidence_inspect
      → hook: memory_checkpoint(pointer)
```

---

## 7. Spawn wiring (Cursor / Claude / mana pun)

1. Commit `.cursor/mcp.json` → `npm run hermes:mcp` + env (`HERMES_ROOT`, `HERMES_PROJECT_SLUG`, `HERMES_DATABASE_URL`, `HERMES_MEMORY_AUTO_HOOK`).
2. Sync `.claude/settings.json` allowlist ke **default surface** (bukan 23 soft-dep).
3. Pakai root `mcp-server-wrapper.bat` (bukan `scripts/mcp-server-wrapper.bat` broken).
4. SessionStart skill: generated `TOOL_SURFACE` + `memory_status` + `WORKSPACE.md`.
5. Ops: migrate `architecture/db/migrations/2026-08-06_memory_hybrid.sql` manual sampai ada health check keras.

---

## 8. Implementation checklist

- [ ] Generator `hermes:mcp:surface` → `TOOL_SURFACE.generated.md` + nous-workspace copy
- [ ] Test drift: AGENTS/HAPPY_PATH tidak boleh claim count salah
- [ ] `tools/list` filter soft-dep (+ legacy pollers) unless `HERMES_MCP_INCLUDE_DEPRECATED`
- [ ] Session `projectSlug` follows classify / `manualOverride`
- [ ] Gate/remove parallel auto-promote without `pmApproved`
- [ ] Path/case-lite promote untuk kerja host (tanpa wajib composer caseId)
- [ ] SessionStart skill: memory + WORKSPACE (bukan `project_brief` sebagai orient)
- [ ] Demote `project_brief` docs = task queue only
- [ ] Soft-demote composer-primary di `AGENTS.md` / clinerules / happy path
- [ ] `.cursor/mcp.json` + Claude allowlist + memory hook env docs
- [ ] Fix doc lies: 72→live count; HAPPY_PATH “post_tool not shipped”; jangan `achieved/` sampai PRODUCTION_READY=YES
- [ ] Optional: startup health check tables `memory_records` missing → loud fail

---

## 9. Out of scope

- Rebuild Orca / oh-my-opencode di Hermes
- Wajib bundle Hindsight / Mnemosyne / dual-store
- Shadow-git FS rollback sebagai memory
- Hard-delete composer code day-1 (hide/demote dulu)
- Dual-fill Chronalyn sebagai project SoT
- Dump full evidence pada halo

---

## 10. Acceptance (PM)

Orchestration “hidup” kalau:

1. Spawn Cursor → MCP attached tanpa config tebak-tebakan.
2. “Halo” → agent jelas project/next dari memory + WORKSPACE tanpa briefing panjang.
3. “Bahas `<slug>`” → slug ter-bind; summary sempit.
4. Kerja host sub-agent → PM OK → promote (skill) → checkpoint (hook) tanpa auto-promote diam-diam.
5. Satu angka tool dari generator; soft-dep tidak muncul di default `tools/list`.
6. Klaim “sekarang” lewat `repo_*`; memory/graphify tidak jadi PASS.

---

*Audits folded: DB flow, IDE adapters, hooks/graphify, tool count, critical roast, per-bucket lifecycle (2026-08-07).*
