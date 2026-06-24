# Project Context

## Project Identity

| Field | Value |
|---|---|
| Project name | Hermes |
| Purpose | Project Operating System untuk mengatur agent, project memory, risiko, keputusan, approval, dan action planning |
| Current phase | Phase 0 — Markdown Hermes |
| Architecture source | `architecture/` |
| Operational source of truth | Root markdown memory files |

## Current Goal

Membuat Hermes berjalan secara bertahap dan aman:

```txt
Phase 0: Markdown memory aktif
Phase 1: Telegram controller
Phase 2: Event Store + Canonical State
Phase 3+: Analyzer, Risk Brain, CNS, Action Queue
```

## Scope Saat Ini

Boleh:

- membuat dan merapikan project memory;
- mencatat keputusan final;
- mencatat task dan risiko;
- membuat agent rules;
- membuat audit ledger untuk mengecek benar/salah output agent;
- membuat data governance untuk proyek besar.

Belum boleh:

- auto-modify project besar tanpa approval;
- auto-approve high-risk action;
- menganggap Telegram/Event Store/CNS sudah aktif sebelum gate lulus;
- membuat keputusan final tanpa entry di `FINAL_DECISIONS.md`.

## Critical Concepts

- Dokumen adalah evidence, bukan kebenaran mutlak.
- Kode aktual adalah behavior, tapi tetap harus tunduk pada keputusan final.
- Keputusan PM/Admin terbaru adalah authority tertinggi.
- Agent hanya boleh bekerja dari brief yang jelas.
- Semua high-risk action wajib approval manusia.

## Related Documents

| Document | Role |
|---|---|
| `HERMES_PHASE_TRACKER.md` | Acuan phase dan gate |
| `ACTIVE_STATE.md` | Kondisi aktif saat ini |
| `FINAL_DECISIONS.md` | Keputusan final |
| `TASK_LEDGER.md` | Task berjalan dan riwayat |
| `RISK_REGISTER.md` | Risiko aktif |
| `AGENT_RULES.md` | Aturan kerja agent |
| `AGENT_AUDIT_LEDGER.md` | Pemeriksaan benar/salah output agent |
| `DATA_GOVERNANCE.md` | Aturan pengelolaan data proyek besar |
