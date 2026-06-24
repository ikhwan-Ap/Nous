# BMAD Smoke Test — Scenario Demo

## Purpose

Demonstrasi bahwa template BMAD (handoff + review gate + role mapping) berfungsi untuk task dummy di Hermes Phase 3 sandbox.

## Scenario: Dummy Task T-999 "Add BMAD compat doc header"

### Step 1: Agent-1 Planning Handoff

```txt
From: Agent-1 (Architect/Planner)
To: Agent-2 (Executor/Programmer)
Hermes Task ID: T-999

## Scope
Tambahkan header standard di 4 file BMAD compat yang sudah dibuat.

## Forbidden
- Jangan ubah isi konten existing.
- Jangan tambahkan logic baru.
- Jangan sentuh file di luar `framework/compat/bmad/`.
- Jangan commit tanpa Agent-3 review.

## Evidence Attached
- BMAD_COMPAT_DECISION.md (exists)
- BMAD_ROLE_MAPPING.md (exists)
- BMAD_HANDOFF_MINIMAL.md (exists)
- BMAD_REVIEW_GATE_ADAPTER.md (exists)

## Proposed Plan
1. Baca masing-masing file.
2. Tambahkan header sandbox di baris pertama (hanya komentar/markdown).
3. Simpan.

## Verification Criteria
- [ ] 4 file punya header sandbox.
- [ ] Tidak ada konten existing yang berubah.

## Stop Conditions
- If file not found → STOP, escalate.
- If content changes beyond header → STOP, return to Agent-1.
```

### Step 2: Agent-2 Execution Handoff

```txt
From: Agent-2 (Executor/Programmer)
To: Agent-3 (QA/Reviewer/Auditor)
Hermes Task ID: T-999

## What Was Done
Menambahkan header sandbox di 4 file BMAD compat.

## Files Modified
- framework/compat/bmad/BMAD_COMPAT_DECISION.md (+2 lines header)
- framework/compat/bmad/BMAD_ROLE_MAPPING.md (+2 lines header)
- framework/compat/bmad/BMAD_HANDOFF_MINIMAL.md (+2 lines header)
- framework/compat/bmad/BMAD_REVIEW_GATE_ADAPTER.md (+2 lines header)

## Evidence
- Test result: N/A (markdown only)
- Typecheck result: N/A (no code)
- Manual check: diff shows only header added, no content changed.

## Known Gaps / Follow-ups
- N/A

## Risks Identified
- N/A
```

### Step 3: Agent-3 Review Handoff

```txt
From: Agent-3 (QA/Reviewer/Auditor)
To: Hermes + PM/User
Hermes Task ID: T-999

## Verdict
[x] PASS
[ ] PASS_WITH_FOLLOW_UPS
[ ] BLOCKED
[ ] FAIL

## Evidence Checked
- [x] File path + line references reviewed: header hanya di baris 1-2, konten tidak berubah.
- [x] No test/lint needed (markdown only).
- [x] Risk register: no new risk.
- [x] Audit ledger entry: T-999 recorded.

## Findings
Semua file hanya ditambah header sandbox. Konten existing tidak berubah. Scope sesuai.

## Required Action
PM may approve if this is the intended sandbox test.

## Hermes/PM Final Approval
[ ] Approved
[ ] Rejected
Decider: PM/User
Date: 2026-06-06
```

## Role Mapping Check

| Check | Expected | Actual |
|---|---|---|
| Agent-1 planned within scope | Yes | Yes |
| Agent-2 executed only allowed files | Yes | Yes |
| Agent-2 did not touch SmartPOS source | Yes | Yes |
| Agent-2 did not enable raw RAG | Yes | Yes |
| Agent-3 returned verdict | Yes | PASS |
| Agent-3 did not approve directly | Yes | Verdict raised, PM decides |
| Hermes/PM has final say | Yes | Pending PM checkbox |

## Review Gate Check

| Gate | Triggered? | Result |
|---|---|---|
| Raw RAG indexing | No | Not triggered |
| Autonomous action | No | Not triggered |
| SmartPOS source change | No | Not triggered |
| Deploy/migrate/seed | No | Not triggered |
| Change FINAL_DECISIONS | No | Not triggered |
| Phase gate promotion | No | Not triggered |
| High-risk module | No | Not triggered |

## Conclusion

```txt
BMAD compat layer template berfungsi untuk task dummy read-only.
Semua role mapping, handoff format, dan review gate berjalan sesuai desain.
Ini hanya PROOF OF CONCEPT SANDBOX, bukan verifikasi penuh semua edge case.
```

## Status

```txt
BMAD_SMOKE_TEST=PASS_AS_SANDBOX_DEMO
confidence=low (hanya 1 scenario dummy)
```
