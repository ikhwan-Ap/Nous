# Agent-1 Planning Handoff

```txt
From: Agent-1 (Architect/Planner)
To: Agent-2 (Executor/Programmer)
Hermes Task ID: T-076
```

## Scope

Buat **draft Phase 4 Risk Policy Matrix** berdasarkan evidence baseline Phase 3A+3B+3C. Output: satu file markdown baru `hermes/PHASE_4_RISK_POLICY_MATRIX_DRAFT.md`.

## Forbidden

- Jangan ubah `FINAL_DECISIONS.md`, `ACTIVE_STATE.md`, `PHASE_GATE_CHECKLIST.md`
- Jangan buka raw RAG
- Jangan autonomous action
- Jangan modifikasi SmartPOS source code
- Jangan deploy, migrate, seed

## Evidence Attached

- RISK_REGISTER.md (R-001 s/d R-014)
- PHASE_3A_AUDIT_GATE_PATTERN.md (evidence ladder, gate verdicts)
- PHASE_3B_BUSINESS_CONTROL_SURFACE_AUDIT.md (23/23 PASS)
- PHASE_3C_ENTITLEMENT_NOTIFICATION_AUDIT.md (11/11 PASS)
- PHASE_GATE_CHECKLIST.md (Phase 0-3C gates)
- HERMES_DASHBOARD.md (task/risk/agent status)

## Proposed Plan

1. Baca semua evidence sources.
2. Ekstrak risiko dari Phase 3A/3B/3C yang menjadi dasar policy.
3. Map setiap risiko ke area SmartPOS yang relevan.
4. Tentukan pre-condition gate sebelum area disentuh.
5. Tentukan approval requirement per area.
6. Tulis output ke `PHASE_4_RISK_POLICY_MATRIX_DRAFT.md`.

## Verification Criteria

- [ ] File `PHASE_4_RISK_POLICY_MATRIX_DRAFT.md` exists dan readable.
- [ ] Minimal 8 policy entries yang mencakup area dari 3A+3B+3C.
- [ ] Setiap entry punya: risk area, precondition, approval level, evidence required.
- [ ] Tidak ada klaim "auto-approve" atau "auto-fix" tanpa PM.
- [ ] Konsisten dengan RISK_REGISTER.md dan PHASE_GATE_CHECKLIST.md.

## Stop Conditions

- If evidence missing from any Phase 3 source → STOP, escalate.
- If policy contradicts FINAL_DECISIONS.md → STOP, escalate.
- If policy enables autonomous action tanpa approval → STOP, self-correct.
