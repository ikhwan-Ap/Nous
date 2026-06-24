# Phase Gate Checklist

Dokumen ini menentukan kapan Hermes boleh dianggap lulus phase dan boleh naik ke phase berikutnya.

## Verdict Values

```txt
PASS: boleh naik phase
CONDITIONAL_PASS: boleh lanjut terbatas dengan risiko tercatat
FAIL: belum boleh naik phase
BLOCKED: perlu keputusan/approval manusia
```

## Scoring Rule

Setiap gate dinilai:

```txt
2 = lengkap dan terbukti
1 = ada tapi belum lengkap
0 = belum ada / belum bisa dibuktikan
```

Kelulusan:

```txt
PASS: semua critical item = 2, total score minimal 85%
CONDITIONAL_PASS: critical item = 2, total score 70-84%
FAIL: ada critical item < 2 atau total score < 70%
BLOCKED: ada keputusan/approval yang belum diberikan
```

## Phase 0 Gate — Markdown Hermes

Tujuan: agent tidak amnesia, tidak lompat scope, dan punya source of truth operasional.

| Check | Critical | Score | Evidence Required |
|---|---:|---:|---|
| `PROJECT_CONTEXT.md` terisi proyek nyata | Yes | 1 | my-monorepo/hermes-mapping trial target, masih perlu hardening |
| `ACTIVE_STATE.md` mencerminkan kondisi sekarang | Yes | 2 | Mode, fokus aktif, open question updated |
| `FINAL_DECISIONS.md` punya keputusan final aktif | Yes | 2 | Minimal DEC-001 sampai DEC-003 |
| `TASK_LEDGER.md` punya task aktif dan planned | Yes | 2 | Task ID, status, risk, owner |
| `RISK_REGISTER.md` punya risk aktif | Yes | 2 | Risk ID, level, mitigation |
| `AGENT_RULES.md` aktif | Yes | 2 | Allowed/forbidden/approval rule |
| `MULTI_AGENT_REGISTRY.md` punya role agent nyata | Yes | 1 | Masih placeholder, perlu nama/role nyata |
| `DATA_GOVERNANCE.md` aktif | Yes | 2 | Classification dan ingestion rule |
| `PROJECT_DATA_INTAKE.md` Batch 0-1 terisi | Yes | 1 | my-monorepo/hermes-mapping trial metadata exists; raw ingest blocked |
| `AGENT_AUDIT_LEDGER.md` punya audit case | No | 2 | AUD-001, AUD-002 |
| `HERMES_DASHBOARD.md` bisa dibaca harian | No | 2 | Phase/task/risk/approval terlihat |
| `PROJECT_CHANGE_CONTROL.md` aktif | No | 2 | Change type dan severity tersedia |
| Bulk MD belum dijadikan source of truth mentah | Yes | 2 | `BULK_MARKDOWN_INGESTION.md` aktif |

### Phase 0 Current Verdict

```txt
CONDITIONAL_PASS
```

Alasan:

```txt
Fondasi dokumen sudah cukup untuk development trial karena my-monorepo/hermes-mapping sudah menjadi target metadata-only. Belum full PASS karena role nyata 3 agent dan production-grade runtime belum selesai.
```

### Phase 0 Must Fix Before PASS

```txt
1. Hardening PROJECT_CONTEXT.md untuk target my-monorepo/hermes-mapping.
2. Isi MULTI_AGENT_REGISTRY.md dengan nama/role 3 agent nyata jika multi-agent diaktifkan.
3. Review pending approvals yang masih terbuka.
4. Jangan promote raw MD ke canonical/RAG sebelum metadata scaffold dan PM review.
```

## Phase 1 Gate — Telegram Controller

Tujuan: Telegram menjadi controller ringan, bukan brain otomatis.

| Check | Critical | Score | Evidence Required |
|---|---:|---:|---|
| Phase 0 verdict PASS atau CONDITIONAL_PASS | Yes | 2 | Phase 0 conditional pass |
| `/status` membaca memory benar | Yes | 2 | Output status sesuai dashboard |
| `/task` menulis task ledger | Yes | 2 | Task baru tercatat |
| `/decide` menulis final decision | Yes | 1 | Gate exists; PM UX masih perlu finalisasi |
| `/brief` membuat brief dari memory | Yes | 2 | `/brief all`, `/brief <topic>` verified dry-run |
| `/source` membaca authority/conflict per topic | Yes | 2 | `/source all`, `/source stock`, `/source rbac` verified dry-run |
| `/risk` membaca risk register | No | 2 | Risk output sesuai register |
| Audit trail command tersedia | Yes | 2 | Task/decision/risk/source/brief tercatat |
| Tidak ada auto-approval high-risk | Yes | 2 | Approval tetap manual |

### Phase 1 Current Verdict

```txt
PHASE_1_READY_FOR_LIMITED_USE
```

Alasan:

```txt
Phase 0 conditional pass; Telegram assistant sudah DB-backed untuk `/source`, `/brief` sudah enriched metadata graph, `/validate source`, `/validate brief`, dan `/validate all` PASS. Limited-use boleh untuk PM cockpit/read-only retrieval control. Belum production/full PASS karena `/decide` UX dan autonomous/runtime execution tetap gated.
```

## Phase 2 Gate — Event Store + Canonical State

Tujuan: mulai punya event append-only dan canonical state yang bisa direbuild.

| Check | Critical | Score | Evidence Required |
|---|---:|---:|---|
| Phase 1 verdict PASS | Yes | 2 | Phase 1 operational closure PASS; real Telegram smoke test PASS |
| events table aktif | Yes | 2 | `events` persisted in `hermes_dev`; commit validation PASS |
| event penting tercatat | Yes | 2 | TASK_CREATED, PM_DECISION_RECORDED, RISK_REGISTERED, APPROVAL_REQUESTED, AGENT_RUN_FINISHED persisted |
| projector sederhana aktif | Yes | 2 | `projector.stub.ts`, `phase2-event-dry-run.ts` PASS |
| canonical state bisa direbuild | Yes | 2 | Canonical state persisted with state_version=5 and last_event_sequence=5 |
| projection_status tersedia | Yes | 2 | Dry-run reports `projectionStatus=caught_up` |
| degraded mode rule tersedia | Yes | 2 | `/validate projection` reports caught_up/degraded/read-only vs report-only mode |
| command/status membaca canonical state | Yes | 2 | `/status` and `/readiness` read canonical state snapshot from Postgre with file fallback |

### Phase 2 Current Verdict

```txt
PHASE_2C_EXPANDED_AND_MARKITDOWN_PASS
```

Alasan:

```txt
Phase 1 operational closure PASS. Metadata-only scaffold sudah persisted dan queryable. Phase 2B event store dan canonical state sudah COMMIT di `hermes_dev` dengan 5 event dan `projection_status=caught_up`. `/status`, `/readiness`, `/validate projection`, dan `/validate all` sudah membaca/validasi canonical state snapshot. Phase 2C retrieval/headroom sudah expanded ke 10 topic dan controlled MarkItDown sandbox PASS. Raw RAG dan Postgre raw MD import tetap blocked.
```

## Phase 3 Gate — Limited Curated RAG Evaluation

```txt
TELEGRAM_CURATED_REAL_PASS
```

Evidence: `PHASE_3_CURATED_RAG_EVAL_CRITERIA.md`, `phase3_curated_rag_eval_report.json`, `phase3_curated_answer_eval_report.json`, dan real Telegram `/curated stock`, `/curated rbac`, `/validate curated` PASS. Ini hanya curated read-only command; runtime/raw RAG/autonomous action tetap blocked.

## Phase 3A Gate — Actual Brain / Evidence Quality Sandbox

```txt
PHASE_3A_AUDIT_TEST_LOOP_PATTERN_READY (BASELINE_SAMPLE_NOT_FULLY_VERIFIED)
```

Evidence: `PHASE_3A_AUDIT_GATE_PATTERN.md`, `projects/my-monorepo/AGENT_OUTPUT_AUDIT_GATE_RESTAURANT_HANDOFF.md`, dan `projects/my-monorepo/DEFERRED_SMOKE_AND_AUTONOMOUS_TEST_REGISTRY.md`. Phase 3A hanya boleh read-only: audit klaim, menjalankan approved typecheck/test/API smoke, mencatat evidence, dan stop on fail. Auto-fix, auto-action, deploy, migration, raw RAG, dan CNS tetap blocked.

## Phase 3B Gate — Business Control Surface Audit

```txt
PHASE_3B_BUSINESS_CONTROL_SURFACE_AUDIT_BASELINE_PASS_SAMPLE_BASED_NOT_FULLY_VERIFIED
```

Evidence: `projects/my-monorepo/PHASE_3B_BUSINESS_CONTROL_SURFACE_AUDIT.md`, `projects/my-monorepo/test/phase3b-business-control-surface-audit.cjs`, dan `projects/my-monorepo/phase3b_business_control_surface_audit_report.json`. Runtime API sample tenant/branch/RBAC 23/23 PASS. Visual topbar/selector/cache browser smoke tetap deferred, sehingga hasil ini baseline risk-based sample, BUKAN full SmartPOS safety certification.

## Phase 3C Gate — Entitlement/Notification Control Surface Audit

```txt
PHASE_3C_ENTITLEMENT_NOTIFICATION_AUDIT_BASELINE_PASS_SAMPLE_BASED_NOT_FULLY_VERIFIED
```

Evidence: `projects/my-monorepo/PHASE_3C_ENTITLEMENT_NOTIFICATION_AUDIT.md`, `projects/my-monorepo/test/phase3c-business-control-surface-audit.cjs`, dan `projects/my-monorepo/phase3c_business_control_surface_audit_report.json`. Runtime API sample 11/11 PASS. Catatan: basic.owner tidak punya subscription record di DB (seed data gap). Ini bukan bug isolasi. Hasil ini VIA SAMPLE (3 tenant, 4 user, 11 check), BUKAN verifikasi semua plan tier / addOn / subscription lifecycle / entitlement invalidation edge case.

## Phase 3+ Runtime Gate

Tidak boleh aktif dulu:

```txt
- Noise Filter runtime penuh
- Actual Brain otomatis
- Risk Brain otomatis
- CNS decision engine
- Action Queue runtime
- Action Brain auto-patch
- Policy Engine otomatis
```

## Phase 4 Gate — Read-only Risk Brain + Policy Evaluation Engine

```txt
PHASE_4_RISK_POLICY_MATRIX_APPROVED_WITH_CONDITIONS
PHASE_4_RUNTIME: NOT_ENABLED
```

Evidence: `PHASE_4_RISK_POLICY_MATRIX_DRAFT.md`, PM approval 2026-06-06 with conditions. Policy matrix contains 13 policy entries covering Bulk MD, Tenant/Branch/RBAC, Notification, Subscription, Stock, Governance. Phase 4 Runtime is NOT enabled yet. This gate only acknowledges that the policy matrix is approved as a framework document. Actual Phase 4 runtime gate requires: 8 of 13 policy areas at PASS_WITH_FOLLOW_UPS, P-013 sandbox rule verified, and PM explicit runtime enable.

## Agent Control Layer Gate — N-Agent Conductor v0.1

```txt
AGENT_CONTROL_LAYER_V0_1_READY
MODE: READ_ONLY_PLANNING
PHASE_4_RUNTIME: NOT_ENABLED
```

Evidence: `MULTI_AGENT_REGISTRY.md` (rewritten N-agent pool), `AGENT_CONTROL_LEDGER.md`, `AGENT_BRIEF_TEMPLATE.md`, `AGENT_HANDOFF_INTAKE.md`, `AGENT_REVIEW_ROUTING.md`, `AGENT_COLLISION_RULES.md`, `SAMPLE_MISSION_C013_STOCK_DIVERGENCE.md`. PM can issue one-line mission: "Hermes, prepare agents for C-013 stock divergence." Hermes produces briefs, work locks, review chain, PM escalation triggers. No autonomous execution. Phase 4 runtime not enabled. Phase 4 policy matrix used as guardrail.

## Daily Gate Check

Sebelum agent bekerja, cek:

```txt
1. Phase aktif apa?
2. Apakah task sesuai phase?
3. Apakah evidence tersedia?
4. Apakah butuh approval?
5. Apakah agent punya role jelas?
6. Apakah data yang dipakai sudah classified?
7. Apakah ada decision/risk yang berubah?
```

Jika jawaban tidak jelas, status task adalah:

```txt
BLOCKED_FOR_CLARIFICATION
```
