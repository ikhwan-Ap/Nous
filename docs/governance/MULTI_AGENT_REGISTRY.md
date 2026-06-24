# Multi-Agent Registry — Agent Pool / N-Agent Conductor v0.2

## Status

```txt
AGENT_POOL_MODE: ACTIVE
DEFAULT_FORMATION: 3-agent (Planner + Reviewer + QA)
N_AGENT_SUPPORT: ARCHITECTURALLY_ALLOWED
AUTONOMOUS_EXECUTION: BLOCKED
HIGH_RISK_ACTION: PM_APPROVAL_REQUIRED
AUTHORITY: DEC-005 (Agent Pool Conductor)
```

## How It Works (Simplified)

```txt
PM: "Hermes, audit RBAC"
Hermes auto:
  1. Classify mission (risk, phase gate, policy area)
  2. Assign: Planner → Reviewer → QA (sequential)
  3. Planner executes directly (no "you are W-001" prompt needed)
  4. Reviewer checks evidence
  5. QA validates policy compliance
  6. Hermes presents final package to PM

PM never sees agent IDs. PM sees only function roles.
```

## Role Catalog (Who Does What)

| Role | Function | Auto-Assigned? | Konflik |
|---|---|---|---|
| **Planner** | Analisis, dekomposisi misi, hasilkan laporan + handoff | Ya — primary default | Tidak boleh jadi Reviewer misi yang sama |
| **Reviewer** | Verifikasi evidence, cek scope alignment, return verdict | Ya — otomatis aktif setelah Planner selesai | Tidak boleh review kerja sendiri |
| **QA** | Policy cross-check P-001 s/d P-013, risk register match, audit case | Ya — otomatis low/medium/high risk | Tidak boleh QA kerja sendiri |
| **Risk** | Final risk assessment untuk misi high/critical | Opsional — auto untuk high/critical | Independen dari Planner/Reviewer/QA |
| **Docs** | Generate readable summaries, briefs, dokumentasi | Opsional — on-demand | Independen |

## Auto-Assignment Rules

```txt
1. PM command masuk → Hermes klasifikasi misi (risk level, domain, policy area)
2. Hermes select agent berdasarkan risk:
   - Low risk: Planner → Reviewer (2 agents)
   - Medium risk: Planner → Reviewer → QA (3 agents)
   - High risk: Planner → Reviewer → QA → Risk (4 agents)
   - Critical: Planner → Reviewer → QA → Risk → PM mandatory (5 stage)
3. Setiap agent bekerja SEQUENTIAL (tidak paralel)
4. Lock per stage mencegah collision
5. Tidak ada agent identity prefix (W-001/W-002) — hanya role name
```

## Agent → Role Mapping (Internal Only)

PM tidak perlu tahu ini. Internal Hermes mapping:

| Agent (internal) | Default Role | Multi-Capable? |
|---|---|---|
| opencode | Planner/Exec/Review semua | Ya |
| Auditor/Summarizer LLM | Reviewer/QA | Jika diperlukan |
| Architect/Data Steward LLM | Architect/Risk | Jika high/critical |
| Telegram Assistant | PM Cockpit | Routing commands |

Multiple LLM backend opsional. Default: opencode handles all roles sequentially.

## Work Locks

| Lock | Scope | Dilepas Saat |
|---|---|---|
| FILE_LOCK | File spesifik | Agent selesai stage |
| AREA_LOCK | Direktori/modul | Agent selesai atau PM release |
| LEDGER_LOCK | TASK_LEDGER.md, FINAL_DECISIONS.md | Hermes exclusive |
| MISSION_LOCK | Seluruh misi | Setelah final verdict |

## Authority Order

```txt
1. PM/Admin decision terbaru
2. FINAL_DECISIONS.md (DEC-001 s/d DEC-006)
3. PHASE_4_RISK_POLICY_MATRIX_DRAFT.md (P-001 s/d P-013)
4. PHASE_GATE_CHECKLIST.md
5. Approved task + verified evidence
6. Canonical state (Phase 2C)
7. Verified agent audit
8. Unverified agent output
```

## Capability vs Permission

| Action | Allowed | Requires PM | Blocked |
|---|---|---|---|
| Read governance docs | ✅ | | |
| Write draft/brief/analysis | ✅ | | |
| Update task status | ✅ | | |
| Modify SmartPOS source | | ✅ | |
| Modify FINAL_DECISIONS.md | | ✅ | |
| Raw RAG (with authority filter) | ✅ (DEC-006) | | |
| Autonomous action/auto-fix | | | ❌ P-003 |
| Stock cutover | | | ❌ P-009 |
| Production deploy | | | ❌ |

## Hermes Verdict

```txt
AGENT_POOL_REGISTRY_V0_2_SIMPLIFIED
PM_SEES_ROLE_NAMES_NOT_AGENT_IDS
AUTO_ASSIGN_BY_RISK_LEVEL
NO_AUTONOMOUS_EXECUTION
PHASE_4_RUNTIME_NOT_ENABLED
```
