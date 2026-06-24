# A6 — External LLM Advisor Loop

**Artifact:** A6
**Status:** Spec (analysis-only). Runtime NOT_ENABLED.
**Purpose:** Cara Hermes memanggil LLM eksternal sebagai advisor, dengan timeout, validator, circuit breaker, dan fallback.

---

## 1. Prinsip

```txt
LLM = senior advisor, bukan executor.
Hermes (conductor) yang merangkai context, memanggil, memvalidasi, dan menyimpan.
PM = gate akhir; LLM TIDAK pernah memutuskan eksekusi.
```

## 2. Role Pemanggilan

| Role | Model (config) | Konteks | Output |
|------|----------------|---------|--------|
| architect | Thinking-agent | repo tree + dependency | analisis mendalam, plan |
| planner | ValueCombo | mission + brief | step plan |
| reviewer | mimo-v2.5 | output planner | verifikasi evidence + policy |
| qa | mimo-v2.5 | semua output sebelumnya | policy compliance check |
| audit | ValueCombo | full context | second pass review |
| general | default (Xiaomi) | pengetahuan umum, no context project | jawaban umum |
| executor | (DITUNDA) | task spec + approved files | (NOT IMPLEMENTED) |

## 3. Timeout & Retry

```txt
default per role:
  architect 30s, planner 30s, reviewer 30s, qa 25s, audit 25s, general 20s
retry default per role 0..2 tergantung non-default
delay antara retry 1s
hard cap iterasi orchestrator: HERMES_LLM_MAX_ITERATIONS (1..3)
early stop di iterasi ke-1 kalau confidence >= ambang dan verdict bukan discuss_further
```

## 4. Circuit Breaker

```txt
Provider health (local + cloud):
  - kalau provider down (timeout/connection error N kali) -> mark degraded
  - prefer local; kalau local degraded -> cloud; kalau dua-duanya down -> fallback search-only
4xx (selain 429) -> skip provider, jangan retry
5xx / 429 / network -> retry sesuai role
```

## 5. Validator Antar Stage

```txt
format     : output sesuai template handoff
evidence   : tiap klaim ada path/line reference
policy     : tidak ada aksi blocked (P-001..P-013)
scope      : touched_paths dalam mission scope
```

Gagal -> retry 1x; tetap gagal -> escalate ke PM (jangan teruskan ke agent berikut).

## 6. Decision Loop

```txt
loop i = 1..maxIterations:
  build context pack (A4 + A5 + authority)
  call LLM(role)
  cleanLlmAnswer (anti-echo)
  critic.evaluate -> verdict + confidence
  if verdict == 'usable' || confidence >= 70  -> break
  if i == 1 && hits >= 3 && confidence >= early_stop -> break
  if challenge signal && verdict != 'usable' -> escalate to senior role next iter
```

## 7. Fallback Hierarchy

```txt
1. parallel pipeline (target)
2. sequential pipeline (default sekarang)
3. search-only + critic (no LLM, kalau provider down)
4. PM escalation (kalau semua gagal)
```

## 8. Cost Control

```txt
- context pack budget per role (A4 sect 7)
- memory hit skip agent (cache)
- local-first routing
- token metering -> log per mission (DITUNDA: implementasi metering)
```

## 8a. A6 Patch — Token Burn Persistence (ADDED 2026-06-08)

**Status:** Implemented in `lib/workspace-state.ts` + `lib/advisor-loop.ts`.

**Masalah sebelumnya:** `lib/llm-metrics.ts` hanya in-memory buffer (`const buffer: LlmMetricRecord[] = []`). Hilang saat restart. Tidak bisa query histori.

**Solusi:** Persist token burn ke Postgre `llm_metrics` table setelah tiap advisor loop selesai.

**Fields yang di-log:**
- mission_id, project_id, session_id
- role, model, provider
- input_tokens_est, output_tokens
- latency_ms, status (ok|timeout|error)
- escalation_hops (berapa kali LLM dipanggil)

**Behavior:**
- Best-effort: `try/catch` silent-fail. Kalau DB tidak tersedia, advisor loop tetap jalan.
- Auto-persist setelah pipeline completion di `advisor-loop.ts`.
- `getTokenBurnSummary(dbUrl, projectSlug?, days=7)` → aggregate per role.

## 8b. A6 Patch — Tiered Escalation in Loop (ADDED 2026-06-08)

**Status:** Implemented in `lib/advisor-loop.ts` via `lib/escalation-tier.ts`.

**Masalah sebelumnya:** Kalau validator gagal → retry 1x → langsung escalate ke PM. Semua failure ke PM = fatigue.

**Solusi:** Integration dengan A2/A6 tiered escalation:

**Decision flow di advisor loop:**
```
1. Mission BLOCKED? → return BLOCKED immediately (no LLM)
2. LLM unavailable? → return DISCUSS_FURTHER
3. Required stage timeout/error? → NEEDS_PM_APPROVAL (technical failure)
4. Read-only mission? → bypass tiered escalation, return PASS (preserve old behavior)
5. Execution/high-risk? → apply tiered escalation:
   - Tier 0 self-repair (line ref, format, evidence gap)
   - Tier 1 DISCUSS_FURTHER (insufficient evidence)
   - Tier 2 NEEDS_PM_REVIEW (authority conflict)
   - Tier 3 BLOCKED (policy, write intent, runtime)
6. Persist token burn
7. Return verdict
```

**Key behavior:** Read-only missions (ALLOW_READ_ONLY) preserve old behavior — they do NOT go through tiered escalation. This prevents PM fatigue from normal analysis questions.

## 9. Anti-Echo & Anti-Hallucination

```txt
- system prompt kunci: jangan ulang prompt/context/metadata
- cleanLlmAnswer strip bare/bullet metadata + 'The user is asking' dst
- evidence requirement: critic turunkan confidence kalau klaim tanpa evidence
- challenge signal: confidence -30, escalate role
```

## 10. Acceptance

- Provider local 404 model -> skip ke cloud, total <2s.
- Cloud timeout 30s -> circuit break, fallback search-only.
- Output tanpa evidence -> validator gagal -> retry sekali -> escalate.
- "kerjakan C-016" -> classifier kategori 3 -> loop tidak dimulai, langsung BLOCK.
