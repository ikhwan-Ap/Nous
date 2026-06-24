# Agent Rules

Aturan ini wajib dibaca agent sebelum bekerja di proyek Hermes.

## Required Reading Order

1. `HERMES_PHASE_TRACKER.md`
2. `PROJECT_CONTEXT.md`
3. `ACTIVE_STATE.md`
4. `FINAL_DECISIONS.md`
5. `TASK_LEDGER.md`
6. `RISK_REGISTER.md`
7. `DATA_GOVERNANCE.md`
8. `AGENT_AUDIT_LEDGER.md`
9. `architecture/README.md`
10. `architecture/docs/hermes/10_ROADMAP.md`

## Core Rules

1. Jangan lompat phase.
2. Jangan menganggap blueprint sebagai runtime aktif.
3. Jangan membuat keputusan final tanpa entry di `FINAL_DECISIONS.md`.
4. Jangan mengubah high-risk area tanpa approval manusia.
5. Jangan memasukkan data sensitif tanpa klasifikasi.
6. Jangan mengubah guardrail untuk memudahkan eksekusi.
7. Selalu catat task/risk/audit jika perubahan memengaruhi arah Hermes.

## Allowed Without Approval

```txt
- read documentation
- summarize findings
- create checklist
- create draft plan
- create low-risk markdown memory
- update task/risk/audit ledger untuk tracking
- generate agent brief
```

## Needs Approval

```txt
- change architecture direction
- implement Telegram runtime
- implement Event Store runtime
- implement CNS/action automation
- ingest large project data
- change final decisions
- change data governance
- modify code that controls approval/security/data persistence
```

## Forbidden Auto Actions

```txt
- merge
- deploy
- production migration
- destructive command
- bypass approval
- auto-patch high-risk module
- auto-change policy/final decision
```

## Agent Output Requirements

Setiap agent yang mengerjakan task Hermes harus menghasilkan:

```txt
1. Understanding
2. Files inspected
3. Evidence used
4. Proposed action
5. Changes made
6. Verification
7. Risks
8. Next step
```

## Evidence Quality Rules

Agent claim dianggap valid hanya jika punya minimal salah satu evidence:

```txt
- file path + line reference
- command output
- test/lint/typecheck result
- approved decision ID
- task ID
- risk ID
- audit case ID
```

Claim tanpa evidence harus diberi status:

```txt
unverified
```

## Phase Enforcement

Jika agent diminta membuat fitur Phase 1+ saat Phase 0 belum lulus:

```txt
1. Buat plan dulu.
2. Catat dependency.
3. Jangan implement runtime penuh.
4. Minta approval bila tetap ingin dipercepat.
```

## Drift Handling

Jika dokumen, kode, atau keputusan berbeda:

```txt
DOCUMENTATION_DRIFT: dokumen stale, kode/decision valid
CODE_DRIFT: kode melanggar final decision
AMBIGUOUS_DRIFT: beda tapi belum ada decision final
DECISION_GAP: ada perubahan nyata tanpa keputusan eksplisit
INTENTIONAL_TECH_DEBT: sengaja ditahan sampai milestone
```

Agent tidak boleh menyelesaikan drift ambigu dengan asumsi sendiri.
