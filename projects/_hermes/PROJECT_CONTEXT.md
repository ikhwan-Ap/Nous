# Hermes v2 — Project Context (_hermes)

**Slug:** `_hermes`
**Type:** framework / agent runtime + governance (Composer) + Graphify
**Role:** self-evolving, graph-native, multi-project platform. SmartPOS (`my-monorepo`) is the proving ground, not the product.

## What this project IS
- The Hermes v2 runtime: advisor/composer pipeline, memory (Postgres), signal routing, dashboard.
- Governance seam: policy gates, action_gate, mission boundary, evidence promotion.
- Graphify integration: code-graph as composer evidence candidate.

## Knowledge layers (canonical — see artifact-lifecycle brief)
1. **Runtime spool** → `Hermes/evidence/`, `Hermes/tmp/` — raw, regenerable, gitignored.
2. **DB archive** → Postgres `assistant_knowledge` / `assistant_feedback` / `signal_audit_trail` — durable, queryable, project-scoped.
3. **Curated MD bridge** → `projects/<slug>/business_flow_briefs/`, `md_validation/clean_summaries/`, `registry_split/domains/` — what the composer evidence pipeline can actually read.
4. **Framework docs** → `docs/guides/`, `docs/plans/` — product/architecture docs, not per-project evidence.

## Why _hermes has a project folder
Dashboard registry already carries slug `_hermes`. This folder gives the framework its own curated evidence bridge so composer can answer Hermes-architecture questions instead of scattering them across docs/ and Hermes/evidence/.

## Pointers
- Registry: `config/project-profiles.json`
- Gates: P-003 global; per-project gates in project-profiles.json
- Dashboard: `architecture/scripts/hermes/dashboard/`
- Server: `architecture/scripts/hermes/hermes-v2-server.ts`
