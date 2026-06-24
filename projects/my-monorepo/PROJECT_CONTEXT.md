# Project Context — my-monorepo

## Project Identity

| Field | Value |
|---|---|
| Project slug | my-monorepo |
| Project type | POS/ERP SaaS monorepo |
| Source repo | `D:/App/laragon/www/JS-Project/my-monorepo` |
| Mapping source | `my-monorepo/md_mapping` |
| Hermes status | Phase 0 trial |

## Project Summary

Project ini adalah sistem POS/ERP SaaS yang berkembang melalui banyak gelombang dokumentasi dan agent work.

Menurut `md_mapping/INDEX.md`, project memiliki:

```txt
1089 MD files total
~275 active/relevant files
~800+ archived/historical files
10 evolution waves
```

## Evolution Model

Project tidak berkembang linear. Mapping menjelaskan 10 gelombang:

```txt
1. Pondasi
2. Eksekusi
3. Stabilisasi
4. Multi-Agent Work
5. Hardening
6. Notification System
7. Financial & Tax
8. Platform & Billing
9. Recovery & Polish
10. Framework Migration
```

## Current Hermes Strategy

Hermes tidak membaca 1089 MD mentah sebagai kebenaran.

Hermes memakai `md_mapping` sebagai:

```txt
- pre-classified evolution corpus
- context loading strategy
- active/archive separation
- authority candidate source
- risk/pending decision source
```

## Current Source Priority

Untuk trial ini:

```txt
1. my-monorepo/md_mapping/HERMES_CONTEXT.md
2. my-monorepo/md_mapping/ACTIVE.md
3. my-monorepo/md_mapping/TIMELINE.md
4. my-monorepo/md_mapping/WHY.md
5. my-monorepo/md_mapping/INDEX.md
6. my-monorepo/md_mapping/ARCHIVED.md
7. Other MD files only when task-specific
```

## Current Constraint

Belum boleh:

```txt
- RAG dari semua MD mentah
- auto-canonicalization
- auto-final decision
- action automation
- CNS runtime
```

Boleh:

```txt
- summarize mapping
- build project memory
- identify active docs
- identify pending decisions
- identify risks
- prepare exact inventory plan
- prepare safety scan plan
```
