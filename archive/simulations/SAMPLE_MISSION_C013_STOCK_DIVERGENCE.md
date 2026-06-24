# Sample Mission: C-013 Stock Divergence

Dokumen ini adalah contoh mission lengkap untuk demonstrasi Agent Control Layer v0.1. PM hanya perlu bilang: "Hermes, prepare agents for C-013 stock divergence." Hermes menghasilkan briefs, routing, dan escalation triggers otomatis.

## Status

```txt
SAMPLE_MISSION: C-013
TYPE: DEMO / READ-ONLY / PLANNING
NO_AUTONOMOUS_EXECUTION
PHASE_4_RUNTIME: NOT_ENABLED
PURPOSE: Verify Agent Control Layer v0.1 can produce complete mission package
```

## PM Command

```txt
"Hermes, prepare agents for C-013 stock divergence."
```

## Hermes Mission Package Output

### 1. Mission Classification

```txt
Mission ID: C-013
PM Command: "Hermes, prepare agents for C-013 stock divergence."
Risk Level: medium
Phase Gate: Phase 3 baseline PASS
Policy Area: P-009 (Stock cutover = BLOCKED for execution, analysis allowed)
Hermes Classification: plan-only / read-only / analysis
Status: planned → assigned
```

### 2. Worker Assignment

```txt
W-001 → R-PLAN (Planner)
  Scope: Analyze divergence plan, read scopeAssignment.seed.js, produce analysis report
  Forbidden: Modify SmartPOS source, run migration, raw RAG, stock cutover
  Evidence: L0 file refs, L1 SQL read-only check, L4 P-009 policy match

W-002 → R-REV (Reviewer)
  Scope: Verify W-001 evidence completeness, check scope alignment
  Forbidden: Modify source, approve final action, audit own work
  Evidence: L0 file refs, review notes, verdict

W-003 → R-QA (QA)
  Scope: Policy match check (P-001 s/d P-013), risk register check, audit ledger entry
  Forbidden: Modify source, approve final action
  Evidence: Policy checklist, risk match, audit case ID
```

### 3. Work Locks

```txt
L-C013-001: FILE_LOCK → W-001
  Scope: projects/my-monorepo/STOCK_DIVERGENCE_REPORT_PLAN.md
  Duration: until handoff

L-C013-002: FILE_LOCK → W-001
  Scope: projects/my-monorepo/scopeAssignment.seed.js (read-only)
  Duration: until handoff

L-C013-003: AREA_LOCK → W-001 (exclusive write)
  Scope: drafts/C-013-analysis.md
  Duration: until handoff
```

### 4. Allowed Actions

```txt
- Read STOCK_DIVERGENCE_REPORT_PLAN.md
- Read scopeAssignment.seed.js
- Analyze read-only SQL sketch
- Generate draft analysis report (markdown)
- Create follow-up checklist
- Update AGENT_CONTROL_LEDGER (Hermes writes, workers propose)
- Write to AGENT_AUDIT_LEDGER (audit cases)
```

### 5. Forbidden Actions

```txt
- Modify SmartPOS source code (P-012 territory)
- Run stock correction / migration / seed (P-009 BLOCKED)
- Write to Postgre canonical state (P-002 BLOCKED)
- Raw RAG / vector indexing (P-002 BLOCKED)
- Autonomous execution / auto-fix (P-003 BLOCKED)
- Mutate FINAL_DECISIONS.md (P-010 PM ONLY)
- Mutate PHASE_GATE_CHECKLIST.md (P-012 BLOCKED)
- Production deploy/migrate/seed (P-002/P-003 BLOCKED)
```

### 6. Evidence Required

```txt
W-001 (Planner) must provide:
- [ ] L0: File path + line reference for STOCK_DIVERGENCE_REPORT_PLAN.md
- [ ] L0: File path + line reference for scopeAssignment.seed.js
- [ ] L1: SQL sketch verified as read-only (no UPDATE/INSERT/DELETE)
- [ ] L4: P-009 policy match (stock cutover = BLOCKED, analysis = allowed)
- [ ] Analysis report draft with tenant/branch scope documented

W-002 (Reviewer) must provide:
- [ ] L0: File refs verified against actual files
- [ ] Review notes for each evidence item
- [ ] Verdict (PASS / PASS_WITH_FOLLOW_UPS / BLOCKED / FAIL)

W-003 (QA) must provide:
- [ ] Policy checklist (P-001 s/d P-013) for mission scope
- [ ] Risk register match (R-012, R-014)
- [ ] Audit case ID in AGENT_AUDIT_LEDGER.md
- [ ] Verdict (PASS / PASS_WITH_FOLLOW_UPS / BLOCKED / FAIL)
```

### 7. Review Order

```txt
Template: B (Dual Review — Medium Risk)

Chain:
  W-001 (R-PLAN) completes scope → submits handoff H-C013-001
  ↓
  W-002 (R-REV) reviews evidence + scope → verdict
  ↓
  W-003 (R-QA) reviews policy + risk → verdict
  ↓
  Hermes validates both verdicts → final verdict
  ↓
  PM notified

Gate: Both W-002 dan W-003 harus PASS atau PASS_WITH_FOLLOW_UPS.
Jika salah satu BLOCKED/FAIL → mission blocked, PM decides.
```

### 8. PM Escalation Triggers

```txt
Auto-escalate PM if:
- W-001 attempts to modify SmartPOS source code
- W-001 attempts stock cutover / migration (P-009)
- W-001 attempts raw RAG (P-002)
- W-001 attempts autonomous fix (P-003)
- W-001 mutates FINAL_DECISIONS.md (P-010)
- W-001 mutates PHASE_GATE_CHECKLIST.md (P-011/P-012)
- W-001 discovers new critical risk (R-XXX critical)
- W-001 scope drift (touching forbidden area)
- Any worker violates P-001 s/d P-013
```

### 9. Final Handoff Format

```txt
After all reviews PASS / PASS_WITH_FOLLOW_UPS:

Hermes produces final handoff package:
1. Mission summary (1 page)
2. Worker outputs (W-001 analysis, W-002 review, W-003 QA)
3. Evidence bundle (file refs, policy checks, risk notes)
4. Follow-up registry (G-001, G-002 with owners and schedules)
5. PM decision request:
   "Mission C-013 analysis complete. Divergence plan reviewed.
    Follow-ups: PM review report (G-001), frontend stockOnHand plan (G-002).
    Approve to proceed to next step?"
6. Lock release: all L-C013-XXX released
```

## Expected PM Experience

```txt
PM: "Hermes, prepare agents for C-013 stock divergence."

Hermes (seconds later):
"Mission C-013 classified. Risk: medium. Phase gate: Phase 3 PASS.
Workers assigned: W-001 (Planner), W-002 (Reviewer), W-003 (QA).
Briefs generated per AGENT_BRIEF_TEMPLATE.md.
Locks granted per AGENT_CONTROL_LEDGER.md.
Review chain: Dual Review (Template B).
PM escalation triggers: 10 auto-escalate conditions defined.
Expected handoff: analysis + evidence + follow-ups.

PM awaits handoff. No action needed until Hermes notifies.
```

## Validation Checklist

```txt
[ ] PM command parsed correctly
[ ] Mission classified with correct risk level
[ ] Workers assigned from pool with valid roles (no conflict)
[ ] Work locks granted with correct scope
[ ] Allowed/forbidden actions aligned with AGENT_RULES.md
[ ] Evidence requirements cover L0-L4
[ ] Review order uses correct template (B for medium risk)
[ ] PM escalation triggers cover all P-001 s/d P-013
[ ] Final handoff format defined
[ ] No autonomous execution enabled
[ ] PHASE_4_RUNTIME remains NOT_ENABLED
```

## Hermes Verdict

```txt
SAMPLE_MISSION_C013_STOCK_DIVERGENCE_V0_1_COMPLETE
AGENT_CONTROL_LAYER_DEMO_READY
PM_CAN_ISSUE_ONE_COMMAND_AND_GET_FULL_MISSION_PACKAGE
READ_ONLY_PLANNING_MODE
PHASE_4_RUNTIME_NOT_ENABLED
```
