# Hermes v2 ↔ Graphify Integration Plan

Status: PARTIALLY ACHIEVED — CLI sidecar/dashboard endpoints implemented; advanced query/import hardening remains
Owner: PM + opencode
Date: 2026-06-11
Scope: Add Graphify as read-only evidence graph engine behind Hermes v2, without replacing Hermes governance or Nous language layer.

---

## 0. Executive Decision

Graphify should be integrated as a sidecar evidence engine, not merged into Hermes core.

## Reconciliation 2026-06-25

Achieved evidence:

- Graphify helper library exists: `architecture/scripts/hermes/lib/graphify.ts`.
- Server endpoints exist for status, tree, report, query, build, and import paths.
- Dashboard Graphify tab exists in Svelte app.

Remaining:

- project-specific build reliability hardening, especially non-Node projects.
- richer graph query UX and evidence ranking.
- optional MCP/sidecar server integration remains deferred.

Target loop:

```txt
User
  → Nous
  → Hermes v2
  → Graphify
  → Hermes v2
  → Nous/LLM
  → User
```

Role split:

| Layer | Role |
|---|---|
| Nous | Understand language, intent, ambiguity, natural answer |
| Hermes v2 | Governance, PM gate, project/session routing, audit, dashboard, n8n control room |
| Graphify | Project graph, code map, relation query, architecture/callflow evidence |

Graphify is evidence provider only. It must not make PM decisions, execute code changes, bypass policy gates, or replace Hermes audit trail.

---

## 1. Why Integrate Graphify

Current Hermes import is too shallow:

```txt
slug + name + topics JSON
```

Expected dashboard import flow is more human:

```txt
choose project folder/path
  → scan project markers
  → build code graph
  → seed project metadata
  → make project queryable from chat
```

Graphify already provides most of the missing scanner/graph layer:

- Python CLI package: `graphifyy`
- command: `graphify`
- code extraction via tree-sitter AST
- outputs: `graph.json`, `GRAPH_REPORT.md`, `graph.html`
- optional MCP server: `python -m graphify.serve graphify-out/graph.json`
- query commands: `graphify query`, `graphify path`, `graphify explain`
- supports many project assets: JS/TS/PHP/SQL/Terraform/docs/PDF/image/video with extras

---

## 2. Integration Model

### Recommended Model: Sidecar CLI first, MCP later

Phase A should use Graphify CLI as a controlled child process.

```txt
Hermes dashboard import
  → Hermes validates path/scope
  → Hermes runs graphify in read-only mode
  → output goes to Hermes-managed project folder
  → Hermes stores metadata in DB
  → Hermes chat can query graph output
```

Do not start with shared HTTP MCP server. Keep it local and bounded first.

---

## 3. Proposed Storage Layout

For project slug `<slug>`:

```txt
hermes/projects/<slug>/graphify-out/
  graph.json
  GRAPH_REPORT.md
  graph.html
  manifest.json
```

Hermes DB keeps only project metadata and pointers:

```txt
projects.slug
project_topic_sources.topic
project_topic_sources.authority
project_topic_sources.boot_allowlist
```

Graphify artifacts stay file-based until proven stable.

---

## 4. Dashboard UX Target

Dashboard Control Room import card should evolve from metadata-only to:

```txt
[Choose Folder Project]
[or paste path]
[Scan Project]
[Build Graph]
[Import Project]
[Open Graph HTML]
[Ask Graph]
```

Minimum PM-friendly UX:

1. Select folder or paste path.
2. Hermes detects stack: JavaScript/TypeScript/PHP/Laravel/Prisma/etc.
3. Hermes shows preview:
   - slug
   - name
   - stack
   - markers
   - estimated files
   - Graphify available/not available
4. PM clicks Import.
5. Hermes runs Graphify read-only.
6. Dashboard shows success and graph links.

Browser limitation:

- Folder picker cannot expose full local path for security.
- Browser folder picker can read relative file names only.
- For true server-side scan, PM must paste a path inside allowed workspace root.

---

## 5. Backend Endpoint Plan

### E1 — Check Graphify Availability

```txt
GET /api/graphify/status
```

Returns:

```json
{
  "available": true,
  "version": "...",
  "python": "...",
  "installHint": "uv tool install graphifyy[mcp]"
}
```

### E2 — Preview Project Import

```txt
POST /api/projects/preview-path
```

Input:

```json
{
  "path": "D:\\App\\laragon\\www\\JS-Project\\my-monorepo"
}
```

Returns stack markers and safe import preview. No Graphify build yet.

### E3 — Import with Graphify

```txt
POST /api/projects/import-graphify
```

Input:

```json
{
  "path": "...",
  "slug": "my-monorepo",
  "name": "my-monorepo",
  "mode": "code-only",
  "noViz": false
}
```

Server action:

```txt
1. Validate path is inside workspace root or PM-approved allowlist.
2. Validate Graphify is installed.
3. Run graphify in read-only mode.
4. Store artifacts under hermes/projects/<slug>/graphify-out.
5. Upsert projects/project_topic_sources.
6. Write audit event.
```

### E4 — Query Graph

```txt
POST /api/graphify/query
```

Input:

```json
{
  "projectSlug": "my-monorepo",
  "question": "show auth flow"
}
```

Hermes calls:

```txt
graphify query "show auth flow" --graph hermes/projects/my-monorepo/graphify-out/graph.json
```

Returns evidence only. Hermes still applies governance and answer routing.

### E5 — Graph Notes Export (Obsidian-style)

```txt
POST /api/graphify/notes
```

Input:

```json
{
  "projectSlug": "my-monorepo",
  "mode": "code-map"
}
```

Server action:

```txt
1. Read graphify-out/graph.json and GRAPH_REPORT.md.
2. Generate Markdown notes under graphify-notes/.
3. Create backlinks between modules, routes, components, services, and callflows.
4. Keep notes as generated evidence artifacts, not canonical business truth.
```

Target layout:

```txt
hermes/projects/<slug>/graphify-notes/
  index.md
  modules/<module>.md
  routes/<route>.md
  components/<component>.md
  services/<service>.md
  callflows/<flow>.md
```

Purpose:

```txt
PM can browse code knowledge like an Obsidian vault, while Hermes/Nous can cite stable Markdown evidence instead of raw graph JSON only.
```

---

## 5b. Implementation Audit — 2026-06-11

Current code status:

| Plan item | Current implementation | Status | Gap / action |
|---|---|---|---|
| E1 `/api/graphify/status` | Exists in `hermes-v2-server.ts` and calls `checkGraphifyStatus()` | DONE_PARTIAL | Status reports graph node/edge counts, but does not expose `installHint` from plan yet. |
| E2 `/api/projects/preview-path` | Not present; closest is `/api/projects/import-path` | MISSING | Add preview-only endpoint so PM can inspect stack/slug before import/build. |
| E3 `/api/projects/import-graphify` | Not present; current endpoint is `/api/projects/build-graphify` | PARTIAL | Either add alias `/api/projects/import-graphify` or update dashboard/plan naming. Current build does not upsert project metadata. |
| E4 `/api/graphify/query` | Exists and calls `runGraphifyQuery()` | DONE_PARTIAL | Query is manual from Control Room; not auto-wired into chat evidence routing yet. |
| Graph report endpoint | `/api/graphify/report` exists | EXTRA_DONE | Good; plan should keep it. |
| Graph tree endpoint | `/api/graphify/tree` exists and serves `GRAPH_TREE.html` | EXTRA_DONE | Good; current implementation uses tree HTML instead of `graph.html`. |
| Artifact layout | Current: `graphify-out/graph.json`, `GRAPH_REPORT.md`, `GRAPH_TREE.html` | PARTIAL | Plan mentioned `graph.html`; update acceptance to allow `GRAPH_TREE.html`. |
| Path validation | `/api/projects/import-path` validates workspace root; `/api/projects/build-graphify` passes path directly to `runGraphifyBuild()` | RISK | Reuse `validateProjectPathImport()`/workspace boundary for Graphify build endpoint. |
| `.graphifyignore` enforcement | Not found in code | MISSING | Add preflight warning/block for large or sensitive projects without `.graphifyignore`. |
| Generated Markdown notes | Not found in code | MISSING | Add E5 Graph Notes Export to generate Obsidian-style MD vault from graph output. |
| Chat auto-retrieval | Not wired in `orchestrator`/Composer path | MISSING | Add route: project code question + graph exists -> query Graphify before broad RAG/search. |
| n8n/alerts | Not wired | HOLD | Keep G5 hold until local CLI stabilizes. |

Priority patch list:

1. Add `/api/projects/preview-path` as read-only preview.
2. Add `/api/projects/import-graphify` alias or rename current `/api/projects/build-graphify` behavior.
3. Add workspace-bound path validation to Graphify build.
4. Add `.graphifyignore` requirement/warning.
5. Add Graph Notes Export (`graphify-notes/*.md`) for Obsidian-style browsing.
6. Wire Graphify query into chat evidence routing after G0-G2 smoke passes.

---

## 6. Security Guardrails

Hard rules:

1. Graphify runs read-only.
2. Path must be inside workspace root by default.
3. No automatic processing of secrets paths unless allowlisted.
4. Respect `.gitignore` and optional `.graphifyignore`.
5. Do not expose shared Graphify HTTP server until PM approves.
6. Do not send docs/PDF/images to external model by default.
7. Start with code-only extraction or local backend only.
8. Audit every graph build and graph query.
9. Graphify output is evidence tier, not canonical truth.
10. Hermes policy gate remains before answer/execution.

Recommended first mode:

```txt
graphify <path> --no-viz
```

Optional later:

```txt
graphify <path> --mcp
python -m graphify.serve <graph.json>
```

---

## 7. Phases

### Phase G0 — Discovery / Local Install

Status: READY

Tasks:

- Verify Python 3.10+.
- Verify `uv` available.
- Install Graphify in isolated tool env.
- Run on a small test folder.
- Confirm outputs and command behavior on Windows PowerShell.

Commands:

```txt
uv tool install "graphifyy[mcp]"
graphify --version
graphify . --no-viz
```

Acceptance:

- `graphify` command available.
- `graphify-out/graph.json` generated.
- No source writes.

### Phase G1 — Hermes CLI Adapter

Status: PARTIAL_DONE

Tasks:

- [x] Add TypeScript adapter to call Graphify safely (`lib/graphify.ts`).
- [x] Timeout + max output handling for build/query.
- [ ] Redact command logs.
- [x] Return structured errors for unavailable Graphify.
- [ ] Add workspace-bound validation inside Graphify build path, not only metadata import path.

Acceptance:

- [x] Hermes can check Graphify status.
- [x] Failed Graphify install returns actionable error.
- [ ] Graphify build refuses paths outside workspace root.

### Phase G2 — Dashboard Import with Graphify

Status: PARTIAL_DONE

Tasks:

- [x] Add `Build Graphify` button.
- [ ] Add preview step (`/api/projects/preview-path`).
- [x] Add progress/toast state.
- [x] Save artifacts to `hermes/projects/<slug>/graphify-out`.
- [ ] Upsert project metadata during Graphify import, not only graph build.
- [ ] Add `/api/projects/import-graphify` alias/endpoint for plan-code naming alignment.

Acceptance:

- [x] PM can build graph by path.
- [ ] No manual topics JSON needed for normal path.
- [ ] Project appears in chat project selector after Graphify import.

### Phase G3 — Chat Evidence Query

Status: PARTIAL_DONE

Tasks:

- [x] Add `/api/graphify/query`.
- [ ] Hermes calls Graphify query for project questions when graph exists.
- [ ] Answer includes graph evidence summary.

Acceptance:

- [ ] Chat can answer architecture/code relation questions from graph automatically.
- [ ] Response keeps Hermes confidence/source metadata.

### Phase G3b — Graph Notes / Obsidian-Style Markdown

Status: NEW

Tasks:

- [ ] Add `generateGraphifyNotes()` adapter: graph.json + GRAPH_REPORT.md -> Markdown vault.
- [ ] Add `/api/graphify/notes` endpoint.
- [ ] Add Control Room button: `Generate MD Notes`.
- [ ] Store notes under `hermes/projects/<slug>/graphify-notes/`.
- [ ] Add generated index with backlinks to module/route/component/service/callflow notes.

Acceptance:

- PM can browse graph knowledge as Markdown notes.
- Notes do not include secrets or raw sensitive payloads.
- Notes are marked generated/evidence-tier, not canonical truth.

### Phase G4 — MCP Mode

Status: HOLD

Tasks:

- Evaluate `python -m graphify.serve`.
- Decide stdio vs HTTP.
- Add optional MCP registration.

Acceptance:

- No shared HTTP exposure without API key.
- Hermes can query graph via MCP tools if enabled.

### Phase G5 — n8n Integration

Status: HOLD

Tasks:

- Add n8n node/workflow for graph build status.
- Add alerts for graph build failure.
- Add scheduled update if PM approves.

Acceptance:

- Graph build failures appear in Alerts.
- No automatic rebuild unless PM allows.

---

## 8. Active Plans That Need Revision

### 8.1 `HERMES_CONTROL_ROOM_V2_SECURITY_GATED_PLAN.md`

Revision needed:

- Add Graphify as optional evidence engine in Control Room v2.
- Add endpoints:
  - `/api/graphify/status`
  - `/api/projects/preview-path`
  - `/api/projects/import-graphify`
  - `/api/graphify/query`
- Update Workflow 2 Project Onboarding / Import to use Graphify path instead of metadata-only JSON.
- Add Graphify artifact storage to acceptance criteria.

Why:

Current plan says project onboarding/import exists, but actual import is metadata-only. Graphify becomes the missing scanner/graph layer.

### 8.2 `PLAN_IMPLEMENTASI_N8N_UI_AF_2026-06-09.md`

Revision needed:

- Add item G: Graphify-backed Project Import UX.
- Update Dashboard file list to include graph status/import UI.
- Update testing checklist:
  - Graphify unavailable path
  - import by path success
  - graph query success
  - large project timeout/error handling
- Keep Performance Metrics E separate.

Why:

This plan currently tracks n8n/UI A-F, but import UX is now a first-class dashboard feature.

### 8.3 `HERMES_NOUS_CYCLE_MASTER_PLAN.md`

Revision needed:

- Add Graphify as evidence source under Hermes, not a separate decision layer.
- Replace part of “scanner PHP/Laravel gap” with Graphify evaluation.
- Add routing rule:

```txt
project question + graph exists → Hermes queries Graphify before broad RAG/search
```

Why:

The plan says PHP/Laravel scanner is a gap. Graphify may cover much of that via tree-sitter/PHP support.

### 8.4 `HERMES_SECURITY_BACKUP_DEPLOY_HARDENING_PLAN.md`

Revision needed:

- Add Python/uv/Graphify supply-chain review.
- Add allowed execution policy for sidecar CLI.
- Add artifact backup policy for `graphify-out/`.
- Add `.graphifyignore`/secret exclusion requirement.

Why:

Graphify adds a Python dependency and generated artifacts. Security plan must cover install, update, ignore, and backup posture.

### 8.5 Root `HERMES_NOUS_CYCLE_FLOW_PLAN_2026-06-09.md`

Revision needed:

- Insert Graphify into flow:

```txt
SINYAL BACA = Nous + Hermes + Graphify evidence if graph exists
```

- Clarify Graphify is evidence graph, not PM gate, not executor.

Why:

The conceptual flow currently has Hermes as deterministic evidence holder. Graphify should become a sub-engine under Hermes evidence retrieval.

---

## 9. Plan Impact Summary

| Plan | Change Type | Priority |
|---|---|---|
| Control Room v2 | Project import/onboarding endpoint redesign | P0 |
| n8n/UI A-F | New dashboard import UX item | P1 |
| Nous Cycle Master | Evidence routing update + scanner gap revision | P0 |
| Security/Backup/Deploy | Python sidecar + artifact + supply-chain policy | P0 |
| Root Flow Plan | Conceptual flow update | P1 |

---

## 10. Open Decisions for PM

| Decision | Recommendation |
|---|---|
| Install Graphify now? | Yes, local only, isolated via `uv tool install` |
| Use Graphify as default import backend? | Yes after G0/G1 smoke pass |
| Allow docs/PDF/image semantic extraction? | No for first phase; code-only first |
| Allow shared MCP HTTP server? | No; hold until local CLI stable |
| Commit `graphify-out/`? | No initially; keep generated local until size/security review |
| Use `.graphifyignore`? | Yes, required before large project scan |
| Generate Obsidian-style Markdown notes? | Yes, but store under `graphify-notes/` as generated evidence, not canonical docs |

---

## 11. First Pilot Recommendation

Pilot target:

```txt
D:\App\laragon\www\JS-Project\my-monorepo
```

Steps:

```txt
1. Install Graphify via uv.
2. Run Graphify on my-monorepo in code-only/no-viz mode.
3. Store output under hermes/projects/my-monorepo/graphify-out.
4. Add dashboard status display.
5. Add one query button/test.
6. Generate `graphify-notes/` Markdown vault from graph output.
7. Compare answer quality vs current Hermes search.
```

Success criteria:

- Import no longer requires manual topics JSON.
- Chat can answer “show auth/RBAC/payment flow” with graph evidence.
- PM can browse generated Markdown notes like an Obsidian-style code map.
- Hermes still blocks high-risk execution.
- No secrets are exposed in graph output or generated notes.
- Typecheck and tests pass.

---

## 12. Non-Goals

- Do not rewrite Graphify in TypeScript.
- Do not replace Hermes memory DB with graph.json.
- Do not expose Graphify HTTP server publicly.
- Do not enable autonomous code execution.
- Do not use Graphify output as canonical business decision evidence without Hermes review.

---

## 13. Final Recommendation

Adopt Graphify as a read-only sidecar evidence graph engine.

Short version:

```txt
Nous = bahasa
Hermes = governance/router/audit
Graphify = graph evidence/code map
```

This closes the import/project scanner gap without forcing Hermes to build a graph engine from scratch.
