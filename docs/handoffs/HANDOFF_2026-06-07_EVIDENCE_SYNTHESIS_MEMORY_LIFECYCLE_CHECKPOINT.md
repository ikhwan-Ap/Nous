# HANDOFF — Hermes v2 Evidence Synthesis + Memory Guard Checkpoint

**Date:** 2026-06-07
**Branch:** main
**Checkpoint HEAD before next patch:** 9a370e8
**Status:** runtime policy mode, autonomous OFF, executor wiring absent
**Tests before next patch:** 226/226 PASS | typecheck clean

---

## 1. Problem Observed

PM tested RBAC questions through Telegram/Hermes and found repeated failures:

```txt
- Hermes answered from bad memory: "Tidak cukup informasi..."
- raw retrieval/context metadata leaked into answers
- LLM echoed "Pertanyaan: ... Context yang diberikan mencakup..."
- answer did not synthesize from evidence
- source/path/draft metadata became main answer
- follow-up context was not used well
- Hermes answered "asisten owner tidak ada" too absolutely
```

The last case shows a lifecycle reasoning gap:

```txt
Question: apakah ada asisten owner saat ini di RBAC SmartPOS?
Bad answer: Tidak ada.
Better answer: not active in current RBAC matrix/runtime evidence, but spec exists in C-015, slug tenant_assistant is planned, C-016 execution is blocked/deferred.
```

---

## 2. Fix Already Committed in 9a370e8

Commit:

```txt
9a370e8 fix(hermes-v2): prevent raw evidence echo and bad memory reuse
```

Included:

```txt
- detail/recheck questions bypass memory
- low-information memory rejected
- low-information/raw answers are not stored
- raw snippet / metadata leak converted to NEEDS_EVIDENCE
- source/trust/confidence footer standardized
- project retrieval prioritizes curated brief, clean summary, domain registry, drafts overlay
- /api/ask route repaired after accidental merge into chat completions block
- tests: 226/226 PASS
```

---

## 3. Remaining Gap To Fix Now

Hermes still needs lifecycle-aware domain reasoning:

```txt
active/current implementation != design/spec != backlog != blocked/deferred
```

When asked "apakah ada X saat ini", Hermes must not answer only from active matrix if related spec/backlog evidence exists.

Required behavior:

```txt
- If active implementation evidence exists: mark ACTIVE/IMPLEMENTED.
- If only spec/design exists: mark SPEC_DEFINED / NOT_ACTIVE_CONFIRMED_BY_AVAILABLE_EVIDENCE.
- If backlog/blocked exists: mark BACKLOG_BLOCKED / NEEDS_PM_ACTIVATION.
- If code/source not checked: mark NEEDS_CODE_VERIFICATION.
- Do not hardcode role/module names; extract from evidence/prior work.
```

---

## 4. Planned Next Patch

```txt
1. Add lifecycle state sources to project retrieval (ACTIVE_STATE, TASK_LEDGER, PM_DECISION_QUEUE, drafts) generically.
2. Include priorWork lines in taskContext so LLM can see C-015/C-016 and PM decisions.
3. Harden prompt to distinguish active/spec/backlog/blocked/current.
4. Add regression test for "asisten owner" style lifecycle question without hardcoding role list as truth.
5. Run typecheck + tests, commit.
```

---

## 5. Guardrails

```txt
HERMES_AUTONOMOUS_ENABLED=false
writeAccess=false
executor wiring absent
No SmartPOS source mutation
No DB migration/seed/cutover
```
