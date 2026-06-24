# Trial Reset Guide — my-monorepo

Panduan ini menjelaskan cara mengedit, mengosongkan, atau menghapus data trial Hermes untuk `my-monorepo`.

## Important

Trial ini hanya berada di:

```txt
hermes/projects/my-monorepo/
```

Trial ini tidak mengubah:

```txt
my-monorepo/
my-monorepo/md_mapping/
source code app
PostgreSQL
RAG index
```

## Trial Files

Saat ini file trial adalah:

```txt
HERMES_TRIAL_REPORT.md
PROJECT_CONTEXT.md
ACTIVE_STATE.md
RISK_REGISTER.md
BULK_MD_TRIAL_STATUS.md
PHASE_GATE_CHECK.md
TRIAL_RESET_GUIDE.md
```

## Option A — Edit Trial

Pakai jika hasil trial cukup bagus tapi perlu koreksi.

Yang boleh diedit:

```txt
PROJECT_CONTEXT.md
ACTIVE_STATE.md
RISK_REGISTER.md
HERMES_TRIAL_REPORT.md
BULK_MD_TRIAL_STATUS.md
PHASE_GATE_CHECK.md
```

Contoh instruksi ke agent:

```txt
Edit trial my-monorepo: ubah active state agar fokus ke stabilization, bukan full platform. Jangan sentuh my-monorepo asli.
```

## Option B — Reset Isi Trial Jadi Kosong

Pakai jika ingin mempertahankan folder, tapi menghapus hasil trial.

Reset berarti isi file diganti menjadi placeholder kosong.

Setelah reset, status menjadi:

```txt
TRIAL_EMPTY
```

Contoh instruksi:

```txt
Reset isi trial my-monorepo menjadi kosong, tapi jangan hapus folder dan jangan sentuh my-monorepo asli.
```

## Option C — Delete Trial Folder

Pakai jika ingin menghapus semua hasil trial.

Yang dihapus:

```txt
hermes/projects/my-monorepo/
```

Yang tidak dihapus:

```txt
my-monorepo/
my-monorepo/md_mapping/
```

Contoh instruksi:

```txt
Hapus trial Hermes untuk my-monorepo saja. Jangan hapus project my-monorepo asli.
```

## Option D — Re-run Trial

Pakai jika mapping sudah diperbarui.

Flow:

```txt
1. Hapus atau reset trial lama.
2. Baca ulang md_mapping.
3. Buat ulang HERMES_TRIAL_REPORT.md.
4. Buat ulang PROJECT_CONTEXT.md.
5. Buat ulang ACTIVE_STATE.md.
6. Buat ulang RISK_REGISTER.md.
7. Buat ulang PHASE_GATE_CHECK.md.
```

## Safety Rule

Sebelum delete/reset, agent wajib memastikan path target adalah:

```txt
D:/App/laragon/www/JS-Project/hermes/projects/my-monorepo
```

Bukan:

```txt
D:/App/laragon/www/JS-Project/my-monorepo
```

## Current Reset Status

```txt
RESET_AVAILABLE
```
