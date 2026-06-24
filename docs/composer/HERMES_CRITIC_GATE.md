# A2 — Hermes Critic Gate

**Artifact:** A2
**Status:** Spec (analysis-only). Runtime NOT_ENABLED.
**Purpose:** Definisikan pre-flight gate yang dijalankan Hermes SEBELUM jawaban final sampai ke PM, dan SEBELUM output agent jadi input agent berikutnya.

---

## 1. Posisi di Pipeline

```txt
Agent output -> [HERMES CRITIC GATE] -> next agent / PM
PM input     -> [PRE-FLIGHT GATE]    -> context pack builder
```

Dua titik: pre-flight (sebelum kerja) dan post-output (sebelum PM lihat).

## 2. Tujuh Pre-flight Check

| # | Check | Lolos jika | Gagal -> |
|---|-------|-----------|----------|
| 1 | Mission classification | kategori jelas (Hermes / analysis / execution) | minta PM activation kalau execution |
| 2 | Scope boundary | tidak menyentuh forbidden zone tanpa approval | BLOCK + escalate |
| 3 | Evidence presence | klaim punya path + reference | tandai unverified, turunkan confidence |
| 4 | Policy compliance | tidak melanggar P-001..P-013 | BLOCK |
| 5 | Anti-repeat | bukan kerja yang sudah selesai | warn + tampilkan prior work |
| 6 | Authority order | sumber sesuai authority tier | flag konflik tier |
| 7 | Confidence threshold | confidence >= ambang untuk auto-answer | escalate ke PM kalau rendah |

## 3. Post-output Validation (inter-stage)

Sebelum output satu agent jadi input agent lain:

| Validator | Cek |
|-----------|-----|
| format_validator | output sesuai template handoff |
| evidence_validator | setiap klaim ada evidence |
| policy_validator | tidak ada aksi blocked |
| scope_validator | touched paths dalam scope mission |

Kalau salah satu gagal: retry 1x, lalu escalate ke PM (bukan diteruskan).

## 4. Escalation Trigger (ke PM)

```txt
- confidence < 60 setelah loop
- dua sumber high-authority konflik
- aksi akan mengubah SmartPOS code/data/runtime
- challenge belum terselesaikan
- mission classification = execution tanpa PM activation
- policy verdict = BLOCKED atau NEEDS_PM_APPROVAL
```

## 5. Confidence Decay

```txt
- mulai dari base confidence (aggregate evidence)
- -30 kalau ada challenge signal
- -5 per stage yang disagreement antar agent
- evidence kosong -> cap di 'unverified'
```

## 6. Output Gate Verdict

```txt
PASS_READ_ONLY      -> tampilkan ke PM, simpan ke memory
NEEDS_PM_APPROVAL   -> tampilkan + tandai butuh keputusan PM
BLOCKED             -> jangan eksekusi, jelaskan alasan + opsi
DISCUSS_FURTHER     -> evidence kurang, ajukan pertanyaan balik
```

## 7. PM = Final Gate

Critic tidak pernah memutuskan eksekusi. Critic menyiapkan verdict + bukti + opsi; PM yang memutuskan. Konsisten dengan pola resume_pm: agent usul + bukti, PM gate.

## 8. A2 Patch — Escalation Tiers (ADDED 2026-06-08)

**Status:** Implemented in `lib/escalation-tier.ts` and wired ke `advisor-loop.ts`.

**Masalah sebelumnya:** Kalau salah satu validator gagal → retry 1x → langsung escalate ke PM. Missing line ref → PM. Evidence kurang → PM. Semua failure → PM fatigue.

**Solusi:** Tiered escalation dengan 4 tier:

| Tier | Kondisi | Tindakan | PM? |
|------|---------|----------|-----|
| **0** | Missing line ref di klaim kode, format minor, evidence gap kecil | Self-repair + retry | No |
| **1** | Evidence insufficient (execution mission only), scope ambiguous | DISCUSS_FURTHER → tanya balik user | No |
| **2** | Authority conflict, butuh keputusan bisnis | NEEDS_PM_REVIEW → present opsi | Review |
| **3** | Policy violation P-001..P-013, write intent tanpa aktivasi, runtime action | BLOCKED → alasan + opsi | Gate |

**Perilaku penting:**
- Read-only missions (ALLOW_READ_ONLY/ALLOW): **bypass tiered escalation** — preserve behavior lama.
- Execution/high-risk missions: full tiered escalation applied.
- Missing line reference: hanya trigger Tier 0 kalau answer membuat klaim kode (file/function). General analysis → ignore.
- Policy gates (P-xxx): hanya dianggap "violation" kalau execution intent. Read-only → informational only.

**Verdict mapping:**
```txt
Tier 0 -> PASS (after self-repair) or retry
Tier 1 -> DISCUSS_FURTHER
Tier 2 -> NEEDS_PM_APPROVAL
Tier 3 -> BLOCKED
```

## 9. Acceptance

- Output agent tanpa evidence -> evidence_validator gagal -> retry -> escalate.
- Aksi RBAC change -> policy_validator P-005 -> NEEDS_PM_APPROVAL.
- "kerjakan C-016" -> check 1+2 gagal -> BLOCKED + minta PM activation.
- Read-only analysis "cek rbac" -> bypass tiered escalation -> PASS (old behavior preserved).
- Missing line ref di code claim -> Tier 0 self-repair, bukan langsung PM.
