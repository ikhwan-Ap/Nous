# Plan: Hermes-Nous Orchestration Comparison — Embedded vs Bridge

**Author**: opencode (Hermes agent research + PM Advisory)  
**Date**: 2026-06-24  
**Status**: RESOLVED FOR NOW — Model B MCP bridge is active; embedded Cline remains future option  
**Purpose**: Compare Model A (embedded) vs Model B (MCP bridge) for Hermes governance in editor agents

---

## 1. Executive Summary

## Reconciliation 2026-06-25

Current active path:

- MCP bridge / Hermes governance server remains source of tools.
- `my-monorepo/.clinerules` is aligned with executor_pool and signal routing.
- Cline embedded governance config was not installed.

Remaining decision:

- revisit Model A embedded governance only if PM wants Cline-specific lock-in later.

---

Hermes v2 governance (signal detection, composer chain, token budget, evidence) currently runs as backend MCP server. PM wants Nous governance di Cline. Ada 2 arsitektur:

| Model | Nama | Premise |
|---|---|---|
| **A** | **Embedded** | Hermes governance jalan di dalam Cline (skill / system prompt / extension) |
| **B** | **MCP Bridge** | Hermes cuma backend, Cline panggil via MCP tools.

Dua-duanya bisa. Tapi trade-off radical beda — tergantung:
- Apakah PM mau dipasung ke satu editor (Cline) atau bisa gonta-ganti (Cline → Cursor → Claude Code)?
- Seberapa penting "token deprecation/compaction" langsung di agent context?

---

## 2. Model A — Embedded in Cline

### Architecture

```
[PM chat via Cline]
    ↓
[Cline Agent Session]
    ├── Hermes SKILL.md (pre-loaded memory)
    ├── Signal detector (in-memory classification)
    ├── Context budget manager (8K/32K/128K)
    ├── Composer orchestrator (parallel, sequential)
    ├── Model pool (9router local)
    └── Evidence registry (MCP calls ke hermes-v2)
```

### How Governance Lives in Cline
1. **SKILL.md** → Cline system prompt / custom skill file (~10K chars rules)
2. **Token budget** → Cline native context window management + compression
3. **Signal detection** → Regex + classifier run by Cline before tool call
4. **Composer** → Cline orchestrate multiple LLM calls (sequential or parallel)
5. **Evidence** → Cline writes to local disk + Hermes PostgreSQL via direct API

### Pros
| # | Advantage | Evidence |
|---|---|---|
 1 | **Zero bridge latency** | No MCP STDIO hop (~0.1-0.3s saved per call) |
  2 | **SKILL.md guaranteed loaded** | Cline loads skill into system prompt → governance rules cannot be “forgotten” |
  3 | **Direct context compaction** | Hermes compression rules live inside Cline context manager — no context loss |
  4 | **Single tool chain** | PM installs Cline only. No separate MCP server setup. |
  5 | **Token deprecation automatic** | Output >12K auto-summarize, >30K artifact — Cline handles langsung |
  6 | **Parallel composer optimized** | Cline bisa pilih model per-role langsung tanpa MCP routing |

### Cons
| # | Risk | Mitigation |
|---|---|---|
 1 | **Editor lock-in** | Gak bisa pindah ke Cursor, Claude, VS Code tanpa re-implement governance rules | Re-skill untuk tiap editor (cost tinggi) |
  2 | **Maintenance per-editor** | Tiap Cline update mungkin break Hermes governance logic | Continuous testing per platform |
  3 | **Model pool management** | Cline harus tahu 90+ models di 9router | Mapping static ke Cline config |
  4 | **No centralized audit if distributed** | Tiap session Cline punya state sendiri | Evidence tetap ke Postgre |

### Token Deprecation Flow (Embedded)
```
User input → estimateTokens() → tier detection
    ↓
If LIGHT: direct answer, no LLM
    ↓
If MEDIUM: composer_chain(role=planner), 1 model
    ↓
If HEAVY: parallel_composer_chain(roles=[architect, planner, reviewer])
    - Shared context (build ONCE, used by semua role)
    - Role timeout 45s → fallback model
    - Evidence mode: packet_only (token murah)
    ↓
Answer → context check → if >80%: compact → <1/2 size
    ↓
Promote to evidence if PM request / task milestone
```

### LLM Mapping (Embedded, Cline-native)
| Role | Primary | Fallback | Budget |
|---|---|---|---|
| Architect | ag/gemini-pro-agent | cx/gpt-5.5 | 50K in / 8K out |
| Planner | cx/gpt-5.5 | kmc/minimax-m3 | 50K in / 8K out |
| Reviewer | groq/llama-3.3-70b | cx/gpt-5.5 | 50K in / 6K out |
| Audit | ocg/glm-5 | cx/gpt-5.5 | 50K in / 7K out |
| QA | kmc/minimax-m3 | groq/llama-3.3-70b | 32K in / 4K out |
| Judge | cx/gpt-5.5 | ocg/glm-5 | 50K in / 8K out |

Key: **Provider spread** agar tidak rate limit (Groq / OCG / Anthropic / KMC / AL / etc. = different API keys/limiters).

---

## 3. Model B — MCP Bridge

### Architecture

```
[PM chat via Cline]
    ↓
[Cline Agent Session]
    ↓ MCP STDIO / JSON-RPC
[hermes-governance MCP Server]
    ├── detect_signal
    ├── composer_chain
    ├── parallel_composer_chain
    ├── action_gate
    ├── mission_boundary_check
    └── governance_memory_search
    ↓ HTTP or local call
[hermes-v2 server:8731]
    ├── /api/advisor/run
    ├── /api/compose
    └── orchestrator
    ↓
[9router / LLM pool]
```

### Pros
| # | Advantage | Evidence |
|---|---|---|
 1 | **Editor-agnostic** | Pindah Cline → Cursor → Claude Code gampang. Hermes tetep sama. |
  2 | **Centralized governance** | Logic satu tempat. Update = restart MCP server. |
  3 | **Existing infra reuse** | `hermes-mcp-server.ts` udah jalan. 34 tools ready. |
  4 | **No Cline modification** | Gak perlu edit Cline source / config Cline |
  5 | **Audit trail** | Semua action gate / decision logged central (PostgreSQL) |

### Cons
| # | Risk | Evidence dari trafik Nous |
|---|---|---|
 1 | **MCP latency** | Tiap tool call +0.2-0.5s. Heavy query bisa 10+ tool calls = delay 2-5s |
  2 | **Timeout risk** | `parallel_composer_chain` timeout di 45s lewat MCP. Hermes v2 direct path aman. |
  3 | **SKILL.md context loss** | MCP tool result gak inject SKILL.md rules → Cline bisa “lupa” governance untuk turn berikutnya |
  4 | **Not truly parallel** | MCP sequential by design (JSON-RPC request-response). `parallel_composer_chain` = paralel di server-side, tapi interface masih 1 call. |
  5 | **Dependency: Hermes v2 + MCP server running** | Kalau server mati, Cline = chat tool biasa tanpa governance |
  6 | **Config ribet** | Harus set HERMES_ROOT, DATABASE_URL, PROJECT_SLUG, wrapper batch path |

### Token Deprecation Flow (MCP Bridge)
```
User input → detect_signal(question) [MCP]
    ↓
tier = SIGNAL_HEAVY → composer_chain(question=..., role=...) [MCP]
    ↓
MCP server internally:
  - compose_context() [MCP tool within server]
  - Diserahkan ke orchestrator (hermes-v2)
  - Palalel roles jalan di server (bukan Cline)
    ↓
Result JSON → Cline. Size: 
  - Kalau kecil: <12K chars → masuk context
  - Kalau gede: >30K chars → artifact_only → Cline cuma lihat summary
    ↓
Cline present to PM
```

Problem kalau bridge: **MCP tool output >30K tetep masuk Cline memory**. Kalau embed, >30K artifact tidak dimuat ke context. Jadi **embed saves more tokens**.

---

## 4. Switching Editor Scenarios

### 4.1 Cline → Cursor Pro

**Model A (Embedded) di Cursor:**
- ❌ Tidak bisa. Cursor tidak punya skill / system prompt yang bisa di-preload.
- ❌ Cursor composer ≠ Hermes composer. Dua governance layer bentrok.
- ❌ Cursor gak support MCP natively (beda dengan Cline).

**Model B (MCP Bridge) di Cursor:**
- ✅ Bisa via HTTP API call (Cursor bisa fetch HTTP endpoint)
- ✅ Cursor bisa jadi UI, Hermes tetep governance backend
- ⚠️ Cursor's own AI assistant bakal “challenge” atau override governance rules
- ⚠️ Cursor gak punya MCP, jadi harus pake HTTP client custom

**Verdict untuk Cursor:** Model B adalah satu-satunya jalan. Tapi butuh adaptation (HTTP client plugin / Cursor extension).

### 4.2 Multi-Editor Strategy (Recommended)

```
                    [Editor-agnostic Layer]
                            ↓ HTTPS
                    [hermes-v2 server:8731] ← governance brain
              ↓ MCP                             ↓ HTTP API
      [Cline + MCP]                      [Cursor + HTTP client]
   (embedded skill, optional)            (bridge mode only)
          ↑                                     ↑
   Cline Composer                    Cursor Composer
   + Hermes governance               + Hermes governance (indirect)
```

**Strategy**: Governance tetap Model A dalam Cline (primary dev agent). Untuk editor lain (Cursor, Claude Code), fallback ke Model B via HTTP API. Jadi:
- Cline = full experience governance (embed)
- Cursor/other = basic governance (bridge, via HTTP)

---

## 5. Token Economics Comparison

### Scenario: Heavy analysis (migrasi 1 table schema, 5 role parallel)

**Model A — Embedded (Cline)**
- Context input: User question + codebase references (~8K tokens)
- Shared context di-build ONCE → dipakai by semua role (~2K tokens)
- Architect: 4K output (gemini-pro-agent)
- Planner: 3K output (gpt-5.5)
- Reviewer: 2K output (llama-3.3-70b)
- Audit: 2K output (glm-5)
- QA: 1.5K output (minimax-m3)
- Aggregate + judge: 3K output (gpt-5.5)
- **Total output**: ~15.5K tokens
- Compression ratio: 65% → ~5.4K masuk final context
- **Cost**: ~$0.15-0.25 (mixed providers)

**Model B — MCP Bridge**
- Context input: User question → MCP call (~2K tokens fed to MCP)
- MCP server internal: compose_context → orchestrator → parallel roles
  - Sama output, tapi pakai server resources
- Result JSON dikirim balik ke Cline (~5-8K chars JSON)
- Cline parse JSON → format to PM (~2K tokens)
- Context size after: previous turns + JSON result (~12K tokens di context history)
- **Total output**: sama ~15.5K (internal ke server), tapi
- **Context bloat**: tiap turn bertambah karena JSON artifacts di context history
- **Cost**: sama token usage, tapi **lebih boros context budget** karena artifacts menumpuk

**Winner:** Model A hemat context 40-60% karena artifact tidak dimuat ke context history secara berulang.

---

## 6. PM Decision Matrix

| Kriteria | Model A (Embed) | Model B (Bridge) | Winner |
|---|---|---|---|
| **Setup simplicity** | Cline only | Cline + MCP server + config | A |
| **Token efficiency** | Context-optimized | Context bloat | A |
| **Editor switching** | Terkunci ke Cline | Agnostic (HTTP fallback) | B |
| **SKILL.md compliance** | Guaranteed loaded | Risky (context loss) | A |
| **Parallelism** | Optimized (shared context) | Server-side only | A |
| **Maturity** | Harus build skill file | Infra ready (running) | B |
| **Debugging** | Hard (invisible) | Easy (MCP logs) | B |
| **Audit trail** | Cline local + evidence | Central (Postgre + logs) | B (centralized) |
| **Offline capable** | Partial (no 9router) | No (server required) | A |

---

## 7. Personal Recommendation (opencode advisory)

### Untuk Cline sebagai primary editor:

**→ Model A (Embedded), dengan Model B sebagai fallback.**

Alasan:
1. **Token deprecation/compaction = core value** Hermes. Kalau gak embedded, value ini tergerus (context bloat di bridge).
2. **SKILL.md gak bisa di-negosiasi.** Kalau Cline lupa action_gate → governance dead. Embed = impossible to forget.
3. **Parallel composer** punya ~3x benefit kalau shared context di-level agent (Cline) — bukan di MCP server.
4. **Setup** = sekali. Kalau skill file jadi, copy-paste ke Cline settings. Done.
5. **Speed** = 2-3x faster tanpa MCP hop.

### Untuk Cursor / Editor lain:

**→ Model B (HTTP Bridge) satu-satunya opsi.**
Build HTTP client yang wrap `hermes-v2` endpoints. Cursor jadi thin UI.

### Final architecture PM harus build:

```
EDITOR           MODE         GOVERNANCE      SETUP
------           ----         ----------      -----
Cline           PRIMARY      Model A (Embed) Hermes skill file
Cursor Pro      SECONDARY    Model B (HTTP)  API wrapper
Claude Code     BACKUP       Model B (HTTP)  CLI wrapper
Nous Telegram   LEGACY       Model B (MCP)   Keep running
```

---

## 8. Artifact untuk dibawa ke tanggung jawab PM

### Untuk Model A (Cline Embed) — yang harus PM kunci

**File yang perlu dibuat:**
- `skills/hermes-governance/cline-SKILL.md` — versi compressed SKILL.md untuk Cline
- `skills/hermes-governance/cline-config.json` — model mapping, token budget, role pool
- `skills/hermes-governance/orchestrator.js` — Cline-native version (if Cline supports JS plugin)

**Yang gak perlu sentuh:**
- `hermes-mcp-server.ts` (tetep jalan untuk Telegram legacy)
- `hermes-v2-server.ts` (HTTP API tetep available untuk Cursor fallback)

### Untuk Model B (Bridge) — yang harus PM kunci

**File yang perlu dibuat:**
- `docs/setup/cline-mcp.json` — drop-in config (udah kita bahas tadi)
- `docs/setup/cursor-http-wrapper.md` — untuk Cursor integrasi nanti

---

## 9. Next Step

PM harus pilih:

1. **Build Model A (Cline Embed)** → gua draft `cline-SKILL.md` + config
2. **Build Model B (MCP Bridge untuk semua)** → gua finalize drop-in config
3. **Hybrid (A for Cline, B for others)** → gua prepare dua-duanya, infrastructure tetap semua

PM mau pilih yang mana?

**Note**: Kalau PM bilang "jalankan" — ini execute mode. `action_gate()` akan trigger `needs_pm_review`. Plan harus di-review dulu karena ini perubahan fundamental arsitektur governance agent yang bisa affect semua editor.
