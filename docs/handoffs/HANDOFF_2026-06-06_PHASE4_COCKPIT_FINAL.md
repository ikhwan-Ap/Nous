# HANDOFF — 2026-06-06 — Phase 4 Cockpit + Coverage + Tests (FINAL)

## 1. Konteks Penting

```txt
FOKUS: build Hermes framework (BUKAN menyelesaikan SmartPOS backlog).
Phase 3 COMPLETE.
Phase 4 Policy Matrix APPROVED_WITH_CONDITIONS.
Phase 4 Runtime tetap NOT_ENABLED.
P-002 Raw RAG ACTIVE (108 files, authority filter).
P-003 autonomous action tetap BLOCKED.
```

Mission boundary tetap: `HERMES_MISSION_BOUNDARY.md`. C-013/C-014/C-015 CLOSED sebagai evidence. C-016 NOT STARTED, butuh aktivasi PM eksplisit.

## 2. Yang Dikerjakan Sesi Ini

### A. Phase 4 cockpit (Telegram) — DONE
Deterministic, no LLM. Semua read-only, tidak ada eksekusi.

| Command | Fungsi |
|---|---|
| `/policy <action>` | evaluasi verdict (BLOCKED / NEEDS_PM_APPROVAL / PASS_READ_ONLY) + matched policies + approval |
| `/policy sources <action>` | citations + source docs per matched policy |
| `/policy plan <action>` | step plan PM (no execution) |
| `/policy export <action>` | sama seperti eval + tulis report JSON |
| `/phase4 <action>` | alias `/policy` |
| `/coverage` | laporan brief / clean summary / RAG anchor per domain |

Modul: `lib/policy-matrix.ts` (evaluatePolicy + formatPolicyAnswer/Sources/Plan), `lib/policy-audit.ts` (writePolicyAudit), `lib/coverage.ts` (knowledgeCoverage).

### B. RAG curated-first — DONE (sesi sebelumnya, sudah ke-push)
`/rag <topic>` sekarang utamakan clean summary + business flow brief sebagai anchor untuk semua domain (bukan cuma stock). Header punya label `Knowledge: curated + raw` vs `raw tracking notes`.

### C. Test framework minimal — DONE
`npm test` via `node:test` + tsx (tanpa dependency baru). 21 tests PASS:
- `lib/__tests__/policy-matrix.test.ts`
- `lib/__tests__/action-gate.test.ts`
- `lib/__tests__/intent.test.ts`

### Docs
- `/help` (di `lib/intent.ts`) sudah mencantumkan `/policy*` dan `/coverage`.
- `ACTIVE_STATE.md` + `HERMES_PROGRESS_MAP.md` diupdate.

## 3. Status Verifikasi

```txt
npm.cmd run typecheck: PASS
npm.cmd test: PASS (21 tests)
npm.cmd run phase4:runtime:dry-run: PASS (7 cases, runtime NOT_ENABLED)
npm.cmd run assistant:dry -- "policy sources enable phase 4 runtime": BLOCKED (benar)
npm.cmd run assistant:dry -- "policy plan stock final cutover": BLOCKED step plan (benar)
npm.cmd run assistant:dry -- "policy export read-only audit rbac": PASS_READ_ONLY + export
npm.cmd run assistant:dry -- "coverage": 10/10 brief+summary+anchor, gaps none
npm.cmd run assistant:dry -- "validate all": PASS
```

## 4. Output File Baru

| File | Isi |
|---|---|
| `projects/my-monorepo/phase4_runtime_dry_run_report.json` | report harness dry-run |
| `projects/my-monorepo/phase4_policy_eval_latest.json` | report dari `/policy export` (latest only) |

## 5. Fakta Teknis

- `/policy` parser: `policy [sources|plan|export] <action>`; default mode = eval.
- `/coverage` berbasis file lokal (brief + clean summary + rag anchor). CONFLICT_MATRIX ada di sibling `../my-monorepo`, tidak dicek di coverage.
- `evaluatePolicy` murni string-based (regex intent + 13 policy triggers). Tidak ada DB / LLM.
- `npm test` glob: `architecture/scripts/hermes/lib/__tests__/*.test.ts`.

## 6. Jangan Diundo

```txt
- Jangan ubah /policy menjadi executor.
- Jangan enable Phase 4 runtime tanpa PM command eksplisit.
- Jangan hapus lib/policy-matrix.ts / lib/coverage.ts / lib/policy-audit.ts dari typecheck list.
- Jangan re-add Telegraf.
- Jangan reintroduce gate/intent/reports/action-gate ke telegram-assistant.ts.
```

## 7. Commits (origin/main)

```txt
25ecfc3 feat: add phase4 policy cockpit and coverage
070dab8 test: add minimal node:test suite for policy/intent/action-gate
<commit berikutnya> feat: policy cockpit sources/plan/export + help + docs
```

## 8. Next Step (opsional, low priority)

```txt
- Policy eval history (append, bukan latest-only).
- Coverage detail per source file.
- Tambah test untuk reports/raw-rag jika risiko behavior naik.
Tidak ada yang mendesak. Hermes framework stabil di titik ini.
```

## 9. Do Not Do Yet

```txt
- Jangan enable Phase 4 runtime.
- Jangan autonomous action / auto-fix (P-003).
- Jangan Postgre raw MD canonical import.
- Jangan stock final cutover (P-009).
- Jangan mulai C-016 / RBAC implementation tanpa PM approval.
- Jangan production deploy/migrate/seed.
```

## 10. Entry Point Sesi Berikutnya

```txt
Baca: ACTIVE_STATE.md, HERMES_PROGRESS_MAP.md, HANDOFF_2026-06-06_PHASE4_COCKPIT_FINAL.md.
Kondisi: Phase 4 cockpit + coverage + minimal tests DONE, semua PASS,
         Phase 4 runtime tetap NOT_ENABLED.
Coba: /policy, /policy sources, /policy plan, /policy export, /coverage, npm test.
```
