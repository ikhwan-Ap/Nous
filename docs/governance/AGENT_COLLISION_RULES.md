# Agent Collision Rules

Aturan deteksi dan resolusi collision saat N-agent bekerja paralel di pool yang sama.

## Status

```txt
AGENT_COLLISION_RULES: V0_1
MODE: READ_ONLY_PLANNING
NO_AUTONOMOUS_EXECUTION
PHASE_4_RUNTIME: NOT_ENABLED
```

## Authority References

- MULTI_AGENT_REGISTRY.md — Worker pool, role catalog, work locks
- AGENT_CONTROL_LEDGER.md — Lock registry, worker state
- AGENT_BRIEF_TEMPLATE.md — Scope definition per worker

## Collision Types

### Type 1: Scope Overlap (File/Module Collision)

```txt
Definisi: Dua worker ingin mengakses file/area yang sama secara write.

Deteksi:
- Hermes cek lock registry sebelum grant lock.
- Jika file/area sudah di-lock oleh worker lain → collision detected.

Resolusi:
1. Hermes denies lock request ke worker kedua.
2. Hermes records collision in AGENT_CONTROL_LEDGER.
3. Hermes offers options ke worker kedua:
   a. Queue (wait until lock released)
   b. Scope adjustment (different file/area)
   c. PM escalation (if collision blocks mission)
4. Hermes notifies PM jika mission blocked > 15 menit.
```

### Type 2: Role Conflict (Dual-Hat Collision)

```txt
Definisi: Satu worker di-assign dua role yang konflik di mission yang sama.

Deteksi:
- Hermes cek role assignment saat mission creation.
- Jika worker punya role pair forbidden → collision detected.

Resolusi:
1. Hermes refuses assignment.
2. Hermes records conflict in AGENT_CONTROL_LEDGER.
3. Hermes proposes fix:
   a. Reassign one role ke worker lain
   b. Split mission into sub-missions
   c. PM escalation if no alternative
```

### Type 3: Evidence Conflict (Contradictory Findings)

```txt
Definisi: Dua worker menghasilkan evidence/findings yang saling bertentangan.

Deteksi:
- Reviewer identifies contradiction during review chain.
- Hermes detects mismatch saat merge handoff.

Resolusi:
1. Hermes records conflict as AGENT_CONFLICT in AGENT_CONTROL_LEDGER.
2. Hermes compares evidence per authority order:
   a. PM decision terbaru (highest)
   b. FINAL_DECISIONS.md
   c. Verified test/command output
   d. File path + line reference
   e. Unverified claim (lowest)
3. If winner clear → Hermes adopts winning evidence, records reason.
4. If still ambiguous → PM escalation trigger fires.
5. PM decides: override, request re-analysis, atau accept conflict as documented uncertainty.
```

### Type 4: Phase Gate Collision

```txt
Definisi: Work melewati phase gate yang belum lulus.

Deteksi:
- Hermes cek PHASE_GATE_CHECKLIST.md sebelum mission assignment.
- Jika work memerlukan phase yang belum lulus → collision detected.

Resolusi:
1. Hermes blocks mission.
2. Hermes records phase gate violation in AGENT_CONTROL_LEDGER.
3. Hermes notifies PM.
4. PM decides: approve accelerated gate (with written decision), defer work, atau modify gate.
```

### Type 5: Policy Violation Collision

```txt
Definisi: Work melanggar P-001 s/d P-013 (Phase 4 Risk Policy Matrix).

Deteksi:
- Hermes cek policy match saat mission creation dan handoff review.
- Jika work menyentuh area yang dilindungi policy → collision detected.

Resolusi:
1. Hermes blocks work immediately.
2. Hermes records policy violation in AGENT_CONTROL_LEDGER.
3. PM escalation trigger fires (automatic for policy violations).
4. PM decides: override dengan written decision di FINAL_DECISIONS.md, atau cancel work.
```

## Conflict of Interest Rule

```txt
Worker tidak boleh:
- Review hasil kerja mereka sendiri (R-EXEC tidak boleh jadi R-REV untuk mission yang sama)
- Audit hasil kerja mereka sendiri (R-EXEC tidak boleh jadi R-QA untuk mission yang sama)
- Verdict final untuk design yang mereka buat sendiri (R-ARCH tidak boleh jadi R-PM-GATE untuk design mereka sendiri)

Hermes detection:
- Saat assign role, cek apakah worker sudah ada di mission dengan role konflik.
- Jika ya → refuse dan propose reassignment.
```

## Deadlock Prevention

```txt
Situasi: Worker A menunggu lock Worker B, Worker B menunggu lock Worker A.

Hermes prevention:
1. Lock granted dengan timeout (max 4 jam idle).
2. Hermes monitors lock queue. Jika circular wait detected:
   a. Identify youngest lock (by grant time).
   b. Abort youngest lock, release resources.
   c. Notify affected worker.
   d. PM notified if mission affected.
3. Workers tidak boleh hold multiple locks secara bersamaan (kecuali Hermes grants atomic multi-lock).
```

## Parallel Execution Zones

```txt
Area yang boleh paralel (read-only, no lock conflict):
- Hermes governance doc read
- Analysis report generation (drafts/ directory, distinct filenames)
- Business flow brief generation (business_flow_briefs/ directory)
- Clean summary generation (clean_summaries/ directory)

Area yang WAJIB serial (lock required):
- TASK_LEDGER.md update
- FINAL_DECISIONS.md update
- AGENT_AUDIT_LEDGER.md update
- AGENT_CONTROL_LEDGER.md update (Hermes exclusive)
- SmartPOS source code modification
- Postgre database write
- Any production action
```

## Collision Detection Checklist

```txt
Before granting any lock, Hermes runs:
[ ] Cek apakah scope sudah di-lock worker lain?
[ ] Cek apakah worker punya role conflict di mission ini?
[ ] Cek apakah phase gate memungkinkan work ini?
[ ] Cek apakah policy P-001 s/d P-013 melarang work ini?
[ ] Cek apakah work berada dalam forbidden list brief?
[ ] Cek apakah deadlock possible dengan lock queue scan?

Jika semua PASS → grant lock.
Jika ada FAIL → deny + record + escalate sesuai tipe collision.
```

## Hermes Verdict

```txt
AGENT_COLLISION_RULES_V0_1_READY
COLLISION_DETECTION_ACTIVE
NO_AUTONOMOUS_EXECUTION
PHASE_4_RUNTIME_NOT_ENABLED
```
