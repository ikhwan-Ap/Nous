---
name: hermes-memory
description: Continuity memory workflow for Hermes MCP — when to memory_retain vs memory_checkpoint, evidence_inspect before truth, auto-hook vs manual. Inject for session resume, milestones, and anti-halu memory use.
applyTo:
  - hermes
  - governance
  - memory
risk: medium
roles:
  - planner
  - audit
---

# Hermes Memory Skill (anti-halu)

Memory is **continuity only**. It is never live PASS, never current-state proof, never a substitute for `repo_*` / `evidence_inspect`.

Authority: root `AGENTS.md` first → layer map [`hermes-workspace`](../hermes-workspace/SKILL.md) → this skill → optional auto-hook.

## Where memory lives (and does not)

| Location | Role |
|----------|------|
| Postgres `memory_records` / `memory_outbox` | Continuity turns + checkpoints |
| `runtime/evidence/` | Proof files that checkpoints may **point at** |
| `runtime/graphify/` | **Not memory** — code graph only; never dump retain/recall JSON here |
| `nous-workspace/` | Plans / WORKSPACE / [`INDEX_EVIDENCE.md`](../../../projects/hermes/nous-workspace/INDEX_EVIDENCE.md) — not chat dumps |

Folder one-pager: [`docs/mcp/MCP_LAYER_FOLDERS.md`](../../../docs/mcp/MCP_LAYER_FOLDERS.md).

## Lane reminder (detect_signal)

| Lane | Memory habit |
|------|----------------|
| `chat` | Optional `memory_recall` / `memory_status` for resume hints; answer may use synthesize once |
| `analyze` | Worker-first (`composer_*`); after promote/terminal job → checkpoint or retain; never synthesize alone |
| `execute` | After successful executor terminal → short retain/checkpoint; still not PASS proof |

Always call `detect_signal` first. Prefer tools in `preferredTools`. Honor `avoidDirectLlm`.

## When: retain vs checkpoint

| Tool | When | Must have |
|------|------|-----------|
| `memory_retain` | Session note, handoff, short continuity (“lanjut X”) | Human summary ≤500 chars; optional `recordClass` / `title` |
| `memory_checkpoint` | Milestone with evidence that exists | Resolvable `path` \| `caseId` \| `artifactId` (inspect must resolve) |
| `memory_recall` | Session start / “apa sebelumnya” | Read `recordClass`, `summary`, `isNewDecision`; **never** treat as PASS |
| `memory_status` | Ops + last decisions/briefings | `lastDecisions` / `lastBriefings` — still continuity |

**Never retain:** `browser_*` dumps, raw large MCP JSON, secrets/tokens, full composer role dumps, executor patch blobs, Graphify `graph.json` blobs.

## Always before treating as truth

1. If hit has `evidenceRefSummary` → `evidence_inspect` first.
2. Default `claimClass=current_state` → `maySupportClaim=false` until `repo_*` revalidate.
3. `mayTreatAsPassProof` is always `false` on memory contracts — do not override in prose.
4. Graphify structure (`graphify_query`) is also **not** PASS — use for orientation only.

## Hook auto vs manual

| Mode | How | Default |
|------|-----|---------|
| **Manual** | Agent/PM calls `memory_retain` / `memory_checkpoint` | Always available when MCP + DB up |
| **Auto hook** | MCP `post_tool` selective retain/checkpoint | **OFF** until `HERMES_MEMORY_AUTO_HOOK=true` |

Auto-hook whitelist (terminal success only): `promote_to_evidence`, `project_ensure`, `job_status` / `parallel_composer_status` / `executor_status` when succeeded. Cap content; `recordClass` heuristic; DB down → silent skip (MCP still works).

Enable: see `docs/mcp/MCP_MEMORY_HOOKS_IDE_ADAPTER_GUIDE.md` § Enable auto memory, or `npm run hermes:memory:hook-on`.

## Session start checklist

1. Read `projects/<slug>/nous-workspace/WORKSPACE.md` (+ hermes: `INDEX_EVIDENCE.md`)
2. `memory_status({ lastN: 5 })` — skim `lastDecisions` / `lastBriefings`
3. Optional `memory_recall({ query })` for hints
4. Work via signal lane (composer/executor as required)
5. After promote or terminal success → checkpoint if pointer, else retain
6. Cite “now” only after `evidence_inspect` + `repo_*`

## Anti-patterns

- Dumping tool JSON into `memory_retain`
- Writing memory/chat into `runtime/graphify/`
- Claiming “PASS from memory” or “PASS from graphify”
- Skipping inspect after checkpoint pointer
- Relying on auto-hook without enabling env (it stays fail-closed)
