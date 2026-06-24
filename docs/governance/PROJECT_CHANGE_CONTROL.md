# Project Change Control

Dokumen ini mengatur bagaimana Hermes dan agent harus merespons ketika proyek berubah.

## Core Principle

Proyek boleh berubah. Yang tidak boleh adalah agent mengikuti perubahan secara liar tanpa mencatat evidence, impact, decision, dan phase gate.

Setiap perubahan besar harus melewati:

```txt
Change detected
→ classify change
→ impact review
→ authority check
→ phase impact check
→ decision/update
→ task/risk/audit update
```

## Change Types

| Type | Meaning | Example | Required Action |
|---|---|---|---|
| scope_change | Scope produk berubah | tambah modul billing | PM decision + task/risk update |
| architecture_change | Struktur teknis berubah | monolith ke microservice | PM/Admin decision + architecture review |
| data_change | Sumber/model data berubah | tambah database/entity besar | data governance + audit |
| priority_change | Urutan kerja berubah | launch dipercepat | active state + task ledger update |
| risk_change | Risiko baru muncul | payment bug critical | risk register + approval gate |
| agent_change | Agent/LLM berubah | tambah agent ke-4 | multi-agent registry update |
| phase_change | Hermes naik/turun phase | mulai Telegram/Event Store | phase gate review |
| decision_change | Keputusan final berubah | aturan lama dicabut | final decision supersede/revoke |

## Change Severity

```txt
minor: tidak mengubah phase/scope besar
moderate: mengubah task/risk aktif
major: mengubah architecture/data/agent governance
critical: menyentuh auth/payment/security/production/restricted data
```

## Change Record Format

```txt
Change ID:
Date:
Requested by:
Change type:
Severity:
Summary:
Reason:
Evidence:
Affected docs:
Affected modules:
Affected agents:
Phase impact:
Risk impact:
Decision required:
Approval status:
Next action:
```

## Active Changes

Belum ada perubahan aktif yang disetujui selain bootstrap Phase 0.

## Change Handling Flow

### Step 1 — Detect

Agent harus menandai perubahan jika melihat:

```txt
- task baru bertentangan dengan roadmap
- user mengubah prioritas
- dokumen baru bertentangan dengan final decision
- data baru mengubah pemahaman sistem
- agent baru masuk
- fitur diminta melompati phase
```

### Step 2 — Classify

Gunakan `Change Types` dan `Change Severity`.

### Step 3 — Impact Review

Tanyakan:

```txt
1. Apakah perubahan ini mengubah keputusan final?
2. Apakah perubahan ini mengubah phase Hermes?
3. Apakah perubahan ini menyentuh high-risk area?
4. Apakah data baru perlu klasifikasi?
5. Apakah agent lain perlu diberi ulang brief?
6. Apakah task/risk/audit harus diperbarui?
```

### Step 4 — Authority Check

Jika perubahan bertentangan dengan `FINAL_DECISIONS.md`, agent tidak boleh langsung mengikuti perubahan.

Agent harus:

```txt
1. tandai sebagai DECISION_CONFLICT
2. minta PM/Admin clarification
3. tunggu keputusan baru atau update final decision
```

### Step 5 — Phase Impact Check

Jika perubahan meminta kemampuan phase lebih tinggi:

```txt
Phase 0 meminta Telegram runtime → perlu Phase 1 gate
Phase 1 meminta Event Store → perlu Phase 2 gate
Phase 2 meminta CNS/Risk Brain otomatis → perlu Phase 3/4/5 gate
```

Agent boleh membuat plan, tetapi tidak boleh implement runtime penuh sebelum gate lulus.

## If Project Changes While Agent Is Working

Jika proyek berubah saat agent sedang mengerjakan task:

```txt
1. Pause high-risk action.
2. Catat perubahan sebagai Change Record.
3. Update `ACTIVE_STATE.md` jika prioritas berubah.
4. Update `TASK_LEDGER.md` jika task berubah.
5. Update `RISK_REGISTER.md` jika risiko berubah.
6. Update `FINAL_DECISIONS.md` hanya jika PM/Admin memberi keputusan eksplisit.
7. Re-brief semua agent yang terdampak.
```

## Re-Brief Rule

Agent wajib diberi brief ulang jika:

```txt
- final decision berubah
- active state berubah
- critical module berubah
- risk level berubah
- task owner berubah
- data source besar baru masuk
- phase naik/turun
```

## Phase Regression Rule

Jika proyek berubah besar dan fondasi tidak lagi valid, Hermes boleh turun mode:

```txt
NORMAL → DEGRADED_REVIEW
PHASE_1_READY → PHASE_0_REVIEW
PHASE_2_READY → PHASE_1_REVIEW
```

Turun phase bukan kegagalan. Itu safety mechanism.

## Agent Behavior During Unclear Change

Jika perubahan belum jelas:

```txt
Allowed:
- summarize change
- list impact
- create questions
- create draft plan
- update risk as pending

Forbidden:
- implement assumption
- overwrite final decision
- auto-change architecture
- assign work to other agent as final
```

## Minimum Safe Change Protocol

Untuk setiap perubahan proyek, minimal update:

```txt
1. ACTIVE_STATE.md
2. TASK_LEDGER.md
3. RISK_REGISTER.md
4. AGENT_AUDIT_LEDGER.md
```

Jika perubahan adalah keputusan final, update juga:

```txt
FINAL_DECISIONS.md
```

Jika perubahan menyangkut agent:

```txt
MULTI_AGENT_REGISTRY.md
```

Jika perubahan menyangkut data besar:

```txt
DATA_GOVERNANCE.md
PROJECT_DATA_INTAKE.md
```
