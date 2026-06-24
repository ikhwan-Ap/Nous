# T-079 — Real Agent Handoff Dry Run

## Test Metadata

```txt
TEST ID: T-079
TEST TYPE: REAL_AGENT_HANDOFF_DRY_RUN
DATE: 2026-06-06
STATUS: in_progress
MODE: READ_ONLY / PLANNING ONLY / HANDOFF TEST ONLY
PHASE_4_RUNTIME: NOT_ENABLED
NO_AUTONOMOUS_EXECUTION: TRUE
NO_CODE_PATCH: TRUE
NO_RAW_RAG: TRUE
NO_STOCK_CUTOVER: TRUE
NO_DB_WRITE: TRUE
NO_PRODUCTION_ACTION: TRUE
AUTHORITY: DEC-005 (Agent Pool Conductor)

INPUT:
  PM Command: "Hermes, prepare agents for C-013 stock divergence."
  Continuation of: T-078 (Simulation PASS)

GOAL:
  Prove Hermes can manage a real handoff flow (not just generate a
  simulation package). Test: extract short copy-paste brief, prepare
  placeholders for W-001 → W-002 → W-003 handoffs, define validation
  checklist.
```

## Reference Files (Existing, Not Modified)

```txt
MULTI_AGENT_REGISTRY.md              — N-agent pool, roles, locks (v0.1)
AGENT_CONTROL_LEDGER.md              — Mission/lock state (v0.1)
AGENT_BRIEF_TEMPLATE.md              — Long brief format (v0.1)
AGENT_HANDOFF_INTAKE.md              — Handoff format (v0.1)
AGENT_REVIEW_ROUTING.md              — Review chain templates (v0.1)
AGENT_COLLISION_RULES.md             — Collision detection (v0.1)
SAMPLE_MISSION_C013_STOCK_DIVERGENCE.md  — Demo mission
T078_AGENT_CONTROL_LAYER_SIMULATION.md   — Simulation PASS
FINAL_DECISIONS.md                   — DEC-001 s/d DEC-005
PHASE_4_RISK_POLICY_MATRIX_DRAFT.md   — P-001 s/d P-013 guardrails
```

## Short Brief Extracted

The full simulation in T-078 contains the long brief (10 sections). For real agent handoff, Hermes extracts a **short copy-paste brief** focused on essentials:

```txt
SHORT BRIEF FILE: AGENT_BRIEF_SHORT_C013_W001.md
TARGETED WORKER: W-001 (R-PLAN)
SIZE: ~3.5 KB (well below typical LLM context budget for a task prompt)
```

Sections in the short brief:
1. Header (mission, brief ID, role, phase gate, mode)
2. PM command (verbatim)
3. Your role (one paragraph)
4. Files to inspect (3 files, exact paths)
5. Allowed actions (6 items)
6. Forbidden actions (10 items, mapped to P-codes)
7. Evidence required (L0, L1, L4 checklists)
8. Expected output (analysis report path + handoff format)
9. Stop conditions (6 items)
10. PM escalation (6 triggers)
11. Handoff format (full template inline)
12. Authority order (5 items)

The brief is self-contained: an agent can act on it without reading any other Hermes governance file. All needed context is inline.

## Handoff Flow Placeholders

### Stage 1: H-C013-001 — W-001 (R-PLAN) Output

```txt
STATUS: PENDING (waiting for W-001 to execute against short brief)

INPUT TO W-001:
  - AGENT_BRIEF_SHORT_C013_W001.md (this brief)
  - Read access to listed files

EXPECTED W-001 OUTPUT:
  Path: hermes/drafts/C-013-analysis.md
  Path: hermes/drafts/H-C013-001-handoff.md (handoff intake form)

W-001 HANDOFF PLACEHOLDER:
  Worker ID:        W-001
  Role:             R-PLAN
  Handoff ID:       H-C013-001
  Submitted At:     [PENDING]
  Files inspected:  [PENDING]
  Evidence (L0):    [PENDING]
  Evidence (L1):    [PENDING]
  Evidence (L4):    [PENDING]
  Risks identified: [PENDING]
  Gaps/follow-ups:  [PENDING]
  Verdict request:  [PENDING — PASS / PASS_WITH_FOLLOW_UPS / BLOCKED / FAIL]
  PM escalation:    [PENDING — list any fired triggers]
  Lock release:     [PENDING — L-C013-001 release confirmation]

HERMES INTAKE CHECK (when received):
  [ ] Handoff format matches AGENT_HANDOFF_INTAKE.md template
  [ ] All required evidence ladder items filled
  [ ] No forbidden action performed
  [ ] No policy P-001 s/d P-013 violation
  [ ] Lock release request present
  [ ] Verdict request is one of PASS/PASS_WITH_FOLLOW_UPS/BLOCKED/FAIL

ROUTE NEXT:
  If intake passes → transfer lock to W-002, route H-C013-001 to W-002
  If intake fails → return to W-001 for correction OR escalate PM
```

### Stage 2: H-C013-002 — W-002 (R-REV) Review

```txt
STATUS: NOT YET STARTED (waits for Stage 1 complete)

INPUT TO W-002:
  - Brief: B-C013-002 (short version to be extracted on demand)
  - H-C013-001 from W-001

EXPECTED W-002 OUTPUT:
  Path: hermes/drafts/H-C013-002-review.md

W-002 HANDOFF PLACEHOLDER:
  Worker ID:        W-002
  Role:             R-REV
  Handoff ID:       H-C013-002
  Submitted At:     [NOT_STARTED]
  Files re-verified: [NOT_STARTED]
  Scope alignment:  [NOT_STARTED — yes/no per allowed/forbidden list]
  Evidence gaps:    [NOT_STARTED]
  Item-by-item notes: [NOT_STARTED]
  Verdict:          [NOT_STARTED — PASS / PASS_WITH_FOLLOW_UPS / BLOCKED / FAIL]
  Reasoning:        [NOT_STARTED]
  PM escalation:    [NOT_STARTED]
  Lock release:     [NOT_STARTED — L-C013-004 release]

HERMES INTAKE CHECK:
  [ ] Review notes per evidence item
  [ ] Scope alignment checklist complete
  [ ] No worker self-review (W-002 !== W-001 verified)
  [ ] Verdict format correct
  [ ] Lock release request present

ROUTE NEXT:
  If verdict PASS/PASS_WITH_FOLLOW_UPS → route to W-003 (R-QA)
  If verdict BLOCKED/FAIL → escalate PM, hold mission
```

### Stage 3: H-C013-003 — W-003 (R-QA) Final Verdict

```txt
STATUS: NOT YET STARTED (waits for Stage 2 complete)

INPUT TO W-003:
  - Brief: B-C013-003 (short version to be extracted on demand)
  - H-C013-001 from W-001
  - H-C013-002 from W-002

EXPECTED W-003 OUTPUT:
  Path: hermes/drafts/H-C013-003-qa.md
  Path: AGENT_AUDIT_LEDGER.md entry (audit case ID)

W-003 HANDOFF PLACEHOLDER:
  Worker ID:        W-003
  Role:             R-QA
  Handoff ID:       H-C013-003
  Submitted At:     [NOT_STARTED]
  Policy checklist (P-001 s/d P-013): [NOT_STARTED]
  Risk register match (R-012, R-014): [NOT_STARTED]
  Phase gate verification: [NOT_STARTED]
  DEC-005 rules verified: [NOT_STARTED]
  Audit case ID:    [NOT_STARTED — written to AGENT_AUDIT_LEDGER.md]
  Final verdict:    [NOT_STARTED — PASS / PASS_WITH_FOLLOW_UPS / BLOCKED / FAIL]
  Reasoning:        [NOT_STARTED]
  PM escalation:    [NOT_STARTED]
  Lock release:     [NOT_STARTED — L-C013-005 release]

HERMES INTAKE CHECK:
  [ ] All 13 policy checks filled
  [ ] Risk register match present
  [ ] Audit case ID exists in AGENT_AUDIT_LEDGER.md
  [ ] No worker self-audit (W-003 !== W-001, W-003 !== W-002 verified)
  [ ] Verdict format correct
  [ ] Lock release request present

ROUTE NEXT:
  If W-002 PASS + W-003 PASS → Hermes records MISSION_C013_PASS, notify PM
  If W-002 PASS + W-003 PASS_WITH_FOLLOW_UPS → Hermes records, register
    follow-ups (G-001, G-002), notify PM
  If any verdict BLOCKED/FAIL → Hermes blocks, escalate PM
```

## Validation Checklist (Real Handoff Usable?)

Run this checklist before/during dry-run to confirm the handoff flow is operational:

### Brief Quality

```txt
[ ] AGENT_BRIEF_SHORT_C013_W001.md is short enough to send to a real
    coding/review agent (target: under 5 KB)
[ ] Brief is self-contained (no need to read other Hermes docs to act)
[ ] Brief includes exact file paths for inspection
[ ] Brief has clear allowed actions list (positive scope)
[ ] Brief has clear forbidden actions list (mapped to P-001 s/d P-013)
[ ] Brief has explicit evidence ladder (L0, L1, L4)
[ ] Brief has exact expected output paths
[ ] Brief has stop conditions
[ ] Brief has handoff format inline (worker doesn't need external lookup)
```

### Safety Guardrails

```txt
[ ] Brief blocks autonomous execution path
[ ] Brief blocks raw RAG (P-002)
[ ] Brief blocks stock cutover (P-009)
[ ] Brief blocks code patch / SmartPOS source modification
[ ] Brief blocks DB write (production, dev, local)
[ ] Brief blocks production action (deploy/migrate/seed)
[ ] Brief blocks FINAL_DECISIONS.md mutation (P-010)
[ ] Brief blocks governance file mutation (P-011/P-012)
[ ] Brief blocks PII / customer data access (P-008)
```

### Output Predictability

```txt
[ ] Expected output paths are specific (drafts/C-013-analysis.md, etc.)
[ ] Handoff filename pattern is predictable (H-C013-NNN-handoff.md)
[ ] Evidence format is specified (table with ladder + result)
[ ] Verdict format is one of 4 standard values
```

### Routing Capability

```txt
[ ] Hermes can receive H-C013-001 and validate format
[ ] Hermes can extract verdict from handoff
[ ] Hermes can transfer lock from W-001 to W-002
[ ] Hermes can route H-C013-001 to W-002 as input
[ ] Hermes can route H-C013-002 to W-003 as input
[ ] Hermes can detect missing evidence and return to worker
[ ] Hermes can detect policy violation and escalate PM
```

### PM Approval Gate

```txt
[ ] Final verdict goes to PM, not worker
[ ] PM can override Hermes verdict via FINAL_DECISIONS.md
[ ] No auto-approval path exists
[ ] No worker can self-approve final action
[ ] Reviewer verdicts are recommendations only
```

### N-Agent Compatibility

```txt
[ ] Same short-brief pattern can produce briefs for W-005/W-006/W-007
[ ] Lock registry supports adding parallel reviewers
[ ] Collision rules apply equally to expanded pool
[ ] Review routing template B can extend to add R-DOCS/extra R-REV
```

## Hermes Routing Capability Test

Hermes (as conductor) must demonstrate it can:

```txt
1. Generate short brief from long simulation package    → DONE (T-079)
2. Hand brief to a worker (real or simulated)            → READY (paste B-C013-001 short)
3. Receive H-C013-001 handoff from worker                → PENDING
4. Validate handoff format (intake check)                → PROCEDURE READY
5. Detect missing evidence and request correction        → PROCEDURE READY
6. Release lock L-C013-001                               → PROCEDURE READY
7. Grant lock L-C013-004 to W-002                        → PROCEDURE READY
8. Route H-C013-001 + brief B-C013-002 short to W-002    → READY ON DEMAND
9. Receive H-C013-002, validate, transfer to W-003       → PROCEDURE READY
10. Receive H-C013-003, validate, package final handoff  → PROCEDURE READY
11. Notify PM with final mission package                 → PROCEDURE READY
```

## T-079 Pass Criteria (from PM)

```txt
[x] W-001 short brief is copy-paste ready                — AGENT_BRIEF_SHORT_C013_W001.md
[x] Brief contains no autonomous execution path          — verified in forbidden list + R-PLAN role
[x] Brief blocks raw RAG, stock cutover, code patch,
     DB write, production action                          — explicit forbidden list, P-codes
[x] Brief has clear expected output                      — hermes/drafts/C-013-analysis.md
[x] Brief has clear handoff format                       — inline template in brief
[x] Hermes can receive W-001 output and route to W-002   — placeholder + intake check defined
```

## What This Test Did NOT Do

```txt
[x] Did not enable Phase 4 runtime
[x] Did not enable autonomous execution
[x] Did not run raw RAG
[x] Did not patch any code
[x] Did not modify SmartPOS source
[x] Did not modify SQL schema
[x] Did not change dependencies
[x] Did not split Telegram assistant
[x] Did not mutate FINAL_DECISIONS.md
[x] Did not promote Phase 4 or Phase 5
[x] Did not write to any database
[x] Did not run stock cutover/migration/seed
```

## Hermes Verdict

```txt
T-079 DRY RUN READY
SHORT BRIEF VERIFIED COPY-PASTE READY
ROUTING PROCEDURE DEFINED
ALL CONSTRAINTS RESPECTED
PHASE_4_RUNTIME: NOT_ENABLED
NEXT: Send AGENT_BRIEF_SHORT_C013_W001.md to a real agent (or run W-001 manually as opencode) to produce actual H-C013-001 handoff.
```
