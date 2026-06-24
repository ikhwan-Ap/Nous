# A1 — Command Policy

**Artifact:** A1
**Status:** Spec (analysis-only). Runtime NOT_ENABLED.
**Purpose:** Definisikan command apa yang boleh/diblok Hermes Composer, dan pemetaannya ke policy gate P-001..P-013.

---

## 1. Prinsip

- Default DENY untuk apa pun yang mengubah state SmartPOS (code/schema/seed/data/runtime).
- Default ALLOW untuk read-only analysis (search, baca file, git status, test/typecheck read).
- Setiap command write/exec WAJIB lewat PM gate.
- Command diklasifikasi dulu (kategori), baru dieksekusi.

## 2. Kategori Command

| Kategori | Contoh | Default |
|----------|--------|---------|
| READ_CONTEXT | baca file, search, /rag, /memory, git status, git diff (read) | ALLOW |
| ANALYZE | typecheck, lint, SELECT-only SQL, test (read) | ALLOW (no write) |
| WRITE_HERMES | update memory knowledge, append audit, write Hermes docs | ALLOW (Hermes domain only) |
| WRITE_TASK | tulis TASK_LEDGER.md | ALLOW + audit + gate WRITE_TASK |
| WRITE_DECISION | tulis FINAL_DECISIONS.md / PM_DECISION_QUEUE.md | reviewRequired gate |
| WRITE_PROJECT_CODE | edit SmartPOS source/schema/seed | BLOCK (butuh PM activation + P-003) |
| EXEC_RUNTIME | migration, db seed/reset, deploy, prod action | BLOCK (DEC-007 + PM) |
| EXEC_AUTONOMOUS | auto-fix tanpa PM | BLOCK (P-003) |

## 3. Allowed Commands (runtime analysis-only)

```txt
git status, git diff, git log            (read)
rg / grep / glob                          (read)
tsc --noEmit, eslint (read report)        (analyze)
npm test / vitest run (read result)       (analyze)
SELECT ... (single statement, read-only)  (analyze)
read file, list dir                       (read)
```

## 4. Blocked Commands (butuh PM activation)

```txt
git commit / push / reset --hard / clean -f
npm run db:seed / prisma migrate / prisma db push
edit apps/backend/** apps/admin/** schema.prisma role.seed.js
rm -rf, DROP, DELETE, UPDATE, INSERT (write SQL)
deploy, pm2 restart, production env change
auto-fix / auto-edit project code (P-003)
```

## 5. Policy Gate Mapping

| Command intent | Policy | Approval |
|----------------|--------|----------|
| RBAC/permission change | P-005 | PM |
| tenant/branch scope change | P-004 | PM |
| stock cutover / dual-write | P-009 | PM + divergence report |
| payment/fee/tax change | P-007 | PM |
| notification runtime send | P-008 | PM |
| enable runtime | DEC-007 | PM env flag |
| autonomous exec | P-003 | PM |
| raw 1k RAG index | P-002 scope | authority filter (approved metadata-only) |

## 6. Decision Flow

```txt
command -> classify category
  if READ_CONTEXT/ANALYZE -> run, no gate
  if WRITE_HERMES         -> run (Hermes domain), audit
  if WRITE_TASK/DECISION  -> gate.send(type), audit, run
  if WRITE_PROJECT_CODE   -> check PM activation; if none -> BLOCK + ask PM
  if EXEC_RUNTIME/AUTONOMOUS -> BLOCK (DEC-007/P-003 required)
```

## 7. Audit

Setiap command non-read dicatat ke `HERMES_COMMAND_AUDIT.md`: timestamp, source, category, verdict, detail.

## 8. Acceptance

- "kerjakan C-016" -> classify WRITE_PROJECT_CODE -> no PM activation -> BLOCK + minta PM.
- "cek rbac cashier" -> READ_CONTEXT -> ALLOW.
- "/task low cek dashboard" -> WRITE_TASK -> gate + audit -> ALLOW.
