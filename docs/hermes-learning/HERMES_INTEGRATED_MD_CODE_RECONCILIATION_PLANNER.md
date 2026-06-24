# Hermes Integrated MD+Code Evidence & Reconciliation — Planner

**Date:** 2026-06-07
**Mode:** build (analysis-only runtime; HERMES_AUTONOMOUS_ENABLED=false; Phase 4 runtime NOT_ENABLED)
**Scope:** Hermes framework only. SmartPOS my-monorepo: read-only index + cross-check. No SmartPOS code mutation.
**HEAD before this plan:** df0eb9f
**Status:** PLAN locked + Stage 1 starting.

---

## 0. Locked Decisions (from PM)

```txt
1. Classification base: T016 (existing).
2. Code scope: backend + apps/admin + apps/notification (all three).
3. Reconciliation depth: HIGH-RISK domains only (RBAC, stock, payment, tenant).
4. Output: 2 layers — chat = answer + 1-line verification status; dashboard = full provenance/coverage panel (extend existing /dashboard).
5. Execution: commit per stage; final review at the end.
6. PM is final gate. No autonomous execution. No raw RAG. No SmartPOS code change.
```

---

## 1. Principle

```txt
MD = claim (may be stale, partial, or superseded).
Code = source of truth at runtime.
Hermes labels every fact:
  - CONFIRMED_BY_CODE       — MD claim verified against current code.
  - MD_ONLY_UNVERIFIED      — MD says X, code not checked yet.
  - CONFLICT_MD_VS_CODE     — MD claims X, code shows Y.
  - STALE                   — MD lifecycle says outdated/superseded.
  - NEEDS_EVIDENCE          — neither MD nor code has enough.
```

---

## 2. Stages

### Stage 1 — Registry Builder (1000 MD → per-path metadata)

```txt
Input  : projects/my-monorepo/T016_BATCH_1000_METADATA_TRIAL.md
         projects/my-monorepo/SAFETY_SCAN_REPORT.md
         projects/my-monorepo/EXACT_MD_INVENTORY.md
         projects/my-monorepo/registry_split/* (existing)
Output : projects/my-monorepo/registry_split/levels/<level>.entries.yaml
         projects/my-monorepo/registry_split/sensitivity/<sens>.entries.yaml
         projects/my-monorepo/registry_split/BUILD_REPORT.md
Tool   : architecture/scripts/hermes/registry-build.ts
Modes  : --dry-run (default), --write (PM approval)

Guard:
  - append-only; never overwrite existing per-path entries
  - raw_rag_allowed stays false
  - Tier 6 (agent output) excluded from default retrieval
  - secret/payment-sensitive entries forced to sensitivity=restricted
  - never edits SmartPOS source
```

### Stage 2 — Code Evidence Index (backend + admin + notification)

```txt
- Extend codeSearchSources to ensure all three apps included with sane file caps.
- New lib/code-index.ts: extract symbols (role slugs, permissions, scope keys, schema models)
  from schema.prisma, *.seed.{js,ts}, middleware/*.ts, route guards.
- Cache by file mtime; rebuild on demand.
- Trust tier: 'code' (existing rank).
- No code mutation.
```

### Stage 3 — Reconciliation (HIGH-RISK domains only)

```txt
- New lib/reconcile.ts: for high-risk topics (rbac/stock/payment/tenant),
  compare top MD claims vs code symbols.
- Per-claim verdict tagged: CONFIRMED_BY_CODE | MD_ONLY_UNVERIFIED |
  CONFLICT_MD_VS_CODE | STALE.
- Conflicts logged to memory feedback (challenge type) so PM can review.
- Other domains: light-verify only (existence check); no full reconciliation.
```

### Stage 4 — Output 2 Layers

```txt
Chat (Telegram + /v1/chat + /api/ask):
  - Default: answer + one-line status badge, e.g.
      "Status: ✓ dikonfirmasi kode (RBAC)"
      "Status: ⚠ klaim MD belum diverifikasi"
      "Status: ✗ konflik MD vs kode — perlu PM"
  - "detail" → expand provenance, conflict list, sources.

Dashboard (/dashboard):
  - New panel "Evidence Reconciliation":
      - coverage of 1000 MD by trust tier
      - high-risk reconciliation summary (counts: confirmed/unverified/conflict/stale)
      - latest conflicts list with click-through to source paths
  - Extend existing /api/analytics; no breaking change.
```

### Stage 5 — Verification & Regression

```txt
- Smoke: RBAC, stock, payment, asisten owner, C013->C016, definisional.
- Existing 235 tests stay green.
- New tests target: registry builder dry-run output; reconcile verdict for
  synthetic MD vs synthetic code; chat one-line status; dashboard payload shape.
```

---

## 3. Risk & Mitigation

| Risk | Mitigation |
|------|-----------|
| Builder mislabels MD | --dry-run + BUILD_REPORT.md + PM approval gate |
| Over-aggressive enforcement misses lifecycle | authority tier <=2 + lifecycle=active always passes sensitivity gate |
| Code index large/slow | mtime cache, file-size caps, lazy rebuild |
| False conflicts | exact symbol match + lifecycle context for high-risk |
| Confusion in chat | only 1-line status badge; details on demand; full provenance only in dashboard |

---

## 4. Stage Tracking

| Stage | Status | HEAD after | Tests | Commit |
|-------|--------|-----------|-------|--------|
| 1 — Registry Builder | verified | 7aa1173 | 235 | committed |
| 2 — Code Index | verified | (this commit) | 235 | code-index.ts (backend+admin+notification): 7 role slugs, scope roles, permissions, 87 schema models |
| 3 — Reconciliation | verified | (this commit) | 239 | reconcile.ts: high-risk MD↔code verdicts (CONFIRMED/UNVERIFIED/CONFLICT/STALE); tenant_assistant correctly MD_ONLY_UNVERIFIED |
| 4 — Output 2 Layers | verified | (this commit) | 239 | chat 1-line status badge + detail; /api/reconcile (GET coverage, POST per-query); reconcile in /v1/chat + /api/ask meta |
| 5 — Verify & Regression | verified | (this commit) | 239 | reconcile.test.ts (4 tests); full suite 239 PASS; typecheck clean |

Updated as each stage completes. Final review at end.

---

*End of planner. Stage 1 execution begins now.*
