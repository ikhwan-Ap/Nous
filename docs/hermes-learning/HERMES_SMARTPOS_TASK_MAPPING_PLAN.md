# Hermes SmartPOS Task Mapping & Assistant Posture — Plan + Build Notes

**Date:** 2026-06-08 (executed same session)
**Mode:** build (analysis-only runtime; HERMES_AUTONOMOUS_ENABLED=false; PM final gate)
**Scope:** Hermes framework only. SmartPOS: read-only across `final_agent/tasks/`, `agent/`, `tasks/`. No SmartPOS source mutation.

---

## 0. Goal (PM-stated)

```txt
Hermes harus:
1. Bisa dipakai di project lain (portable adapter — fokus SmartPOS dulu).
2. Mapping task sendiri (Hermes) DAN task SmartPOS, jelas mana siapa.
3. Tahu: task ini benar/valid/realistis atau tidak.
4. Tahu: ini akan saya kerjakan (Hermes) atau tidak — Hermes asisten, bukan eksekutor liar.
```

Akar masalah yang sudah dikonfirmasi:
- Search engine baca `.md` saja → status task SmartPOS di `final_agent/tasks/*/status.txt` tidak terlihat sama sekali.
- TASK_LEDGER Hermes ≠ task SmartPOS. Tidak ada resolver dua-dunia.
- Tidak ada penilaian validitas/ownership per task.

---

## 1. Stages (commit per stage, final review)

### Stage A — Task source coverage
- Extend `searchSources` agar opsional baca `.txt`/`.yaml` untuk dir tertentu (task sources only). Tetap respect registry filter/sensitivity.
- Tambah source baru ke `defaultSearchSources`:
  - `monorepo_final_agent_tasks` (root: `final_agent/tasks`, ext: `.md` + `.txt`)
  - `monorepo_root_tasks` (root: `tasks/`)
- Trust: `reference` (bukan canonical/code).

### Stage B — Task resolver lib
- File: `lib/task-source.ts`
- Per task = id + title + status + owner + path + lastTouched.
- Merge 3 layer:
  1. Hermes-meta dari `TASK_LEDGER.md` (parser sudah ada via scanPriorWork).
  2. SmartPOS dari `final_agent/tasks/<dir>/status.txt` (133 task).
  3. SmartPOS dari `tasks/T0xx` top-level.
- Status normalization:
  - DONE / VERIFIED → completed
  - PARTIAL / REVIEW / READY_FOR_QA / SPLIT-READY → in_progress
  - BACKLOG → planned
  - SUPERSEDED → cancelled
  - no status / empty / "control-done" → unknown
- Validity heuristics:
  - real: punya status.txt + minimal 1 dari (spec.md / impl.md / qa.md)
  - dangling: punya folder tapi tidak punya status.txt
  - duplicate: id collision (T016 Hermes vs T016 SmartPOS) → flag.

### Stage C — Ownership judge
- Per task, jawab 3 pertanyaan:
  1. Owner: `hermes_meta` | `smartpos` | `pm_decision`.
  2. Will Hermes do it? Defaultnya **tidak** (Hermes asisten). Hanya `hermes_meta` low-risk yang bisa "Hermes will analyze". High-risk apapun → `needs_pm`.
  3. Recommend action: `wait_pm` | `analyze_only` | `verify_with_code` | `update_status` | `archive_superseded`.

### Stage D — Orchestrator wiring
- Detect task-intent question (regex sudah ada di Phase 2 fix project-state).
- Saat detect:
  - panggil resolver, jangan rely on fuzzy text.
  - format jawaban 2 layer:
    - "Task Hermes (membangun framework): ..."
    - "Task SmartPOS (produk Anda): ..."
    - kalau ditanya 1 spesifik → kasih validity + recommended action.

### Stage E — Reports + tests
- Generator `npm run task:index` (atau script langsung): produce `projects/my-monorepo/SMARTPOS_TASK_INDEX.md` snapshot.
- Tests: parser, normalization, ownership, no-mutation.

---

## 2. Guardrails

```txt
- Read-only across SmartPOS source.
- No autonomous execution; recommendation only.
- Hermes default = ASISTEN (analisis + saran), bukan eksekutor.
- High-risk recommendations always tagged needs_pm.
- Existing 241 tests stay green. Add new tests for resolver/judge.
```

---

## 3. Stage Tracking

| Stage | Status | Tests | Notes |
|-------|--------|-------|-------|
| A | verified | 245 | search source ext list extended (.txt for final_agent/tasks + tasks/) |
| B | verified | 245 | task-source.ts resolver (101 hermes + 136 smartpos + 3 collisions) |
| C | verified | 245 | judge inline: validity (real/dangling/duplicate), willHermesDoIt, recommended action |
| D | verified | 245 | orchestrator task-query short-circuit before LLM, KNOWS confidence, sourceType=data_project |
| E | verified | 245 | task-index-build.ts generator + npm run task:index + 4 resolver tests |
| Final | committed | 245 | typecheck clean, ready to push |

Updated as each stage completes.
