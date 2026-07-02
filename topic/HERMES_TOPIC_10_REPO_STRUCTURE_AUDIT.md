# HERMES_TOPIC_10 — Repository Structure Audit & Cleanup

**Date:** 2026-07-01
**Status:** UPDATED_FOLLOW_UP
**Scope:** Hermes repo hygiene
**Artifact:** TOPIC-10
**Parent:** HERMES_TOPIC series (topic/)

---

## 1. Problem Statement

Repo grown organically sebagai lab experiment. Banyak folder/file yang:
- Duplikat purpose
- Leftover dari eksperimen
- Tidak jelas source vs runtime vs docs
- Pollute root level

**Goal**: Clean structure tanpa break running system.

---

## 2. Current State Inventory

### Root Files (51 files)

| Category | Files | Action |
|----------|-------|--------|
| **CONFIG (keep)** | `.env`, `.env.example`, `.gitignore`, `.clineignore`, `package.json`, `package-lock.json`, `tsconfig.json`, `vite.config.ts`, `svelte.config.js`, `tailwind.config.js`, `postcss.config.js` | ✅ Keep |
| **AGENT INSTRUCTIONS** | `AGENTS.md`, `CLAUDE.md` (duplicate!), `.claude/`, `.cline/`, `.clinerules/` | ⚠️ Dedupe |
| **GOVERNANCE DOCS** | `ACTIVE_STATE.md`, `AGENT_CONTROL_LEDGER.md`, `FINAL_DECISIONS.md`, `HERMES_DASHBOARD.md`, `PM_DECISION_QUEUE.md`, `RISK_REGISTER.md`, `TASK_LEDGER.md` | ⚠️ Move to `docs/governance/` |
| **STARTUP SCRIPTS** | `*.bat` (8 files) | ⚠️ Move to `scripts/` |
| **DOCKER** | `Caddyfile`, `Dockerfile`, `docker-compose.*.yml` | ⚠️ Move to `docker/` or `infra/` |
| **TMP/TRASH** | `tmp-*.mjs`, `tmp-*.json`, `tmp-*.log`, `tmp_*.py`, `git-status.txt`, `hermes-server.err`, `hermes-server.log`, `phase4-verification.cjs`, `import-accounts.cjs`, `.n8n-workflow-imported*` | 🗑️ DELETE or `.gitignore` |
| **MISC** | `index.html` (svelte entry), `NOUS-GATEWAY-README.md` | Keep / move |

### Root Directories (26 dirs)

| Dir | Files | Purpose | Verdict |
|-----|-------|---------|---------|
| `.claude/` | 1 | Claude agent config | ✅ Keep (standard) |
| `.cline/` | 7 | Cline agent config | ✅ Keep |
| `.clinerules/` | 3 | Cline rules | ✅ Keep |
| `.github/` | 1 | GitHub workflows | ✅ Keep |
| `.graphify/` | 2 | Graphify tool state | ✅ Keep (tool-specific) |
| `.hermes/` | **25,278** | **Runtime data** (runs/) | ⚠️ Should be in `.gitignore` |
| `ApplaragonwwwJS-Projecthermes/` | 1 | **TRASH** — path leak | 🗑️ DELETE |
| `architecture/` | 229 | **MAIN SOURCE** (hermes v2) | ✅ Keep — **rename?** |
| `archive/` | 12 | Old docs/plans | ✅ Keep |
| `audit/` | 2 | Audit plans | ⚠️ Merge into `docs/audits/` |
| `config/` | 12 | Runtime configs | ✅ Keep |
| `data/` | 10 | Runtime data | ⚠️ Move to `.hermes/` or gitignore |
| `docs/` | 155 | Documentation | ✅ Keep |
| `drafts/` | 10 | WIP docs | ⚠️ Merge into `docs/drafts/` |
| `framework/` | 11 | Compat layer (nearly empty) | 🗑️ DELETE or merge |
| `graphify-out/` | 1 | Tool output | ⚠️ Gitignore |
| `Hermes/` | 456 | Evidence/registry data | ⚠️ Rename to `evidence/` or merge |
| `projects/` | 2,413 | Multi-project data | ⚠️ Gitignore (runtime) |
| `public/` | 0 | Empty | 🗑️ DELETE |
| `runtime-config/` | 16 | Alt config (SOUL.md etc) | ⚠️ Merge into `config/` |
| `scripts/` | 10 | Utility scripts | ✅ Keep |
| `skills/` | 2 | Skills (mostly empty) | ✅ Keep — expand |
| `src/` | 44 | Svelte dashboard | ✅ Keep |
| `tmp/` | 111 | **Experiment trash** | 🗑️ DELETE (or gitignore) |
| `tools/` | 1 | One-off tool | 🗑️ DELETE or merge |
| `topic/` | 5 | Topic discussions | ✅ Keep |

---

## 3. Key Issues

### Issue A: Source Code Location Confusion
```
architecture/scripts/hermes/    ← 229 files, ACTUAL hermes v2 source
src/                            ← 44 files, svelte dashboard
framework/                      ← 11 files, compat shim (dead?)
```
**Problem**: `architecture/scripts/hermes/` is weird path for main source.

### Issue B: Duplicate Governance Docs
```
Root:           AGENTS.md, CLAUDE.md (identical!)
                ACTIVE_STATE.md, TASK_LEDGER.md, etc.
docs/governance/  (exists but underused)
```
**Problem**: Root is polluted with docs that belong in `docs/`.

### Issue C: Runtime Data in Git
```
.hermes/         25,278 files (runs/)
Hermes/evidence/ advisor runs, tool outputs
projects/        2,413 files (multi-project state)
data/            compression-cache, gate state
tmp/             111 experiment files
```
**Problem**: Runtime/generated data should be gitignored, not tracked.

### Issue D: Dead/Orphan Folders
```
ApplaragonwwwJS-Projecthermes/  ← path leak, trash
public/                          ← empty
framework/compat/                ← seems dead
tools/                           ← 1 file
```

### Issue E: Config Fragmentation
```
config/           ← main configs
runtime-config/   ← SOUL.md, skills/, scripts/
.env, .env.example
```

---

## 4. Proposed Structure (Target)

```
hermes/
├── .claude/                    # Agent configs (standard)
├── .cline/
├── .clinerules/
├── .github/
├── .hermes/                    # Runtime data (GITIGNORED)
│   ├── runs/
│   ├── evidence/               # ← move from Hermes/evidence/
│   ├── registry/               # ← move from Hermes/registry/
│   └── projects/               # ← move from projects/
│
├── config/                     # All configs consolidated
│   ├── hermes-llm.json
│   ├── pipeline-presets.json
│   ├── project-profiles.json
│   ├── commands/               # Declarative commands (future)
│   ├── skills/                 # Skills (future, or keep root skills/)
│   └── SOUL.md                 # ← move from runtime-config/
│
├── docs/                       # All documentation
│   ├── governance/             # ← move root governance .md here
│   ├── research/
│   ├── handoffs/
│   ├── plans/
│   ├── audits/                 # ← merge audit/
│   ├── guides/
│   └── archive/                # ← merge archive/
│
├── infra/                      # Docker, deployment
│   ├── Dockerfile
│   ├── Caddyfile
│   └── docker-compose.*.yml
│
├── scripts/                    # Utility scripts
│   ├── *.bat                   # ← move from root
│   ├── *.ps1
│   └── maintenance/
│
├── src/                        # Svelte dashboard
│   └── ...
│
├── server/                     # ← RENAME from architecture/scripts/hermes/
│   ├── hermes-v2-server.ts
│   ├── hermes-mcp-server.ts
│   ├── lib/
│   ├── mcp/
│   ├── http/
│   └── routes/
│
├── skills/                     # Skills definitions
│   └── devops/
│
├── topic/                      # Structured discussions
│   └── HERMES_TOPIC_*.md
│
├── AGENTS.md                   # Keep ONE at root (delete CLAUDE.md dupe)
├── package.json
├── tsconfig.json
├── vite.config.ts
├── index.html
└── README.md                   # (create if missing)
```

---

## 5. Migration Plan (Phased)

### Phase 0: Immediate Cleanup (No Risk)
```bash
# Delete obvious trash
rm -rf "ApplaragonwwwJS-Projecthermes/"
rm -rf "public/"
rm -f CLAUDE.md                           # duplicate of AGENTS.md
rm -f git-status.txt hermes-server.err hermes-server.log
rm -f tmp-*.mjs tmp-*.json tmp-*.log tmp-*.py
rm -f phase4-verification.cjs import-accounts.cjs
rm -f .n8n-workflow-imported*

# Gitignore runtime data
echo ".hermes/" >> .gitignore
echo "tmp/" >> .gitignore
echo "graphify-out/" >> .gitignore
echo "data/" >> .gitignore
echo "projects/" >> .gitignore
```

### Phase 1: Move Docs (Low Risk)
```bash
# Move governance docs to docs/governance/
mv ACTIVE_STATE.md docs/governance/
mv AGENT_CONTROL_LEDGER.md docs/governance/
mv FINAL_DECISIONS.md docs/governance/
mv HERMES_DASHBOARD.md docs/governance/
mv PM_DECISION_QUEUE.md docs/governance/
mv RISK_REGISTER.md docs/governance/
mv TASK_LEDGER.md docs/governance/

# Merge orphan doc folders
mv archive/* docs/archive/
mv drafts/* docs/drafts/
mv audit/* docs/audits/
rmdir archive drafts audit
```

### Phase 2: Consolidate Config (Low Risk)
```bash
mv runtime-config/SOUL.md config/
mv runtime-config/skills/* skills/  # if any
mv runtime-config/scripts/* scripts/
rmdir runtime-config

# Move bat files
mv *.bat scripts/
```

### Phase 3: Rename Source (Medium Risk — needs import fixes)
```bash
# This is the big one — needs careful import path updates
mv architecture/scripts/hermes server

# Update imports in:
# - package.json scripts
# - tsconfig paths
# - any hardcoded paths
```

### Phase 4: Runtime Data Relocation (Medium Risk)
```bash
# Move evidence/registry into .hermes/
mv Hermes/evidence .hermes/evidence
mv Hermes/registry .hermes/registry
mv Hermes/tmp .hermes/tmp
rmdir Hermes

# Move projects runtime
mv projects .hermes/projects

# Move data
mv data .hermes/data

# Delete or merge framework/tools
rm -rf framework tools
```

---

## 6. Decision Points (PM)

### Q1: Source folder naming
- **Option A**: `server/` (clear, matches purpose)
- **Option B**: `hermes-server/` (explicit)
- **Option C**: Keep `architecture/scripts/hermes/` (no change, no risk)

### Q2: Runtime data location
- **Option A**: `.hermes/` (hidden, gitignored)
- **Option B**: `runtime/` (visible, gitignored)
- **Option C**: Keep scattered (no change)

### Q3: Governance docs
- **Option A**: Move to `docs/governance/`
- **Option B**: Keep at root (current)

### Q4: Phase 3 timing
- **Option A**: Do now (accept import fix work)
- **Option B**: Defer until next major refactor
- **Option C**: Never (accept messy paths)

---

## 7. Risk Assessment

| Phase | Risk | Mitigation |
|-------|------|------------|
| 0 | None | Just deleting trash |
| 1 | Low | Docs only, no code |
| 2 | Low | Config only, test after |
| 3 | **Medium** | Needs grep + fix all imports |
| 4 | Low | Runtime only, gitignored anyway |

---

## 8. Files to Delete (Trash Candidates)

### Confirmed Trash (safe to delete)
```
ApplaragonwwwJS-Projecthermes/     # Path leak folder
public/                             # Empty
git-status.txt                      # One-off output
hermes-server.err                   # Empty log
hermes-server.log                   # Old log
.n8n-workflow-imported              # Marker files
.n8n-workflow-imported-v2
CLAUDE.md                           # Duplicate of AGENTS.md
```

### Probable Trash (verify before delete)
```
tmp-*.mjs                           # One-off scripts
tmp-*.json                          # One-off outputs
tmp-*.log                           # Logs
tmp_*.py                            # One-off scripts
phase4-verification.cjs             # Old verification
import-accounts.cjs                 # One-off import
accounts_bulk.txt                   # Data file?
accounts.txt                        # Data file?
apikey.txt                          # Sensitive? gitignore?
```

### tmp/ folder (111 files)
Most are experiment artifacts — safe to delete or archive.

---

## 9. Current Score

| Aspect | Score | After Cleanup |
|--------|-------|---------------|
| Root Cleanliness | 3/10 | 8/10 |
| Folder Purpose Clarity | 4/10 | 8/10 |
| Source Location | 5/10 | 9/10 |
| Runtime Isolation | 2/10 | 9/10 |
| Overall | **3.5/10** | **8.5/10** |

---

## 10. Next Steps

- [ ] PM decide Q1-Q4
- [ ] Execute Phase 0 (immediate trash cleanup)
- [ ] Execute Phase 1 (docs move)
- [ ] Execute Phase 2 (config consolidate)
- [ ] Decide on Phase 3 timing
- [ ] Update `.gitignore` for runtime dirs

---

## Current Truth Update — 2026-07-02

Old inventory counts are stale and should not be used as execution authority. Current posture:

- Runtime/artifact paths are ignored: `.hermes/`, `data/`, `projects/`, `tmp/`, `Hermes/evidence/`, `topic/adjustment-topic/`.
- Some runtime artifacts were removed from git history going forward; ignored-but-tracked candidates still need explicit review before deletion.
- Source path rename from `architecture/scripts/hermes/` is deferred by default.
- Cleanup must be split into: ignored-untracked cleanup, ignored-but-tracked cleanup, tracked source/tool candidates.
- Destructive cleanup of `framework/`, Docker files, `tools/`, `projects/`, `tmp/`, or root probes is PM-gated.

Next: generate a fresh cleanup diff only after PM approves tracked cleanup scope.

*Status: UPDATED_FOLLOW_UP — old migration commands are historical, not direct instructions.*
