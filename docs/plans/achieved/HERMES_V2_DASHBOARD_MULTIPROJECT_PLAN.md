# Hermes v2 Dashboard — Multi-Project Refactor Plan

**Status:** ACHIEVED FOR MVP — multi-project routing implemented; Festivia graphify limitations may remain project-specific
**Owner:** PM (Ikhwan) + Nous (executor)
**Started:** 2026-06-21
**Backup:** `docs/plans/backup-pre-multiproject-20260621-003127.sql` (full pg_dump, 4792 lines, restore via `psql "$HERMES_DATABASE_URL" < file`)

---

## Problem

Hermes v2 dashboard is **multi-project** (slug-based), not SmartPOS-only. Proven: `projects` table has 5 rows (`_hermes`, `my-project`, `manual-test`, `my-monorepo`, `festivia`). But dashboard data fetch / display is NOT consistently project-scoped:

- `/api/smoke/summary` → HARDCODED `'my-monorepo'`
- `/api/memory/stats`, `/api/memory/analytics` → use global `activeProjectSlug`
- `/api/projects/build-graphify`, `/api/projects/import-graphify` → use corrupted `env.HERMES_ROOT` + sibling fallback
- Graphify FAILED on Festivia → build-stage error, NOT data corruption (festivia row exists in DB, 0 child rows)

### Root cause: corrupted env
`.env` has correct `HERMES_ROOT=D:\App\laragon\...` but `source .env` in bash eats backslashes → `D:ApplaragonwwwJS-Projecthermes`. Used raw in **49 places** in `hermes-v2-server.ts`. `existsSync('D:foo')` returns true on Windows (drive-relative resolve) → silent wrong paths.

---

## Safety (verified 2026-06-21)

**Data is SAFE.** Schema is multi-project by design:
- 14 tables use `project_id` FK → `projects.id`
- 1 table (`signal_audit_trail`) uses `project_slug` directly
- SmartPOS data: events=5, assistant_knowledge=937, authority_edges=108 — all scoped to `my-monorepo` project_id
- Festivia: row exists, 0 child rows (Graphify never completed insert)

**No destructive ops in this plan.** No DROP/ALTER/DELETE/bulk-UPDATE. Only: JSON config additions, additive path-resolution functions, query-param support on endpoints.

---

## Registry shape (config/project-profiles.json)

```json
{
  "my-monorepo": {
    "label": "SmartPOS / my-monorepo",
    "root": "D:/App/laragon/www/JS-Project/my-monorepo",
    "stack": "node",
    "graphifyPath": null,
    "smokeChecklist": "Hermes/restaurant-runtime-recovery/MANUAL_SMOKE_CHECKLIST.md",
    "runtimeProbe": "scripts/reports/runtime-probe/summary.json",
    "keywords": ["smartpos", "..."]
  },
  "festivia": {
    "label": "Festivia",
    "root": "D:/App/laragon/www/festivia",
    "stack": "laravel",
    "graphifyPath": null,
    "smokeChecklist": null,
    "runtimeProbe": null,
    "keywords": ["festivia"]
  }
}
```

Existing `loadProjectProfiles()` overlay infra already merges this over defaults. Adding `root`/`stack`/`graphifyPath`/`smokeChecklist`/`runtimeProbe` fields.

---

## 5-Step Gradual Rollout

Each step: verify SmartPOS dashboard still works before next. Commit per step.

### STEP 1 — Registry data (ZERO RISK)
- [ ] Add `config/project-profiles.json` with `root` + metadata for my-monorepo + festivia
- [ ] Verify `listKnownProjects()` still returns both
- No server code touched yet

### STEP 2 — Path resolution (LOW RISK)
- [ ] Add `projectRoot(slug)` in `lib/domain.ts` reading registry `root`
- [ ] Add `projectMeta(slug)` accessor for smokeChecklist/runtimeProbe/graphifyPath
- [ ] `smartposRepoRoot()` kept, internally → `projectRoot('my-monorepo')`
- [ ] Replace corrupted `env.HERMES_ROOT` filesystem uses with valid resolution
- Auto-fixes: Smoke empty, Control Room import bug
- [ ] Verify: Smoke shows 102 checklist + 4 routes for SmartPOS

### STEP 3 — Endpoint project-scoping (LOW RISK)
- [ ] `/api/smoke/summary?projectSlug=` (default activeProject), drop hardcoded my-monorepo
- [ ] `/api/memory/stats?projectSlug=`, `/api/memory/analytics?projectSlug=`
- [ ] Graphify build/import use `projectRoot(slug)` not hardcode
- [ ] SmartPOS frontend always sends slug=my-monorepo → identical behavior
- [ ] Verify: SmartPOS tabs unchanged; festivia slug routes to festivia root

### STEP 4 — Frontend switcher (MEDIUM RISK)
- [ ] Project dropdown in dashboard header
- [ ] Each tab fetch passes currentProject
- [ ] localStorage persists last choice; default = server activeProject
- [ ] Verify: switch project → all tabs refetch; SmartPOS default intact

### STEP 5 — Graphify Festivia diagnosis (ANALYSIS)
- [ ] Reproduce Graphify build on festivia (Laravel/PHP stack)
- [ ] Diagnose: path / AST parser / repo size / write-path
- [ ] Fix root cause
- [ ] Verify: festivia graph builds OR clear documented limitation

---

## Out of scope (separate tasks, noted for later)
- dashboard.js monolith split → modules (P1, separate)
- LLM Metrics writer (total=0, instrumentation issue)
- Health humanize (RED/YELLOW/GREEN)
- Smoke action buttons (checklist write + run + audit trail signal)
- DB Storage modernize
- Chat repair
- Memory Graph vs Graphify docs
- Status/plan tracker tab (anti-amnesia)
- Composer judge "too lenient" deep dive

---

## Progress Log
- 2026-06-21 00:31 — Plan created. DB snapshot taken. Festivia confirmed at D:/App/laragon/www/festivia (Laravel). Starting Step 1.
- 2026-06-21 01:00 — Steps 1-4 verified end-to-end:
  - Step 1: `config/project-profiles.json` overlay loads 3 projects (`my-monorepo`, `_hermes`, `festivia`).
  - Step 2: `domain.ts` exports `projectRoot/projectProfile/resolveProjectFile`. `hermesRepoRoot()` uses `fileURLToPath(import.meta.url)` (corrupt env immune). Probe confirmed all roots resolve to existing dirs.
  - Step 3: smoke endpoints scoped via `?projectSlug=`, hardcoded `'my-monorepo'` removed.
  - Step 4: dashboard header dropdown + `currentProject()`. localStorage `hermesActiveProject`. CSS appended.
- 2026-06-21 01:10 — Step 5 root-cause work:
  - Bug A (FIXED): graphify workspace guard required sibling-of-Hermes only. Now also accepts any registered `projectRoot`.
  - Bug B (POLICY): `.graphifyignore` required for projects > 100 files. Wrote `.graphifyignore` for festivia (Laravel + Modules). Build returned status 200, 6044 nodes / 10652 edges parsed from stdout.
  - Bug C (HIDDEN, FIXED): Graphify CLI writes output to `<scan-path>/graphify-out/`, NOT to `cwd`. Hermes was reading from `hermes/projects/<slug>/graphify-out/` → empty. Real graph for festivia was sitting at `D:/App/laragon/www/festivia/graphify-out/graph.json` (6.2 MB) the whole time. This is the actual reason Graphify "felt mangkrak" for months.
  - Fix: `graphifyOutDir(slug)` resolves to `<projectRoot>/graphify-out/` when registered, falls back to legacy `hermes/projects/<slug>/graphify-out/`. `runGraphifyBuild` cwd switched to `resolvedProjectPath`. Stdout-parse fallback added: when graphify says "no topology changes", read graph.json directly for nodes/edges count. `checkGraphifyStatus` and report/tree endpoints in server use new resolver.
  - Verify: `/api/graphify/status?projectSlug=festivia` → `{ nodes: 6044, edges: 10652 }`. Query endpoint returns BFS traversal results.
- 2026-06-21 01:25 — Graphify CLI capability research:
  - Graphify v0.8.37 has 30+ subcommands. Hermes uses 5: `update`, `query`, `tree`, `--version`, `extract` (indirect).
  - Untapped that matter for Hermes: `affected "X"` (reverse impact), `explain "X"` (node + neighbors plain-language), `path A B` (shortest path 2 nodes), `watch <path>` (auto-rebuild on file change), `hook install` (git post-commit auto-rebuild), `merge-graphs` (multi-repo unified graph), `global add/remove/list` (`~/.graphify/global-graph.json` cross-repo super-graph), `export callflow-html` (Mermaid architecture diagram), `save-result` (Q&A memory feedback loop), `install --platform hermes` (official Hermes integration target).
  - Implication: Hermes can stop polling/manual-trigger, get auto-fresh graphs (watch+hook), and gain cross-project queries (global graph). Roadmapped, not built yet.
- 2026-06-21 01:30 — Festivia graph noise observed: `vendors.bundle.js` from `src/view_template/vendors/` got scanned despite `.graphifyignore`. Pattern needed: `**/vendors/`, `*.bundle.js`, `*.min.js`, `src/view_template/`. Add to ignore preset later (Tier 2 work).

## Steps marked DONE
- Step 1 ✓
- Step 2 ✓
- Step 3 ✓
- Step 4 ✓
- Step 5 ✓ (3 bugs root-caused and fixed; Festivia builds & queries)

## Tier 2 — Graphify zero-config onboarding (seam-first, dinamis)

**Goal:** project baru cukup taro `{ "<slug>": { "root": "..." } }` di registry, Graphify langsung jalan dengan ignore yang tepat. Tidak ada manual `.graphifyignore` per project, tidak ada hardcode stack. Tetap pragmatis (solo dev), tidak premature (gak nyalain watcher persisten sebelum ada trigger).

### Lubang yang ditutup
1. **1-repo = 1-stack salah buat monorepo.** SmartPOS = node-monorepo (Next admin + node backend). Festivia = laravel + asset bundle Vite. Satu label gak nutup.
2. **Preset statis tidak bisa di-extend.** Tiap project punya noise unik (festivia `src/view_template/`, smartpos `packages/*/dist`). Tanpa overlay, harus edit preset global atau bikin `.graphifyignore` manual.
3. **Gak ada acceptance criteria.** "Auto-detect" tanpa test = regresi senyap.
4. **Tidak ada freshness signal.** Graph 3 minggu lalu kelihatan sama valid-nya dengan graph hari ini → akar "mangkrak berbulan-bulan".
5. **Tier 3 watch/hook premature.** N watcher proses persisten di server 3.4GB tanpa trigger jelas = burn budget.

### Subtask

#### 2.1 detectStack(projectPath) → {stack, confidence, signals[]}
Fingerprint-based. Log alasan eksplisit (mis. `composer.json + livewire/livewire dep → laravel-livewire`).
- AC: 3 project existing terdeteksi benar:
  - my-monorepo → `nextjs-monorepo` (turbo.json/pnpm-workspace + apps/admin Next)
  - festivia → `laravel` atau `laravel-vue` (artisan + composer.json)
  - _hermes → `nodejs-generic` (package.json, no Next)
- AC: signals array tampil di response build/import untuk audit.

#### 2.2 Preset library 7 stack (base layer) — DONE
`config/graphify-presets/{laravel-livewire,laravel-vue,laravel,nextjs-monorepo,nextjs,nodejs-generic,default}.gitignore`.

#### 2.3 Resolution order — DONE
`<projectRoot>/.graphifyignore` > `profile.stack` preset > `detectStack()` preset > `default`.

#### 2.4 Preset OVERLAY (extraIgnore) — DONE
Registry punya `profile.extraIgnore: string[]` opsional (field di `ProjectProfile`, loader merge dari `project-profiles.json`).
`applyExtraIgnore()` tulis pattern idempotent ke `<projectRoot>/.graphifyignore` di antara marker `# >>> hermes:extraIgnore (managed)` / `# <<<`, preserve rule user di luar marker. Re-run = replace blok managed, gak duplikat.
Catatan native: Graphify 0.15 `update` TIDAK punya `--exclude` (hanya `detect`/`scope`/`detect-incremental`). Jadi overlay = file-based (`.graphifyignore`) yang `update` baca — pola benar (Linguist `.gitattributes` / semgrep precedent).
- AC: festivia `**/vendors/`, `src/view_template/`, `*.bundle.js` masuk overlay project, bukan ngotori preset laravel global.
- AC: smartpos `packages/*/dist` masuk overlay.
- Wired di 2 callsite `runGraphifyBuild` (build + import endpoint), lewatin `profile.extraIgnore`.

#### 2.5 Minimal profile shape — DONE
`{ "<slug>": { "root": "/abs/path" } }` cukup. label auto = capitalize(slug). stack auto = detectStack.

#### 2.6 autoWriteGraphifyIgnore opt-in — DONE
Body flag `autoWriteGraphifyIgnore: true` saat build → preset+overlay ditulis ke `<projectRoot>/.graphifyignore`. Tidak overwrite kalau file sudah ada.

#### 2.7 Freshness signal (anti-pikun) — DONE (native + derived)
`/api/graphify/status?projectSlug=` balikin field: `builtAt` (mtime graph.json), `ageHours`, `freshness: "fresh" | "stale" | "missing"` (stale > 7 hari / 168h), plus `lifecycleStale`+`lifecycleReason` dibaca dari native `.graphify/branch.json` (field `stale`/`staleReason`/`lastAnalyzedHead` bawaan 0.15).
Tidak perlu tulis `.last-built` manual — native lifecycle metadata sudah ada. Threshold 7d (Nx precedent).
Dashboard Graphify + Scanner card tampil badge fresh/stale/missing.
- AC TERPENUHI (smoke 3 project 2026-06-21): `_hermes` → `missing` (belum build); `my-monorepo` → `stale` age 234h; `festivia` → `fresh` age 12.7h. Tiga state ke-trigger natural, bukan dummy.

#### 2.8 Monorepo seam — SUPERSEDED by native 0.15
Graphify 0.15 punya native `scope` (auto/committed/tracked/all), `merge-graphs`, `clone`. Manual `subRoots[]` overlay tidak diperlukan untuk MVP — `update --scope tracked` sudah nge-skip noise via git-tracked file set. `subRoots[]` field tetap boleh ada di registry untuk future ignore-fingerprint, tapi bukan executor manual.
- Status: tidak dikerjakan manual; pakai native scope. Re-evaluasi kalau butuh true multi-graph (Tier 3).

#### 2.9 Scanner tab MVP (read-only) — DONE
`lib/scanners.ts`: surface `<projectRoot>/scripts/reports/*.json` ke dashboard. 2 shape auto-detect (`flat-findings` = {findings[]}, `route-violations` = {results[].violations[]}), severity normalization (CRITICAL/HIGH/MEDIUM/LOW/INFO), scanner-id whitelist (buang advisor/payload/submit noise), severity filter + limit.
Endpoint: `GET /api/scanners?projectSlug=` (list) + `&id=&severity=&limit=` (detail).
Dashboard tab "Scanners" (sebelah Graphify): KPI 6 card, grid card per scanner (click → detail tabel findings dgn severity color + file:line/route + issue + message), badge merah jumlah critical+high.
- AC TERPENUHI (smoke 2026-06-21): my-monorepo 12 reports C:20 M:133 L:319; `_hermes`/festivia 0 (scoped benar, gak bocor). role-contract ROUTE_KIND_MISMATCH + rbac-event-gate S4_EVENT findings tampil real.
- Read-only by design: TIDAK jalanin scanner (itu toolchain tiap project). No run-button MVP.

#### 2.10 Safety quick wins — PARTIAL
- `.github/dependabot.yml` DONE: npm + github-actions ecosystem, weekly, grouped patch/minor, graphify major di-ignore (pinned deliberately), label dependencies/supply-chain.
- Backlog (belum): `npm audit signatures` di CI, OSSF Scorecard ≥7.0, Socket.dev, skill manifest schema, cosign keyless skill sign (roadmap).

### Out of scope Tier 2 (tetap di Tier 3)
- `watch` per project (proses persisten — tunggu trigger nyata).
- `hook install` (butuh permission tulis di repo target — opt-in eksplisit).
- `merge-graphs` / `global add` cross-project query (native ADA di 0.15, tapi belum di-wire ke dashboard).
- `affected` / `explain` di dashboard.
- Scanner run-button (sekarang read-only; jalanin scanner = toolchain project).

---

## Tier 3 (advanced Graphify, queued — butuh trigger)
- `watch`: nyala saat user buka project di dashboard, mati saat tab ditutup. Bukan daemon permanen.
- `hook install`: opt-in per project lewat tombol UI, bukan auto-install.
- `affected "X"` & `explain "X"` exposed di Graphify tab + composer audit context.
- `merge-graphs` + `global add` untuk cross-project queries.
- `export callflow-html` Mermaid view alongside Tree HTML.
