# Phase 4 Risk Policy Matrix — APPROVED WITH CONDITIONS

## Status

```txt
PHASE_4_RISK_POLICY_MATRIX: APPROVED_WITH_CONDITIONS
PM_APPROVAL_DATE: 2026-06-06
PHASE_4_RUNTIME: NOT_ENABLED
PHASE_4_DEFINITION: Read-only Risk Brain + Policy Evaluation Engine only (not autonomous)
AUTO_FIX: BLOCKED
RAW_RAG: BLOCKED
POSTGRES_RAW_CANONICAL: BLOCKED
PRODUCTION_DEPLOY: BLOCKED
PRODUCTION_MIGRATE: BLOCKED
PRODUCTION_SEED: BLOCKED
STOCK_FINAL_CUTOVER: BLOCKED
```

## Purpose

Matrix ini mendefinisikan kebijakan risiko **Phase 4 (Read-only Risk Brain + Policy Evaluation Engine)**.  
Phase 4 **TIDAK** mengaktifkan Action Brain, autonomous execution, raw RAG, Postgre raw canonical import, production deploy/migrate/seed, atau stock final cutover.  
Semua high-risk action tetap di bawah PM approval.

## Source Evidence

| Source | Relevance |
|---|---|
| `RISK_REGISTER.md` (R-001 s/d R-014) | 14 risiko teridentifikasi, 4 critical |
| `PHASE_3A_AUDIT_GATE_PATTERN.md` | Evidence ladder L0-L5, verdict PASS/PASS_WITH_FOLLOW_UPS/CONDITIONAL_PASS/FAIL/BLOCKED |
| `PHASE_3B_BUSINESS_CONTROL_SURFACE_AUDIT.md` | 23/23 PASS — tenant/branch/RBAC proven (sample) |
| `PHASE_3C_ENTITLEMENT_NOTIFICATION_AUDIT.md` | 11/11 PASS — subscription/entitlement proven (sample) |
| `PHASE_GATE_CHECKLIST.md` | Phase 0-3C gate definitions |
| `AGENT_RULES.md` | Allowed/forbidden/approval rules |
| `DATA_GOVERNANCE.md` | Bulk MD ingestion protocol, data classification |
| `FINAL_DECISIONS.md` | DEC-001 s/d DEC-004 (phase bertahap, markdown memory, high-risk approval, development-mode) |

## Policy Matrix

| ID | Risk Area | Risk Level | Evidence Baseline | Pre-Condition Gate | Required Evidence Ladder | Approval Level |
|---|---|---|---|---|---|---|
| P-001 | **Bulk MD metadata/safety ingestion only (Batch A-C)** | critical | 3A safety scan, T-016 batch 1000 metadata, SAFETY_SCAN_REPORT.md | `DATA_GOVERNANCE.md` ingestion protocol Batch A (inventory) + Batch B (safety) lulus | L3 minimum (scan result + metadata) | PM |
| P-002 | **Raw content indexing / vector RAG / Postgre raw import** | critical | R-009, R-010, 633 restricted files in T-016 | Batch C (authority extraction) + Batch D (clustering) lulus + PM written approval | L4 (runtime API sample per cluster + clean summary) | PM (APPROVED 2026-06-06 — DEC-006, with authority filter conditions) |
| P-003 | **Autonomous action / auto-fix** | critical | R-013, PHASE_3A_AUDIT_GATE_PATTERN.md | Autonomous read-only loop PASS minimal 5 skenario | L4 (runtime API sample + 3A pattern) | PM (no auto-fix without approval) |
| P-004 | **Tenant / branch context change** | critical | R-014, 3B 23/23 PASS | 3B regression run lulus (tenant/branch/RBAC) | L4 (runtime API sample) | PM |
| P-005 | **RBAC / permission / scope change** | high | 3B cashier isolation + cross-branch reject | 3B regression + scopeAssignment.seed.js review | L3 (typecheck + test) | PM |
| P-006 | **Topbar / selector / UI control surface** | critical | R-014, 3B branch scope checks | Visual smoke PASS (SMK-006 s/d SMK-010) | L5 (visual smoke) | PM |
| P-007 | **Subscription / plan / entitlement change** | high | 3C my-status + quota checks | 3C regression + subscription seed update | L3 (typecheck + test) | PM (platform change) |
| P-008 | **Notification log access change** | **high** | 3C notification platform isolation + PII/customer/cross-tenant payload risk | Notification route kind = platform tetap + data classification required | L4 (runtime sample + PII audit) | PM |
| P-009 | **Stock cutover / final migration** | high | R-012, DRY_RUN_STOCK_AUDIT.md | Divergence report + reader audit | L4 (runtime sample + report) | PM |
| P-010 | **Final Decisions mutation** | critical | DEC-001 s/d DEC-004, AGENT_RULES.md | Agent tidak boleh mutate | N/A (blocked by default) | PM only |
| P-011 | **Phase gate promotion** | high | PHASE_GATE_CHECKLIST.md | Semua critical item = 2, total score > 85% | L4 (evidence attached per gate) | PM |
| P-012 | **Hermes core governance file mutation** | critical | AGENT_RULES.md | Agent forbidden by default | N/A (blocked by default) | PM only |
| P-013 | **Autonomous regression sandbox rule** | high | 3A read-only loop, 3B regression, R-013 | Read-only / local / test database only | L3 (typecheck + test PASS) | PM (sandbox-only rule, no production) |

## Approval Level Reference

| Level | Meaning | Who |
|---|---|---|
| PM | Wajib approval tertulis dari PM/User | PM/User |
| PM (platform change) | Wajib approval superadmin-level | PM/User |
| PM (no auto-fix) | Agent boleh test read-only, auto-fix tetap blocked | PM/User + Hermes guard |
| PM only | Hanya PM yang boleh mutate | PM/User (exclusive) |
| N/A (blocked by default) | Agent tidak diizinkan sama sekali | Hermes governance |

## Risk Mapping to SmartPOS Modules

| SmartPOS Module | Related Policies | Risk Level |
|---|---|---|
| Tenant / Branch / Scope | P-004, P-005 | critical |
| RBAC / Permission | P-005 | high |
| Topbar / Selector / Module Gate | P-006 | critical |
| Subscription / Plan / AddOn | P-007 | high |
| Notification | P-008 | high |
| Stock / Inventory | P-009 | high |
| Bulk MD / RAG / Knowledge | P-001, P-002 | critical |
| Hermes Core Governance | P-010, P-011, P-012 | critical |

## Transition Conditions (Phase 3 → Phase 4)

```txt
1. PM approves this matrix with written approval in FINAL_DECISIONS.md.
2. Minimal PASS_WITH_FOLLOW_UPS on 8 of 13 policy areas.
3. Visual/cache smoke (P-006) boleh deferred, tapi tercatat.
4. Autonomous loop (P-003) tetap read-only, stop-on-fail.
5. Autonomous regression (P-013) tetap sandbox: local/test DB only.
6. Raw RAG (P-001, P-002) tetap blocked.
7. Stock cutover (P-009) tetap blocked.
8. PHASE_4_RUNTIME tetap NOT_ENABLED sebelum PM tekan enable.
```

## What Phase 4 Enables (If Approved)

```txt
1. Autonomously run Phase 3B/3C regression saat ada perubahan di tenant/branch/RBAC/entitlement.
2. Autonomously scan bulk MD untuk authority/safety (Batch A-C) tanpa canonicalization.
3. Membuat gap/drift report antara actual code state vs FINAL_DECISIONS.
4. Merekomendasi action plan untuk PM, TANPA auto-execute.
5. Merekam evidence di AGENT_AUDIT_LEDGER.md untuk setiap policy violation.
```

## Autonomous Regression Sandbox Rule (P-013)

```txt
1. All autonomous regression tests run READ-ONLY.
2. Run against LOCAL / TEST database only.
3. NO production DB connection.
4. NO production seed / migration.
5. NO write to app state.
6. STOP on any failure or ambiguity.
7. Report to AGENT_AUDIT_LEDGER.md and escalate to PM.
```

## What Phase 4 Blocks (Even If Approved)

```txt
1. Auto-fix code tanpa PM approval.
2. Raw content indexing / vector RAG.
3. Postgre raw canonical import.
4. Stock final cutover.
5. Mutation FINAL_DECISIONS.md.
6. Bypass phase gate.
7. Deploy / migrate / seed production.
8. P-013 sandbox rule violation (test DB only).
```
