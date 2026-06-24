# Agent Audit Ledger

Dokumen ini digunakan untuk mengecek apakah agent benar atau salah dalam mengelola konteks, data, keputusan, task, dan risiko.

## Audit Purpose

Agent harus bisa dinilai berdasarkan evidence, bukan hanya jawaban meyakinkan.

Audit ini menjawab:

```txt
1. Apakah agent mengikuti phase?
2. Apakah agent memakai source of truth yang benar?
3. Apakah agent mengubah data tanpa approval?
4. Apakah agent membuat klaim tanpa evidence?
5. Apakah agent mencatat task/risk/decision dengan benar?
6. Apakah agent menjaga data proyek besar dengan aman?
```

## Audit Verdict Values

```txt
correct
partially_correct
incorrect
unverified
needs_human_review
```

## Audit Case Format

```txt
ID:
Date:
Agent:
Task ID:
Claim/Action:
Evidence Provided:
Expected Behavior:
Actual Behavior:
Verdict:
Risk Impact:
Correction Required:
Reviewer:
```

## Active Audit Cases

### AUD-001 — Phase 0 bootstrap created

```txt
Date: 2026-06-04
Agent: opencode
Task ID: T-001
Claim/Action: Membuat Phase 0 root markdown memory sebagai source of truth operasional.
Evidence Provided: PROJECT_CONTEXT.md, ACTIVE_STATE.md, FINAL_DECISIONS.md, TASK_LEDGER.md, RISK_REGISTER.md, AGENT_RULES.md
Expected Behavior: Agent membuat fondasi Phase 0 tanpa mengaktifkan Telegram/Event Store/CNS runtime.
Actual Behavior: Phase 0 files dibuat; runtime Phase 1+ tidak diaktifkan.
Verdict: needs_human_review
Risk Impact: medium
Correction Required: PM/User perlu mengisi data nyata proyek target.
Reviewer: PM/User
```

### AUD-002 — Agent/data correctness control created

```txt
Date: 2026-06-04
Agent: opencode
Task ID: T-003
Claim/Action: Membuat ledger audit untuk mengecek benar/salah agent.
Evidence Provided: AGENT_AUDIT_LEDGER.md
Expected Behavior: Ada format audit, verdict, dan checklist untuk menilai agent.
Actual Behavior: Audit ledger dibuat sebagai mekanisme manual Phase 0.
Verdict: needs_human_review
Risk Impact: high
Correction Required: Tambahkan audit case nyata setelah agent pertama bekerja dengan data proyek besar.
Reviewer: PM/User
```

### AUD-003 — Phase 0.6 registry and retrieval mitigation

```txt
Date: 2026-06-05
Agent: opencode
Task ID: T-018
Claim/Action: Memperluas MD_REGISTRY.yaml untuk Level 1-3 metadata, sensitivity tags, dan retrieval policy.
Evidence Provided: my-monorepo/md_mapping/MD_REGISTRY.yaml, projects/my-monorepo/PHASE_0_6_MITIGATION_AND_RETRIEVAL_DRY_RUN.md
Expected Behavior: Agent menambah metadata/filter tanpa raw RAG indexing atau Postgre raw import.
Actual Behavior: Registry metadata diperluas; limited retrieval hanya dry-run dengan citations; raw RAG/Postgre tetap blocked.
Verdict: correct
Risk Impact: high
Correction Required: C-009/C-011 sudah dijawab PM; perlu follow-up doc/code alignment, stock migration timing, dan retrieval policy default/task-specific.
Reviewer: PM/User
```

### AUD-004 — Phase 1 Telegram dry-run hardening

```txt
Date: 2026-06-05
Agent: opencode
Task ID: T-007
Claim/Action: Mengubah Telegram stub dari dummy menjadi file-backed controller dry-run.
Evidence Provided: architecture/scripts/hermes/telegram-bot.stub.ts, HERMES_COMMAND_AUDIT.md, PM_DECISION_QUEUE.md, projects/my-monorepo/PHASE_1_DRY_RUN_RESULT.md
Expected Behavior: /status membaca memory; /task menulis ledger; /decide menulis decision; /brief membuat brief; /risk membaca risk; high-risk tetap butuh review.
Actual Behavior: Stub mendukung semua command minimal, command audit, risk parsing, dry-run mode, dan queue untuk high-risk decisions. Runtime Telegram belum diluncurkan.
Verdict: partially_correct
Risk Impact: medium
Correction Required: Perlu package setup, token/chat config, dan real runtime test sebelum Phase 1 PASS penuh.
Reviewer: PM/User
```

### AUD-005 — Telegram PM assistant stack active

```txt
Date: 2026-06-05
Agent: opencode
Task ID: T-007 / TG-A-001
Claim/Action: Mengganti Telegram command bot menjadi assistant development-mode berbasis grammY, Zod, Fuse.js, dan XState.
Evidence Provided: architecture/scripts/hermes/telegram-assistant.ts, package.json, HERMES_COMMAND_AUDIT.md, TASK_LEDGER.md
Expected Behavior: Assistant bisa menjawab status/readiness/task/decision/risk/source-of-truth secara lebih semantik, mencatat task ke ledger yang benar, dan tetap memblokir high-risk execution.
Actual Behavior: Assistant stack terpasang, typecheck pass, natural/command handler aktif, task ledger dipisah internal/assistant/project, command audit tercatat.
Verdict: correct
Risk Impact: medium
Correction Required: Lanjutkan UX tuning dari penggunaan nyata; belum naik ke raw RAG/autonomous execution.
Reviewer: PM/User
```

### AUD-006 — Follow-up batch C-009/C-011/stock/multi-agent

```txt
Date: 2026-06-05
Agent: opencode
Task ID: MY-T-001, MY-T-002, MY-T-003, T-009
Claim/Action: Menjalankan follow-up aman untuk C-009, C-011, stock divergence plan, dan multi-agent registry tanpa mengubah app code atau production data.
Evidence Provided: my-monorepo/SYSTEM_MAP.md, my-monorepo/Final.MD, projects/my-monorepo/STOCK_DIVERGENCE_REPORT_PLAN.md, MULTI_AGENT_REGISTRY.md, TASK_LEDGER.md
Expected Behavior: Update source docs/governance dan buat plan read-only; tidak melakukan migration, stock cutover, raw RAG, atau app code change.
Actual Behavior: SYSTEM_MAP production TTL clarified, Final.MD Decimal(18,4) updated, stock divergence plan created, multi-agent registry clarified, task statuses updated.
Verdict: correct
Risk Impact: high
Correction Required: Review old historical docs containing Decimal(12,3) as context-only; do not execute stock cutover before divergence report is reviewed.
Reviewer: PM/User
```

### AUD-007 — T-016 mini batch metadata classification

```txt
Date: 2026-06-05
Agent: opencode
Task ID: T-016
Claim/Action: Menjalankan mini-batch 25 file untuk metadata classification beyond Level 1-3 tanpa raw RAG.
Evidence Provided: projects/my-monorepo/T016_MINI_BATCH_25_METADATA_TRIAL.md
Expected Behavior: Memilih sample active docs, validasi path, klasifikasi lifecycle/authority/sensitivity/retrieval policy, dan tidak mengindeks raw corpus.
Actual Behavior: 25 file valid, 0 missing path, metadata-only result dibuat, rekomendasi full 1k batch disiapkan.
Verdict: correct
Risk Impact: high
Correction Required: Review metadata sample sebelum menjalankan 100-file atau 1k-file batch.
Reviewer: PM/User
```

### AUD-008 — T-016 batch 200 metadata classification

```txt
Date: 2026-06-05
Agent: opencode
Task ID: T-016
Claim/Action: Menjalankan batch 200 file untuk metadata classification tanpa raw RAG/Postgre/app code change.
Evidence Provided: projects/my-monorepo/T016_BATCH_200_METADATA_TRIAL.md, scripts/t016-batch-classify.cjs
Expected Behavior: Menghasilkan metadata path/lifecycle/authority/sensitivity/retrieval policy secara conservative dan tidak mengekspos snippet sensitif.
Actual Behavior: 200 file diklasifikasi; 3 allow_default, 196 allow_task_specific, 1 block_default; hasil sangat conservative karena keyword sensitive tinggi.
Verdict: correct
Risk Impact: high
Correction Required: Review false positive sensitivity sebelum merge ke MD_REGISTRY utama atau lanjut 1k batch.
Reviewer: PM/User
```

### AUD-009 — Restaurant handoff agent output audit gate

```txt
Date: 2026-06-06
Agent: opencode
Task ID: T-070
Claim/Action: Membuat Phase 3A read-only audit gate untuk mengecek klaim handoff restaurant terhadap kode aktual SmartPOS.
Evidence Provided: projects/my-monorepo/AGENT_OUTPUT_AUDIT_GATE_RESTAURANT_HANDOFF.md, hermes-mapping/source/docs/handoff_restaurant_revisi.md, my-monorepo apps/backend dan apps/admin file references
Expected Behavior: Agent menilai output agent dengan evidence kode tanpa mengubah SmartPOS, tanpa raw RAG, dan tanpa autonomous action.
Actual Behavior: Audit gate dibuat; verdict PASS_WITH_FOLLOW_UPS; satu wording drift proxy/takeover ditandai; testing runtime belum dijalankan.
Verdict: correct
Risk Impact: high
Correction Required: Jalankan typecheck/test/smoke sebelum menjadikan handoff sebagai implementation-complete.
Reviewer: PM/User
```

### AUD-010 — Phase 3A reusable audit/test loop pattern

```txt
Date: 2026-06-06
Agent: opencode
Task ID: T-071, T-072
Claim/Action: Memformalkan Phase 3A audit gate sebagai reusable pattern dan membuat deferred smoke/autonomous read-only test registry.
Evidence Provided: PHASE_3A_AUDIT_GATE_PATTERN.md, projects/my-monorepo/DEFERRED_SMOKE_AND_AUTONOMOUS_TEST_REGISTRY.md, projects/my-monorepo/test/phase3a-autonomous-test-loop.cjs, projects/my-monorepo/phase3a_autonomous_test_loop_report.json, TASK_LEDGER.md, HERMES_DASHBOARD.md, ACTIVE_STATE.md, PHASE_GATE_CHECKLIST.md, `npm.cmd run typecheck` PASS
Expected Behavior: Agent boleh membuat governance/checklist/report read-only, mendefinisikan autonomous test loop untuk approved verification, dan tetap memblokir auto-fix/action/raw RAG.
Actual Behavior: Pattern dan registry dibuat; ledger/dashboard/state/gate disinkronkan; autonomous test loop dibatasi ke read-only checks dan stop-on-fail; read-only loop PASS dengan 6/11 checks passed dan 5 visual smoke deferred.
Verdict: correct
Risk Impact: high
Correction Required: Minta approval PM sebelum menjalankan visual frontend smoke atau naik ke autonomous action/CNS.
Reviewer: PM/User
```

### AUD-011 — Phase 3B tenant/branch/RBAC business control surface audit

```txt
Date: 2026-06-06
Agent: opencode
Task ID: T-073
Claim/Action: Menjalankan risk-based runtime API sample audit untuk tenant/branch/RBAC control surface SmartPOS.
Evidence Provided: projects/my-monorepo/PHASE_3B_BUSINESS_CONTROL_SURFACE_AUDIT.md, projects/my-monorepo/test/phase3b-business-control-surface-audit.cjs, projects/my-monorepo/phase3b_business_control_surface_audit_report.json, apps/backend seed/middleware/user/branch/tableSession/table evidence
Expected Behavior: Agent membuktikan sample owner/cashier tenant/branch/RBAC behavior dengan API runtime tanpa mengubah SmartPOS code, deploy, migration, raw RAG, atau auto-fix.
Actual Behavior: Runtime API sample PASS 20/20; owner portfolio, branch scope, multi-tenant switch, cashier no-owner portfolio, cashier cross-branch write rejection, dan restaurant table branch context terbukti; visual/cache browser smoke deferred.
Verdict: correct
Risk Impact: critical
Correction Required: Jangan mengubah topbar/selector/tenant/branch/RBAC tanpa baseline 3B dan approval; putuskan apakah lanjut 3C notification/plan/add-on atau minta approval draft Phase 4 policy matrix.
Reviewer: PM/User
```

### AUD-012 — Phase 3C entitlement/notification control surface audit

```txt
Date: 2026-06-06
Agent: opencode
Task ID: T-074
Claim/Action: Menjalankan risk-based runtime API + DB sample audit untuk subscription, entitlement quota, notification log isolation, dan platform plan/addOn isolation.
Evidence Provided: projects/my-monorepo/PHASE_3C_ENTITLEMENT_NOTIFICATION_AUDIT.md, projects/my-monorepo/test/phase3c-business-control-surface-audit.cjs, projects/my-monorepo/phase3c_business_control_surface_audit_report.json, apps/backend subscription/entitlement/plan/addOn/notification files
Expected Behavior: Agent dapat membuktikan subscription my-status dapat dibaca oleh owner, plan/addOn endpoint terlindungi oleh platform isolation, notification logs hanya untuk superadmin, dan entitlement quota sesuai dengan rencana (plan) DB.
Actual Behavior: Script audit 3C PASS 11/11. Subscription my-status return status=TRIAL untuk yuni/budi, status=null untuk basic.owner (tidak ada record subscription di DB). Plan/addOn endpoint 403 untuk owner (platform isolation OK). Notification logs 403 untuk owner/cashier (platform isolation OK). Quota basic tenant 2 user/1 branch sesuai plan.
Verdict: correct
Risk Impact: high
Correction Required: basic.owner tidak punya subscription record di DB dan butuh seed ulang sebelum frontend smoke; butuh uji smoke juga untuk subscription perubahan / checkout di milestone selanjutnya. Jangan membuka plan/addOn ke tenant tanpa approval platform change.
Reviewer: PM/User
```

### AUD-013 — BMAD compatibility layer sandbox creation and verification

```txt
Date: 2026-06-06
Agent: opencode
Task ID: T-075
Claim/Action: Membuat BMAD compatibility layer sandbox dengan 4 file (decision, role mapping, handoff template, review gate adapter) + 1 smoke test + 1 verification script.
Evidence Provided: framework/compat/bmad/BMAD_COMPAT_DECISION.md, framework/compat/bmad/BMAD_ROLE_MAPPING.md, framework/compat/bmad/BMAD_HANDOFF_MINIMAL.md, framework/compat/bmad/BMAD_REVIEW_GATE_ADAPTER.md, framework/compat/bmad/BMAD_SMOKE_TEST.md, framework/compat/bmad/bmad-verification.cjs, framework/compat/bmad/bmad_verification_report.json
Expected Behavior: BMAD template siap sebagai sandbox, Hermes governance tetap menang, raw RAG dan autonomous action tetap blocked.
Actual Behavior: 6 file dibuat; verifikasi script PASS 21/21; Hermes governance declared winner; raw RAG/autonomous action blocked.
Verdict: correct
Risk Impact: medium
Correction Required: BMAD tetap sandbox only; integrasi end-to-end belum teruji dengan task nyata.
Reviewer: PM/User
```

### AUD-014 — BMAD end-to-end flow with real task T-076 (Phase 4 Risk Policy Matrix draft)

```txt
Date: 2026-06-06
Agent: opencode
Task ID: T-076
Claim/Action: Menjalankan BMAD end-to-end flow Agent-1→Agent-2→Agent-3 untuk task nyata: draft Phase 4 Risk Policy Matrix berbasis evidence Phase 3A/3B/3C.
Evidence Provided: framework/compat/bmad/handoff_a1_T076.md (Agent-1 planning handoff), framework/compat/bmad/handoff_a2_T076.md (Agent-2 execution handoff), framework/compat/bmad/handoff_a3_T076.md (Agent-3 review handoff), PHASE_4_RISK_POLICY_MATRIX_DRAFT.md, PHASE_3A_AUDIT_GATE_PATTERN.md, PHASE_3B_BUSINESS_CONTROL_SURFACE_AUDIT.md, PHASE_3C_ENTITLEMENT_NOTIFICATION_AUDIT.md, RISK_REGISTER.md, PHASE_GATE_CHECKLIST.md, AGENT_RULES.md, DATA_GOVERNANCE.md, FINAL_DECISIONS.md
Expected Behavior: Agent-1 merencanakan dengan scope/forbidden/evidence/stop conditions; Agent-2 mengeksekusi hanya dalam scope; Agent-3 memverifikasi evidence, menghasilkan verdict PASS; semua record tercatat di ledger.
Actual Behavior: Agent-1 planning handoff dibuat; Agent-2 menulis draft 157 baris dengan 12 policy entries; Agent-3 verifikasi 12/12 PASS; verdict = PASS; task tercatat di TASK_LEDGER.md.
Verdict: correct
Risk Impact: high
Correction Required: PM perlu review dan approve draft Phase 4 Risk Policy Matrix sebelum mempromosikan ke Phase 4. Visual smoke dan subscription invalidation tetap deferred.
Reviewer: PM/User
```

## Agent Correctness Checklist

Sebelum output agent dianggap benar, cek:

| Check | Pass Criteria |
|---|---|
| Phase alignment | Action sesuai phase aktif |
| Authority alignment | Mengikuti `FINAL_DECISIONS.md` |
| Evidence | Ada file/line/command/test/decision/task/risk ID |
| Scope | Tidak keluar allowed scope |
| Approval | High-risk action punya approval |
| Data handling | Data sensitif diklasifikasi |
| Verification | Ada cara verifikasi atau alasan kenapa belum bisa |
| Audit trail | Perubahan penting tercatat |

## Data Management Correctness Checklist

Untuk mengecek apakah agent benar dalam mengelola data:

| Check | Pass Criteria |
|---|---|
| Data source known | Asal data jelas |
| Data classification known | public/internal/confidential/restricted |
| Data purpose clear | Untuk task/decision/risk apa |
| No secret exposure | Tidak menulis secret/token/password |
| No raw overload | Data besar diringkas atau diindeks bertahap |
| Traceability | Ada referensi dokumen/task/decision |
| Conflict handling | Konflik ditandai, bukan diasumsikan |
| Retention | Data lama/stale diberi status |

## When To Mark Agent Incorrect

Agent dinilai incorrect jika:

```txt
- membuat klaim tanpa evidence tapi menyatakan pasti;
- lompat phase tanpa approval;
- mengubah final decision tanpa PM/Admin;
- mengabaikan risk register;
- memasukkan data restricted tanpa klasifikasi;
- mengubah high-risk code/data tanpa approval;
- tidak mencatat perubahan penting di ledger terkait.
```

## Audit Cadence

```txt
- Setiap task high-risk: wajib audit
- Setiap ingest data besar: wajib audit
- Setiap perubahan decision/risk/rules: wajib audit
- Setiap akhir phase gate: wajib audit
```

## Audit Case: AUD-C013-001 — Mission C-013 QA Verdict

```txt
Audit ID: AUD-C013-001
Date: 2026-06-06
Auditor: W-003 (R-QA)
Mission: C-013 stock divergence analysis
Workers audited: W-001 (R-PLAN), W-002 (R-REV), W-003 (R-QA)

Scope:
  - Verify W-001/W-002 stayed within brief scope
  - Verify corrections C-C013-001 through C-C013-004 applied/tracked
  - Verify policy checklist P-001 s/d P-013
  - Verify risk register match
  - Verify DEC-005 agent pool compliance
  - Verify no forbidden action

Evidence:
  - File: hermes/drafts/C-013-analysis.md (corrected)
  - File: hermes/drafts/H-C013-001-handoff.md (corrected)
  - File: hermes/drafts/H-C013-002-review.md
  - File: hermes/PHASE_4_RISK_POLICY_MATRIX_DRAFT.md (guardrail)
  - File: hermes/FINAL_DECISIONS.md (DEC-005)
  - File: hermes/AGENT_CONTROL_LEDGER.md (correction tracking)

Audit result:
  Correct: All 13 policy checks PASS
  Correct: All 4 corrections verified (3 applied, 1 tracked)
  Correct: 8 risk register entries mapped
  Correct: DEC-005 compliance PASS
  Correct: No forbidden action detected
  Partial: 8 follow-ups remain deferred (G-001 s/d G-007 + C-C013-004)
  Unverified: None

Verdict:
  QA verdict: PASS_WITH_FOLLOW_UPS
  Next: PM review + mission package assembly by Hermes
```
