# Phase Gate Check — my-monorepo Trial

## Trial Scope

```txt
Project: my-monorepo
Mode: Phase 0 mapping hardening dry-run
Raw app source modified: no
Raw 1089 project MD ingested into RAG: no
RAG started: no
PostgreSQL used: no
Mapping governance files modified: yes
```

## Evidence Used

| Evidence | Status |
|---|---|
| `my-monorepo/md_mapping/INDEX.md` | read |
| `my-monorepo/md_mapping/HERMES_CONTEXT.md` | read |
| `my-monorepo/md_mapping/ACTIVE.md` | read |
| `my-monorepo/md_mapping/TIMELINE.md` | read |
| `my-monorepo/md_mapping/WHY.md` | read |
| `my-monorepo/md_mapping/ARCHIVED.md` | read |
| `my-monorepo/md_mapping/UNMAPPED.md` | read |

## Phase 0 Trial Checks

| Check | Score | Notes |
|---|---:|---|
| Project identity available | 2 | Project identified as POS/ERP SaaS monorepo |
| Mapping/index available | 2 | `INDEX.md` maps 1089 project docs; current scan found 1115 markdown including mapping docs |
| Active vs archived separated | 2 | `ACTIVE.md` and `ARCHIVED.md` exist |
| Evolution timeline available | 2 | 10 waves in `TIMELINE.md` |
| WHY/cause-effect available | 2 | `WHY.md` exists |
| Context loading strategy available | 2 | `HERMES_CONTEXT.md` defines levels |
| Pending decisions visible | 2 | 8 pending PM decisions listed |
| Safety scan completed | 2 | `SAFETY_SCAN_REPORT.md` created; partial pass with restrictions |
| Authority order available | 2 | `AUTHORITY_ORDER.md` created |
| Exact inventory completed | 2 | Latest hardening scan: 1115 markdown including mapping docs |
| Mapping gap analysis available | 2 | `UNMAPPED.md` says ~95% complete; ~20-30 truly unmapped |
| Per-file lifecycle metadata complete | 1 | `MD_REGISTRY.yaml` draft exists, not complete |
| Governance hardening files available | 2 | Authority, retrieval, conflict, manifest, runbook exist |
| Hermes dry-run completed | 2 | `HERMES_DRY_RUN_RESULT.md` PASS |
| RAG readiness | 1 | Limited design ready; runtime blocked pending PM review and registry expansion |
| Postgre readiness | 0 | Not Phase 2 yet |
| Reset path available | 2 | `TRIAL_RESET_GUIDE.md` created |

## Trial Verdict

```txt
HERMES_PHASE_0_DRY_RUN_PASS
```

## Meaning

Hermes can use this trial workspace for reasoning and planning, but cannot yet treat it as canonical database/RAG knowledge.

## Allowed Next Actions

```txt
- PM review AUTHORITY_ORDER.md
- PM review RETRIEVAL_ALLOWLIST.md
- PM review CONFLICT_MATRIX.md
- expand MD_REGISTRY.yaml for Level 1-3 docs
- run limited retrieval test with citations after approval
- consider Postgre metadata-only trial after approval
```

## Not Allowed Yet

```txt
- index all 1089 MD into RAG
- write to PostgreSQL as canonical state
- mark archived docs as active automatically
- create final decisions without PM approval
- run action automation
```
