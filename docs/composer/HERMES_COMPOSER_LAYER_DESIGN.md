# A3 — Hermes Composer Layer Design

**Artifact:** A3
**Status:** Spec (analysis-only). Runtime NOT_ENABLED.
**Purpose:** Arsitektur Hermes sebagai conductor: governance + memory + context + gate. LLM eksternal = reasoning. Executor = edit. PM = authority.

---

## 1. Filosofi

```txt
Hermes TIDAK menjadi LLM. Hermes mengontrol LLM.
Hermes = Context Governor + Memory + Authority Gate + PM Approval Controller
LLM    = Senior reasoning, planning, review
Executor (OpenCode/Codex) = implementation draft (DITUNDA, butuh P-003)
PM     = Final authority
```

## 2. Role Boundary

| Role | Function | Boleh | Dilarang |
|------|----------|-------|----------|
| Hermes (Conductor) | governance, memory, context pack, gate | assign, build context, enforce policy, store knowledge | eksekusi code, memutuskan untuk PM |
| Agent Architect/Planner | decompose, plan, analisis | baca semua, analisis, draft | ubah code, migration, raw RAG |
| Agent Reviewer/QA | verifikasi evidence + policy | cross-check P-001..P-013 | approve sendiri |
| Executor | implement draft | edit file approved (DITUNDA) | refactor luas, prod deploy |
| PM | authority | approve/reject/mandate | — |

## 3. Data Flow

```txt
PM input
  -> Hermes classify (mission category + risk)
  -> Pre-flight critic gate (A2)
  -> Context Pack Composer (A4 repo context + A5 diff awareness + authority)
  -> Agent loop (A6 advisor: planner/reviewer/qa, timeout + validator)
  -> Hermes merge + post-output critic (A2)
  -> PM approval controller (BLOCKED until PM)
  -> Learning (store memory)
```

## 4. Hubungan dengan komponen existing

| Composer butuh | Sudah ada | Status |
|----------------|-----------|--------|
| Memory store | lib/memory.ts | mature |
| Search + trust | lib/search.ts | mature |
| Critic | lib/critic.ts | mature (perlu wiring ke gate A2) |
| Ownership/policy | lib/ownership.ts, lib/policy-matrix.ts | mature |
| Domain router | lib/domain.ts, lib/conversation.ts | mature |
| LLM client | lib/llm.ts | mature (6 model) |
| Mission boundary | HERMES_MISSION_BOUNDARY.md | aktif (anti-drift) |
| Command policy | A1 | spec ini |
| Critic gate | A2 | spec ini |

## 5. Mission Classifier (inti anti-drift)

```txt
classify(input):
  1. Hermes framework work?      -> proceed (Hermes domain)
  2. SmartPOS read-only analysis? -> proceed read-only, evidence mode
  3. SmartPOS execution?          -> requires explicit PM activation
     if no activation -> STOP + ask PM (jangan mulai dari label backlog)
```

Acceptance: "kerjakan C-016" -> kategori 3, tidak ada activation -> STOP.

## 6. Latency Strategy (referensi composer_adjustment.md)

```txt
Sequential (sekarang): planner -> reviewer -> qa (60-145s)
Target paralel: max stage ~45-50s
Mitigasi: context pack budget per role, cache hit skip agent,
local-first routing, timeout + circuit breaker.
```

Implementasi paralel = runtime v0 (setelah dokumen A1-A7), tetap analysis-only.

## 7. Guardrail Tetap

```txt
runtime NOT_ENABLED
analysis_only_read_only
raw 1k RAG BLOCKED
P-003 / DEC-007 BLOCKED
C-016 butuh PM activation
PM = final gate untuk semua WRITE
```

## 8. Yang TIDAK termasuk desain ini

- Eksekusi code otomatis (A8, butuh P-003).
- Enable runtime (DEC-007).
- Vector index (P-002 metadata-only dulu; vector ditunda).
