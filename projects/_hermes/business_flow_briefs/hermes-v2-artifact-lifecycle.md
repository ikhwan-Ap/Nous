# Brief: Hermes v2 Artifact Lifecycle

**Domain:** framework / governance
**Status:** canonical (PM-approved 2026-06-21)

## Problem
Artifacts were piling into `Hermes/` (raw tool outputs, 99 files / 3MB in `tool-outputs/`) with no clear "when does this become an achievement". Folder sprawl: `Hermes/evidence/`, `projects/<slug>/`, `docs/`, plus empty scaffolds `data/projects/` and `config/projects/`. Hermes v2 already has Postgres — the durable archive is the DB, not files.

## The four layers (do NOT collapse into one)

### 1. Runtime spool — `Hermes/evidence/`, `Hermes/tmp/`, `Hermes/registry/`
- Raw MCP/composer/tool/advisor JSON output.
- Regenerable. Debug/replay/trace material only.
- **gitignored.** Never the final home of anything.

### 2. DB archive — Postgres (canonical learning)
- `assistant_knowledge` — curated answers, project-scoped via `project_id`, with `confidence` / `trust_label` / `evidence` (jsonb) / `sources`.
- `assistant_feedback` — corrections, challenges, reuse, rejects.
- `signal_audit_trail`, `workspace_sessions`, `llm_metrics` — runtime evidence, project-scoped.
- This is where an artifact "becomes an achievement": promote → row, not a markdown file.
- Tools: `record_answer_learning`, `promote_to_evidence`, `storeKnowledge` / `storeFeedback`.

### 3. Curated MD bridge — `projects/<slug>/`
- `business_flow_briefs/`, `md_validation/clean_summaries/`, `registry_split/domains/`.
- The ONLY paths the composer evidence pipeline actually reads (compose_context → synthesize_with_role). Files outside these get `evidenceCount: 0`.
- Human-readable curated summaries, git-tracked. NOT raw bulk.

### 4. Framework docs — `docs/`
- `docs/guides/` (how things work), `docs/plans/` (active plans; finished → `docs/plans/archive/`).
- Product/architecture docs. Not per-project evidence.

## Promotion flow
```
raw run        → Hermes/evidence/<slug>/...        (gitignored)
   ↓ worth keeping as learning
curated answer → assistant_knowledge / feedback    (DB, project-scoped)
   ↓ needs to feed composer
bridge summary → projects/<slug>/business_flow_briefs/*.md  (git)
   ↓ explains the framework itself
product doc     → docs/guides|plans/*.md            (git)
```

## Rules
- Raw bulk JSON never goes to git.
- DB is canonical for learning/achievement, scoped by `project_id`.
- Composer can't read DB or source directly — curated MD bridge is mandatory for evidence.
- `data/projects/` and `config/projects/` are empty legacy scaffolds; `config/project-profiles.json` is the live registry.
- Every registry slug (`_hermes`, `my-monorepo`, `festivia`) should eventually have a `projects/<slug>/` bridge so multi-project evidence isn't lopsided.

## Current state (2026-06-21)
- `my-monorepo`: knowledge 967, feedback 1213, sessions 92, signals 121 — mature.
- `festivia`: feedback 5, rest 0 — new, bridge empty.
- `_hermes`: all 0 in DB — this folder is the first curated bridge for the framework itself.
