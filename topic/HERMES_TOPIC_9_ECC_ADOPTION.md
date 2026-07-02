# HERMES_TOPIC_9 — ECC Feature Adoption (Claude Code Patterns → Hermes v2)

**Date:** 2026-07-01
**Status:** UPDATED_FOLLOW_UP
**Scope:** Hermes framework extensibility
**Artifact:** TOPIC-9
**Parent:** HERMES_TOPIC series (topic/)
**Evidence:** `docs/research/ECC_DEEP_DIVE.md`, `docs/research/ECC_HERMES_GAP_ANALYSIS.md`

---

## 1. Background

ECC (Claude Code) = plugin-based agentic CLI. Hermes v2 = governance-first server.
Arsitektur fundamentally different, tapi beberapa SAFETY + EXTENSIBILITY pattern dari ECC worth adopting.

**Bukan** adopsi wholesale. Cherry-pick yang fit Hermes philosophy:
- "Prove it's safe first" (Hermes) vs "Let the agent do it" (ECC)
- Take safety mechanisms, skip enablement mechanisms

---

## 2. Gap Summary (from Deep Dive)

| # | Gap | ECC Has | Hermes Has | Verdict | Effort |
|---|-----|---------|------------|---------|--------|
| 1 | Hook Lifecycle | 9 events (pre/post tool, session, compact) | Hardcoded pipeline stages | ✅ Adopt | Medium |
| 2 | Plugin System | Full auto-discovery | Monolithic lib/ | ⚠️ Partial (hooks only) | N/A |
| 3 | Declarative Commands | Markdown + args + model override | Hardcoded handlers | ✅ Adopt | Low |
| 4 | CLI Scoping | `Bash(git:*)` allowlist | action-gate (domain-only) | ✅ Adopt | Low |
| 5 | Subagent Parallel | Native spawn | Sequential advisor | ⚠️ Partial (have executor) | Medium |
| 6 | Skills Auto-Activation | Description triggers auto-load | Manual routing | ⚠️ Partial | Medium |
| 7 | Multi-MCP Server | 4 transports, N servers | 1 MCP (stdio) | ✅ Adopt | Low |
| 8 | Git Security Review | Per-session diff review by LLM | diff-awareness (no LLM review) | ✅ Adopt | Medium |
| 9 | Feedback Loop (hookify) | Auto-generates rules from mistakes | Static rules only | ⚠️ Partial | High |
| 10 | Multi-Agent Coordination | State files + tmux | Single advisor thread | ❌ Not Now | High |

---

## 3. Implementation Target Locations

```
architecture/scripts/hermes/
├── lib/
│   ├── hooks.ts              ← GAP 1: Hook Registry (NEW)
│   ├── hook-builtins.ts      ← Built-in hooks (audit, security, feedback)
│   ├── action-gate.ts        ← GAP 4: Extend with CLI pattern scoping
│   ├── skill-loader.ts       ← GAP 6: Skills auto-activation (NEW)
│   └── repo-security.ts      ← GAP 8: Git baseline review (NEW)
│
config/
├── commands/                  ← GAP 3: Declarative command definitions (NEW)
│   ├── audit-risk.md
│   ├── project-onboard.md
│   └── README.md
├── hermes-llm.json           ← GAP 7: Multi-MCP config (extend)
│
skills/                        ← GAP 6: Skills folder (exists, expand)
├── devops/                    (existing)
├── governance/                ← NEW
├── project-specific/          ← NEW (per-project skills, loaded by slug)
└── README.md                  ← NEW (skill format spec)
```

---

## 4. Priority Order (PM Decision Needed)

### Tier 1 — Quick Wins (bisa tanpa refactor)
1. **Declarative Commands** (`config/commands/*.md`) — parse frontmatter, route to pipeline
2. **CLI Scoping** — extend action-gate dengan pattern `Tool(command:pattern)`
3. **Multi-MCP config** — sudah partially di `hermes-llm.json`, formalize

### Tier 2 — Core Extension (needs orchestrator touch)
4. **Hook Registry** — biggest impact, enables Tier 3 tanpa core changes
5. **Skills Auto-Activation** — description-match → auto-inject context
6. **Git Security Review** — per-session, LLM reviews diff before execution

### Tier 3 — Advanced (setelah Tier 2 stable)
7. **Feedback Loop** — auto-generate rules from critic evaluations
8. **Subagent coordination** — extend executor dispatch ke persistent agents

---

## 5. Key Decision Points (untuk PM)

### Q1: Hooks granularity
- **Option A**: Minimal (4 hooks: pre_tool, post_tool, pre_executor, session_start) — safe, testable
- **Option B**: Full (9 hooks like ECC) — more flexible, more surface area

### Q2: Skills location
- **Option A**: `skills/` at root (current empty folder)
- **Option B**: `config/skills/` (alongside commands, consistent)
- **Option C**: Keep di `skills/` root, reference dari config

### Q3: Declarative commands — who can create?
- **Option A**: PM only (manual file creation)
- **Option B**: Agent can propose, PM approves (via PM gate)

### Q4: Implementation order — start where?
- **Rec**: Hook Registry first (Tier 2.4) → unlocks all others as plugins

---

## 6. Anti-Adoption (Explicitly Skip)

| ECC Feature | Why Skip |
|-------------|----------|
| Full plugin system | Hermes = single deployment, not CLI tool |
| Auto-discovery | Overkill — config-driven is enough |
| Plugin marketplace | No users beyond PM |
| tmux-based swarm | Hermes has executor_pool (better) |
| Permission prompt UX | Hermes is headless server, not CLI |

---

## 7. Graphify Position

Graphify is **not ECC adoption**, but it is important for the same extensibility layer.

Current verified implementation:
- Module: `architecture/scripts/hermes/lib/graphify.ts`
- HTTP wiring: `architecture/scripts/hermes/hermes-v2-server.ts`
- Dashboard types/tab: `src/lib/types.ts`, `src/lib/stores.ts`
- Config presets: `config/graphify-presets/*.gitignore`
- Package: `@sentropic/graphify@^0.15.0`

Current capabilities:
- `GET /api/graphify/status`
- `GET /api/graphify/tree`
- `GET /api/graphify/report`
- `POST /api/graphify/query`
- `POST /api/graphify/notes`
- `POST /api/projects/build-graphify`
- Stack detection + `.graphifyignore` auto-write exists

Placement decision:
- Keep Graphify as **sidecar evidence engine**, not core brain.
- Best module category: `evidence provider` / `scanner`.
- Hook integration target: `pre_context` / `compose_context` hook.
- Use when: codebase/architecture/callflow question + graph exists.
- Do not use for PM decisions, policy, or execution.

Missing / next:
- Auto-wire Graphify query into chat evidence routing.
- Add preview endpoint or normalize existing import/build naming.
- Keep artifacts under project `.graphify/` or future `.hermes/projects/<slug>/.graphify/`.

---

## 8. Skills Auto-Activation Position

Yes, skills can be adjusted and curated.

Existing skill material found:
- `skills/devops/deploy-hermes/SKILL.md`
- `skills/devops/hermes-ci-cd/SKILL.md`
- `runtime-config/skills/hermes-governance/SKILL.md`
- `runtime-config/skills/hermes-governance/references/*.md`
- `Hermes/evidence/emil-design-eng.SKILL.md`

Recommended behavior:
1. Keep curated skills only — no random auto-import.
2. Each skill requires frontmatter:
   - `name`
   - `description`
   - optional `applyTo`
   - optional `risk`
   - optional `references`
3. Loader scores query vs `description` + `applyTo`.
4. Auto-activate only if confidence high.
5. If risky domain (`rbac`, `tenant`, `payment`, `stock`, `schema`) → require reconcile/audit lane.

Best first skills to keep/adopt:
- `hermes-governance` — project governance/retrieval behavior
- `task-query-routing` — task/status query routing (general, not project-specific)
- `devops/deploy-hermes` — deploy process knowledge
- `devops/hermes-ci-cd` — CI/CD operational knowledge

Stray artifact to relocate/delete:
- `Hermes/evidence/emil-design-eng.SKILL.md` — NOT a Hermes skill, project artifact leak

Skip:
- huge generic skill dumps
- auto-discovery from unknown folders
- skills that can execute commands directly

---

## 9. Swarm Boundary

Correction: **Swarm does belong to Hermes**, but it is **not primarily an ECC feature**.

ECC has agent/subagent patterns, but Hermes already has stronger primitives:
- `executor_pool`
- `external-worker.ts`
- `executor-dispatch.ts`
- `executor-persistence.ts`
- worker contract parsing
- PM-gated patch apply

So swarm should be a **Hermes-native coordination layer**, not copied from ECC.

Swarm belongs in separate topic:
- Agent registry
- Task dependency graph
- Worktree management
- Persistent agent state
- Swarm status/API/MCP tools

ECC contribution to swarm:
- inspiration for subagent lifecycle
- hook events: `subagent_start`, `subagent_stop`
- scoped tool permissions

But implementation should be Hermes governance-first.

---

## 10. Relationship to Other Topics

- **TOPIC-1** (Composer paradigm) — Hooks wrap around composer pipeline
- **TOPIC-2** (Anti-drift) — Skills auto-activation = controlled drift prevention
- **TOPIC-6** (Runtime enablement) — Hooks + commands = runtime extension without redeploy
- **TOPIC-11** (Swarm Coordinator) — Hermes-native multi-agent layer, not ECC clone

---

## 11. Next Steps

- [ ] PM decide Q1-Q4
- [ ] Create implementation plan (→ `docs/plans/`)
- [ ] Prototype hook registry in isolation
- [ ] Write skill format spec in `skills/README.md`
- [ ] Normalize skills source: `runtime-config/skills` → `skills/`
- [ ] Wire Graphify as evidence-provider hook

---

## Current Truth Update — 2026-07-02

- Hooks exist as hooks-only extension; full ECC plugin system remains skipped.
- Declarative commands exist and Telegram trigger is wired; `pipeline` is metadata until PM decides real routing.
- `cliGate()` exists; package mutation commands are now PM-review.
- Skills auto-load exists, but spec/tests/risk/budget hardening remains Topic 15 follow-up.
- `repo-security.ts` exists and is wired into executor path.
- Graphify is a direct evidence provider in composer/routes, not a hook plugin.
- Multi-MCP contract still needs documentation; no local ignored config should be surfaced.

Next: decide command `pipeline` semantics, document Multi-MCP contract, finish skill spec/tests.

*Status: UPDATED_FOLLOW_UP — implemented items reconciled; remaining items are explicit follow-ups.*
