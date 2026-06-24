# A7 — OpenCode Handoff Template

**Artifact:** A7
**Status:** Spec (analysis-only). Runtime NOT_ENABLED.
**Purpose:** Format handoff dari Hermes Composer ke executor eksternal (OpenCode/Codex/Kiro). Implementasi auto-edit DITUNDA (butuh P-003); template ini adalah kontrak yang sudah siap saat PM mengaktifkan.

---

## 1. Tujuan

```txt
Hermes -> Executor: kasih task spec yang lengkap, scope-jelas, evidence-bound,
sehingga executor TIDAK perlu menebak. Setelah executor balikkan diff/test,
Hermes critic verifikasi sebelum sampai ke PM.
```

## 2. Struktur Handoff

```json
{
  "version": "1.0",
  "mission_id": "M-...",
  "handoff_id": "H-...",
  "issued_by": "Hermes Composer",
  "issued_at": "2026-06-07T00:00:00Z",
  "task": {
    "title": "...",
    "intent": "fix|feature|refactor|migration|...",
    "domain": "rbac|stock|payment|notification|...",
    "summary": "1-2 kalimat",
    "constraints": [
      "read_only_outside_scope",
      "no_schema_change",
      "no_seed_change",
      "max_lines_changed: 200"
    ]
  },
  "scope": {
    "allowed_paths": ["apps/admin/src/modules/..."],
    "forbidden_paths": ["apps/backend/prisma/schema.prisma", "role.seed.js", "permissions.json"],
    "touched_paths_expected": ["..."]
  },
  "context_pack": {
    "primary": ["..."],
    "supporting": ["..."],
    "authority_docs": ["final_decision/..."],
    "high_risk_zones": ["..."],
    "recent_changes": [{ "path": "...", "diff_stat": "+x -y" }]
  },
  "expected_output": {
    "format": "diff",
    "tests_required": ["typecheck", "unit:related"],
    "max_iterations": 1,
    "must_not_modify": ["forbidden_paths above"]
  },
  "policy_gate": {
    "matched": ["P-005"],
    "verdict": "PASS_READ_ONLY|NEEDS_PM_APPROVAL|BLOCKED",
    "pm_activation_required": false
  },
  "deliverables": ["diff.patch", "test_result.txt", "summary.md"],
  "rejection_criteria": [
    "touches forbidden_paths",
    "no test added/passed",
    "diff > 200 lines without justification",
    "schema/seed change without PM gate"
  ]
}
```

## 3. Aturan Format

- Markdown heading: `# HANDOFF M-... -> H-...`
- Wajib include sections: Task, Scope, Context, Expected Output, Policy Gate, Deliverables, Rejection.
- Setiap path harus dengan line reference jika menyebut bagian tertentu (style resume_pm/21_*: file:line).

## 4. Lifecycle

```txt
[draft]   Hermes compose handoff
[issued]  PM approves; executor receive
[wip]     executor produce diff
[returned] Hermes critic validate (A2: format/evidence/policy/scope)
[accepted/rejected/needs_review] -> PM final
[stored]   knowledge stored to memory; audit log appended
```

## 5. Acceptance

- Handoff RBAC change tanpa `pm_activation_required: true` -> critic block.
- Diff menyentuh `schema.prisma` di forbidden_paths -> rejection_criteria triggered.
- Output tidak include test_result -> validator gagal -> needs_review.
- Setelah accepted, knowledge tersimpan dengan trust_label "executor_diff" (DITUNDA — butuh runtime execution).

## 6. Catatan Implementasi

```txt
- A7 adalah TEMPLATE, bukan eksekutor.
- Eksekusi nyata butuh: P-003 approved + DEC-007 runtime enabled + executor wiring.
- Sampai itu terjadi: Hermes hanya menghasilkan handoff sebagai PLAN/PROPOSAL untuk PM.
```
