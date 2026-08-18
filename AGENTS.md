# AGENTS.md -- Nous Workspace

You are inside the Nous workspace. MCP server `hermes-governance` exposes deterministic governance tools. Prefer these tools over guessing. You are an assistant (router + aggregator), not an autonomous executor.

## Delivery channels

- **Skill = procedure.** One Nous lifecycle skill owns orientation, work-shape selection, active plan/task/capsule, and Superpowers method selection. Superpowers supplies process discipline; it is not lifecycle authority.
- **Hook = bounded sensor.** Hooks validate/redact host facts and append durable events. Hooks do not run LLM, Graphify, Omni, memory promotion, achievement, or broad scans.
- **MCP = 12 contracts with fixed audiences.** 10 `default_agent`: `authorize_action`, `workspace`, `authority`, `answer_guard`, `repo`, `graph`, `evidence`, `memory`, `orchestrate`, `job_status`; 1 diagnostic: `route_request`; 1 trusted-host: `submit_result`. Caller arguments cannot select audience, trust, or approval.
- **Worker = deterministic async automation.** Workers consume durable events for projection, invalidation, milestones, retention, Graphify scheduling/publication, janitor work, and optional Omni eligibility. Automatic achievement remains blocked until a trusted producer persists current dependency fingerprints.

## Evidence precedence

**live repo > Graphify structure > inspected evidence > memory continuity.** Verify current-state claims with `repo`. Memory and Graphify are never PASS proof.

## Core rules

1. **One lifecycle authority.** PostgreSQL owns immutable events and projections.
2. **Live outranks continuity.** Current repo/runtime > old evidence.
3. **Evidence before achievement.** Progress, confidence, judge output, and old PASS do not close acceptance.
4. **Deterministic policy, optional intelligence.** LLMs may propose, classify, summarize; they may not ratify authority or bypass gates.
5. **Bounded by default.** Context, payloads, retries, scopes, identities, and retention are explicit and capped.
6. **Capsule-scoped mutation.** Subagents receive task-scoped capsules with declared scope and dependency fingerprints. No unrestricted global recall.
7. **DB and raw-data safety.** No raw prompts, transcripts, stdout, stderr, source bodies, or secrets in durable lifecycle state, memory, or Git.
8. **Hooks / skills / workers / host ownership.**
   - Hooks: observe only, no LLM/Graphify/Omni/orchestration.
   - Skills: procedure for one host.
   - Workers: deterministic projection; never PM authority.
   - Host (Claude Code): owns agent loop, models, native tools, permissions, cancellation, worktrees.
9. **Graphify = structure only.** Publication and bounded lifecycle annotations supply digest-bound capsule hints. They remain non-authoritative and never prove acceptance.
10. **Omni = shadow only.** The v0.7.4 metadata-only corpus passes, but no production eligibility trigger is wired. It remains default-off and cannot control execution or proof. Never run `omni init`.
11. **CDP = optional trusted adapter.** Not default runtime. The backend launches one server-owned disposable target, binds the exact CDP target ID, requires scoped expiring approval, stores digest-only evidence, and cleans up on cancellation; the React direct-control panel remains intentionally fail-closed.
12. **Local-only acceptance.** Fresh throwaway PostgreSQL. No GitHub Actions or Docker required. Final acceptance: typecheck, test, build, diff check, independent review, secrets scan.

## Workspace, memory, Graphify, Omni, and gaps

- `nous-workspace/` owns readable plan/state/index files; `runtime/evidence/` owns proof artifacts; `runtime/graphify/` owns source-structure output; memory lives in PostgreSQL.
- `workspace` read modes are orientation. Its `ensure` mode scaffolds a new-project bootstrap only.
- Do not manually move a plan to `achieved`. The atomic achievement core exists, but no trusted production candidate producer is wired yet; until it is, verified plans remain open rather than being guessed into achievement.
- Routine reads, grep, polls, and unchanged state create no memory. Milestone continuity is bounded; a checkpoint is a new provenance-bound record.
- Graphify annotations are bounded structure hints tied to the current published digest; revalidate current claims against the live repo. Annotation persistence exists, but production creation remains blocked until a validated source-path → lifecycle-authority event exists.
- Omni is not a hook or MCP tool. Its measured corpus is accepted, but production triggering remains unwired; future invocation must be an isolated optional worker lane after a durable eligible completion event.
- `answer_guard` is mandatory but its current grounding check is lexical, not entailment. A `usable`/`PASS` result cannot close acceptance.
- `orchestrate` validates and copies a host-owned plan; it does not execute, dispatch, or prove completion.
- The default surface is neutral. Legacy branded tools require explicit `HERMES_MCP_SURFACE=legacy`.

## Bounded worktrees and runtime storage

- Worktrees contain tracked source plus the task's declared write scope only. Never copy `projects/*/runtime`, evidence corpora, databases, logs, apply kits, or another `.claude/worktrees` tree into a worktree.
- Never run `npm install` inside `.claude/worktrees`. Reuse the primary checkout's ancestor `node_modules` while `package-lock.json` is unchanged. If dependencies change, serialize one install in the primary checkout after review; do not create per-worktree dependency trees or junctions.
- PostgreSQL stores lifecycle authority and bounded metadata: events, pointers, digests, byte counts, classifications, retention state, and bounded summaries. It never stores raw runtime/evidence bodies merely to save disk space.
- Large raw runs, generated Graphify staging, browser/process output, and intermediate evidence are disposable filesystem data with explicit retention. Keep one canonical final artifact when required; janitor expired/intermediate copies instead of cloning them across worktrees.
- No nested worktrees. Remove a worktree when its reviewed result is transferred or rejected; preserve dirty/unique work only until its disposition is recorded.

## Git boundaries

- Do not commit/stage unless PM explicitly asks.
- Match runtime shell (PowerShell on this workspace).
- `HERMES_AUTONOMOUS_ENABLED=true` allows autonomous execution but PM is final decision gate.
- High-risk actions (stock cutover, RBAC change, schema change, tenant isolation) remain blocked.

## References

- `docs/mcp/MCP_LAYER_FOLDERS.md` -- workspace folder layout
- `docs/product/NOUS_LIVING_PRD.md` -- product intent and boundaries
- `docs/product/NOUS_DEFINITION_OF_DONE.md` -- acceptance contract
- `docs/architecture/HERMES_LIVING_ARCHITECTURE.md` -- current architecture
- `docs/governance/HERMES_MISSION_BOUNDARY.md` -- mission scope boundary
- `docs/plans/contracts/` -- versioned host/lifecycle/artifact/Omni contracts
