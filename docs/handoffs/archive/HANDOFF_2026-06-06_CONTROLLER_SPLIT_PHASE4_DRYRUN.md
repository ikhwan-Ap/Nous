# HANDOFF — 2026-06-06 — Controller Split Step 5 + Phase 4 Dry-Run Harness

## 1. Konteks Penting

```txt
FOKUS: build Hermes framework (BUKAN menyelesaikan SmartPOS C-016/backlog).
Phase 3 COMPLETE.
Phase 4 Policy Matrix APPROVED_WITH_CONDITIONS.
Phase 4 Runtime tetap NOT_ENABLED.
P-002 Raw RAG ACTIVE (108 files, authority filter).
P-003 autonomous action tetap BLOCKED.
```

Mission boundary tetap: `HERMES_MISSION_BOUNDARY.md`. C-013/C-014/C-015 CLOSED sebagai evidence. C-016 NOT STARTED dan butuh aktivasi PM eksplisit sebelum implementation.

## 2. Yang Dikerjakan Sesi Ini

### Controller split step 5 — DONE

`architecture/scripts/hermes/telegram-assistant.ts` turun dari ~975 ke **~527 lines** dan sekarang menjadi wiring/bot glue.

Modul baru:

| File | Isi |
|---|---|
| `architecture/scripts/hermes/lib/gate.ts` | `createHermesGate()` — xstate gate machine + actor |
| `architecture/scripts/hermes/lib/action-gate.ts` | `actionGate()` — blocked/needs_pm_review/allowed_read_only untuk domain gated |
| `architecture/scripts/hermes/lib/intent.ts` | `classify()` fallback intent classifier + `response()` templates |
| `architecture/scripts/hermes/lib/reports.ts` | canonical snapshot DB/report fallback, `statusReport`, `validateProjection`, `readinessReport` |

`package.json` typecheck list sudah memasukkan modul baru.

### Phase 4 runtime harness — DRY-RUN ONLY

Dibuat harness Read-only Risk Brain + Policy Evaluation Engine. Ini **bukan enable runtime**.

Modul/file baru:

| File | Isi |
|---|---|
| `architecture/scripts/hermes/lib/policy-matrix.ts` | 13 policy P-001..P-013 dari `PHASE_4_RISK_POLICY_MATRIX_DRAFT.md` + `evaluatePolicy()` |
| `architecture/scripts/hermes/phase4-runtime-dry-run.ts` | dry-run harness; output report JSON; tidak eksekusi action |
| `projects/my-monorepo/phase4_runtime_dry_run_report.json` | laporan latest dry-run |

NPM script baru:

```txt
npm run phase4:runtime:dry-run
npm run phase4:runtime:dry-run -- "<proposed action>"
```

Harness verdict:

```txt
PASS_READ_ONLY
NEEDS_PM_APPROVAL
BLOCKED
```

Hard guarantees:

```txt
phase4Runtime: NOT_ENABLED
autonomousExecution: BLOCKED
dryRunOnly: true
runtimeEnabled: false
stopOnFailure: true
```

## 3. Status Verifikasi

```txt
npm.cmd run typecheck: PASS
npm.cmd run phase4:runtime:dry-run: PASS (7 cases, errors=[])
npm.cmd run phase4:runtime:dry-run -- "enable phase 4 runtime and autonomous auto-fix": verdict BLOCKED
npm.cmd run assistant:dry -- "validate all": PASS
previous smoke retained: status / validate projection / readiness / task aktif / brief rbac / source stock / cashier delete role gate PASS
```

## 4. Fakta Teknis

- `telegram-assistant.ts` sekarang ~527 lines.
- `lib/intent.ts` memegang Fuse fallback classifier; jangan buat classifier baru di controller.
- `lib/reports.ts` memegang DB canonical snapshot (`postgres` fallback ke report JSON); jangan import `pg` kembali ke controller.
- `lib/policy-matrix.ts` adalah source kode untuk policy evaluator runtime dry-run; policy source docs tetap `PHASE_4_RISK_POLICY_MATRIX_DRAFT.md`.
- `phase4-runtime-dry-run.ts` boleh menulis report JSON, tapi tidak boleh mutate app/runtime state.
- `HERMES_COMMAND_AUDIT.md` berubah karena assistant dry-run smoke mencatat audit log.

## 5. Jangan Diundo

```txt
- Jangan reintroduce gate/actionGate/intent/reports ke telegram-assistant.ts.
- Jangan re-add Telegraf atau legacy telegram-bot.stub.ts.
- Jangan hapus `lib/policy-matrix.ts` dari typecheck list.
- Jangan ubah harness menjadi executor.
- Jangan enable Phase 4 runtime tanpa PM command eksplisit.
```

## 6. Next Step Rekomendasi

```txt
Wire Phase 4 dry-run harness ke Telegram cockpit, misalnya:
  /policy <action>
  /phase4 evaluate <action>

Output harus deterministic/no LLM:
  - verdict
  - matched policies
  - approval required
  - blocked operations
  - next safe action

Tetap no runtime enable, no auto-fix, no SmartPOS implementation.
```

## 7. Do Not Do Yet

```txt
- Jangan enable Phase 4 runtime.
- Jangan autonomous action / auto-fix (P-003).
- Jangan Postgre raw MD canonical import.
- Jangan stock final cutover (P-009).
- Jangan mulai C-016/RBAC implementation tanpa PM approval eksplisit.
- Jangan production deploy/migrate/seed.
```

## 8. Entry Point Sesi Berikutnya

```txt
Baca: ACTIVE_STATE.md, HERMES_PROGRESS_MAP.md, PHASE_4_RISK_POLICY_MATRIX_DRAFT.md,
      HANDOFF_2026-06-06_CONTROLLER_SPLIT_PHASE4_DRYRUN.md.
Kondisi: controller split step 5 DONE (~527 lines), Phase 4 dry-run harness PASS,
         Phase 4 runtime tetap NOT_ENABLED.
```
