# Hermes Mapping Framework Analysis

## Status

```txt
ANALYSIS_COMPLETED
```

## Scope

Analisis ini membandingkan:

```txt
Actual current mapping:
my-monorepo/md_mapping/

Candidate clean/refactor framework:
HERMES_PM_QA_CLEAN_FULL_SUMMARY.md
hermes-mapping/
```

## Important Finding

`HERMES_PM_QA_CLEAN_FULL_SUMMARY.md` ditemukan di:

```txt
D:/App/laragon/www/JS-Project/HERMES_PM_QA_CLEAN_FULL_SUMMARY.md
```

bukan di dalam `hermes-mapping/`.

`hermes-mapping/` berisi struktur source/refactor yang lebih rapi, seperti:

```txt
hermes-mapping/source/contracts/
hermes-mapping/source/docs/
hermes-mapping/source/audit-reports/
hermes-mapping/source/source-of-truth/
hermes-mapping/source/audit-reports/new_concept/
```

## Authority Position

| Source | Role | Authority |
|---|---|---|
| `my-monorepo/md_mapping/` | Actual current project mapping | Higher |
| `HERMES_PM_QA_CLEAN_FULL_SUMMARY.md` | Clean candidate summary from discussion | Candidate/reference |
| `hermes-mapping/` | Refactored organized framework/source layout | Candidate framework |

Verdict:

```txt
Do not replace md_mapping with hermes-mapping directly.
Use hermes-mapping as a candidate normalized framework.
Promote only validated parts into Hermes governance.
```

## What Already Matches Current Hermes

| Clean Summary Idea | Current Status |
|---|---|
| Phase 0 dry-run pass | Already true |
| Raw RAG blocked | Already true |
| Postgre raw canonical blocked | Already true |
| YAML registry before Postgre | Already true |
| Limited retrieval with citations | Already trialed |
| Telegram as PM console | Already implemented via grammY assistant |
| Task ledger buckets | Already improved: internal/assistant/project/planned/done |
| Stock audit dry-run | Already done |
| Batch 25 metadata sample | Already done |
| Batch 200 metadata validation | Already done |
| grammY + XState + Zod | Already implemented, plus Fuse.js |

## What Is Better In The New Framework

### 1. Raw-to-Clean Validation Layer

This is the most valuable missing concept.

The clean summary defines:

```txt
raw_evidence → clean_candidate → validated_clean → processed_reference → canonical_candidate → canonical_approved
```

Why this matters:

```txt
my-monorepo/md_mapping is actual current mapping.
hermes-mapping is cleaner but may omit, simplify, or reinterpret raw facts.
Hermes needs a validation layer before trusting clean docs.
```

Recommendation:

```txt
Adopt Raw-to-Clean Validation Layer into Hermes.
Do not promote clean summaries without validation report.
```

### 2. Split Registry Structure

Clean summary suggests splitting large registry:

```txt
md_mapping/registry/
  registry.index.yaml
  level1-default.yaml
  level2-development.yaml
  level3-audit.yaml
  inventory.yaml
  payment.yaml
  rbac.yaml
  archived-disabled.yaml
  sensitive-review-required.yaml
```

This is better than one huge `MD_REGISTRY.yaml` once classification passes 300+ entries.

Recommendation:

```txt
Adopt after T-016 reaches 300+ classified entries.
For now keep MD_REGISTRY.yaml plus batch reports.
```

### 3. Telegram Intent Model

Clean summary says Telegram should feel like PM assistant, not CLI.

Current implementation moved in that direction:

```txt
/hermes apa yang harus saya lakukan sekarang
/hermes cek readiness
/hermes tampilkan task aktif
/hermes cek stok tapi jangan ubah apa pun
```

Recommendation:

```txt
Continue refining Telegram assistant with intent modules.
Eventually split into /apps/hermes-telegram style structure if it grows.
```

### 4. Executor Timeline

Clean summary gives realistic executor timeline:

```txt
Read-only Telegram        = now
Dry-run executor          = 1 day
Executor docs-only        = 1-2 days
Patch branch executor     = 3-5 days
Low-risk code executor    = 5-7 days
High-risk executor        = not yet
```

This is useful for expectation management.

Recommendation:

```txt
Adopt as HERMES_EXECUTOR_TIMELINE.md or add to PHASE_GATE_CHECKLIST.md.
```

## Conflicts / Differences With Current Reality

### 1. Summary Says Telegram Read-only First

Current Hermes now allows limited writes:

```txt
/task writes TASK_LEDGER.md
/decide writes FINAL_DECISIONS.md and PM queue
```

This is not necessarily bad, but it is beyond strict read-only.

Mitigation:

```txt
Classify current Telegram as development-mode controlled write, not read-only.
Keep high-risk execution blocked.
```

### 2. Summary Treats Batch 200 As Next

Current state already completed batch 200.

Mitigation:

```txt
Mark clean summary section as stale/partially satisfied.
Next is review batch 200 false positives or run 300/500 split trial.
```

### 3. Summary Mentions Pending PM Decisions

Current C-009 and C-011 are already answered.

Mitigation:

```txt
Do not import summary pending-decision list blindly.
Cross-check with PM_DECISION_QUEUE.md and CONFLICT_MATRIX.md.
```

### 4. Summary Says Product Stock Migration Timing Needs PM

Current interpretation is more precise:

```txt
Stock staged migration is underway.
Final cutover/removal dual-write still needs divergence report/review.
```

Mitigation:

```txt
Use current Hermes wording: staged migration active, final cutover not ready.
```

## Should We Add The New Framework Into Hermes?

Yes, but as **candidate framework**, not source of truth.

Recommended additions:

| Priority | Addition | Where |
|---|---|---|
| P0 | Raw-to-Clean Validation Layer | new Hermes docs + task ledger |
| P0 | Clean summary registered as processed_reference candidate | PM_DECISION_QUEUE / registry candidate |
| P1 | Registry split plan | T-016 follow-up |
| P1 | Telegram assistant module structure | future refactor if assistant grows |
| P1 | Executor timeline | phase checklist/runbook |
| P2 | LangGraphJS workflow prototype | after validation layer exists |

## Proposed Safe Integration Plan

### Step 1 — Register Framework Candidate

Create a Hermes-side record:

```txt
HERMES_PM_QA_CLEAN_FULL_SUMMARY.md = clean_candidate / processed_reference_candidate
hermes-mapping/ = normalized_source_candidate
```

### Step 2 — Create Raw-to-Clean Validation Layer

Create:

```txt
RAW_CLEAN_VALIDATION_RULES.md
RAW_CLEAN_PAIR_INDEX.yaml
projects/my-monorepo/raw-clean-validation/
```

### Step 3 — Validate 3 Domains First

Use samples:

```txt
1. stock
2. RBAC/permission
3. payment/financial
```

### Step 4 — Promote Only Validated Clean Docs

Promotion states:

```txt
clean_candidate
validated_clean
processed_reference
canonical_candidate
canonical_approved
```

### Step 5 — Keep md_mapping Actual

Do not rewrite `my-monorepo/md_mapping` wholesale.

Instead:

```txt
md_mapping remains actual mapping.
hermes-mapping becomes normalized candidate source.
validation reports decide what can be adopted.
```

## Recommended Immediate Next Tasks

| ID | Task | Risk | Notes |
|---|---|---|---|
| HMF-001 | Register clean summary and hermes-mapping as candidate framework | medium | no raw RAG |
| HMF-002 | Create Raw-to-Clean validation rules | high | governance important |
| HMF-003 | Create raw/clean pair index for stock domain | high | first validation sample |
| HMF-004 | Validate stock clean summary vs raw evidence | high | no code/data changes |
| HMF-005 | Decide whether registry split starts at 300 classified entries | medium | before 1k merge |

## Verdict

```txt
The new framework is useful and should be adopted partially.
The best idea is Raw-to-Clean Validation Layer.
The current md_mapping remains actual state.
The clean framework should become processed_reference only after validation.
Do not overwrite current mapping directly.
```
