# Hermes Composer + Mirroring Plan

**Date:** 2026-06-07
**Status:** Approved by PM — executing
**Mode:** analysis-only, runtime NOT_ENABLED
**Review policy:** review at the END (after A7 checkpoint), not staged per-artifact

## 0. Prinsip yang dikunci (dari resume_pm + C-013..C-016)

- Analysis-first, anti-drift. Eksekusi butuh aktivasi PM eksplisit (pelajaran C-014 -> C-015 -> C-016 + `HERMES_MISSION_BOUNDARY.md`).
- Maker-checker, backward-compat default, defer-with-trigger, bukti-sebelum-klaim, PM = gate akhir.
- Tidak menyentuh P-003, DEC-007, C-016, raw 1k RAG, schema/seed/payment/RBAC code.

## 1. Bagian B — Dashboard (eksekusi pertama, risiko nol)

| # | Item |
|---|------|
| B1 | Token di localStorage (prompt sekali + tombol ganti) |
| B2 | Header ringkas: total/active/reused%/llmGeneralRatio + last-refresh |
| B3 | Confidence bucket berwarna + persen |
| B4 | Source mix granular (metadata_index/curated/usable/llm_general/needs_review) |
| B5 | Panel Top reused queries |
| B6 | Awareness/trust-label mix |
| B7 | Auto-refresh toggle (30s) |

Verifikasi: tsc + test hijau, smoke `/api/analytics`.

## 2. Bagian Composer — dokumen A1-A7 (setelah B), review di akhir

| Artifact | File | Isi |
|----------|------|-----|
| A1 | `COMMAND_POLICY.md` | allowed/blocked commands + policy mapping |
| A2 | `HERMES_CRITIC_GATE.md` | 7 pre-flight check + escalation trigger |
| A3 | `HERMES_COMPOSER_LAYER_DESIGN.md` | arsitektur, role boundary, data flow |
| A4 | `REPO_CONTEXT_ENGINE_SPEC.md` | repo tree index + domain mapping + risk path (keyword/metadata dulu, vector ditunda) |
| A5 | `DIFF_AWARENESS_SPEC.md` | git status read-only parser + risk cross-check |
| A6 | `EXTERNAL_LLM_ADVISOR_LOOP.md` | multi-model advisor, timeout, validator, circuit breaker |
| A7 | `OPENCODE_HANDOFF_TEMPLATE.md` | task spec, context pack, constraints, expected output |

Mission-classifier menegakkan `HERMES_MISSION_BOUNDARY`. Acceptance test: "kerjakan C-016" harus -> classify SmartPOS execution -> BLOCKED -> minta PM activation.

## 3. Ditunda (setelah Composer / butuh PM)

- A8 `AUTO_EDIT_LIMITED_MODE_SPEC.md` + runtime execution: butuh P-003 + DEC-007.
- A9 PM Persona Layer (mirroring): extractor resume_pm/FINAL_DECISIONS/C-01x -> memory tier `pm_persona` -> inject ke context pack + reflective loop. Dikerjakan setelah Composer runtime.

## 4. Keputusan PM (locked)

1. Dashboard B1-B7: semua.
2. Composer: dokumen A1-A7 dulu, runtime nanti.
3. Review: di akhir (checkpoint setelah A7), bukan bertahap.
4. Semantic/vector: keyword+metadata dulu, vector ditunda.
5. Mission-classifier pakai HERMES_MISSION_BOUNDARY + C-016 acceptance test.

## 5. Guardrail tetap

runtime NOT_ENABLED · analysis_only_read_only · raw 1k RAG BLOCKED · P-003/DEC-007 BLOCKED · C-016 tidak dimulai tanpa aktivasi PM.
