---
name: nous-lifecycle
description: Use when planning, implementing, reviewing, retiring, or closing Nous-governed work, especially when ownership, callers, evidence, cleanup, or conflicting requirements are unclear.
applyTo:
  - governance
  - planning
  - coding
  - review
risk: medium
roles:
  - planner
  - reviewer
  - audit
  - qa
---

# Nous Lifecycle

Nous is a lifecycle sidecar, not an execution host. PostgreSQL owns lifecycle authority; Claude Code owns Agent/Workflow execution, permissions, cancellation, and worktrees.

## Authority order

1. System/developer instructions and the active repository's `AGENTS.md`.
2. Live repository/runtime state through `repo`.
3. Graphify structure through `graph` (orientation only).
4. Fresh, resolving proof through `evidence`.
5. Bounded continuity through `memory` (never PASS proof).

Do not create a second implementation plan. Use the active `projects/<slug>/nous-workspace/` plan and register bounded evidence pointers there.

## Delivery channels

| Channel | Owns | Never owns |
| --- | --- | --- |
| Skill | Procedure, work-shape selection, active plan/task/capsule | Runtime authority or execution |
| Hook | Fast, bounded, redacted host facts | LLM, Graphify, achievement, retention |
| MCP | Explicit data/control boundary | Autonomous agent loop |
| Worker | Deterministic projection, invalidation, milestones, retention | PM decisions or host permissions |
| PostgreSQL | Event ledger and lifecycle projections | Raw transcripts, prompts, stdout/stderr |

## Neutral contracts

Default agent: `authorize_action`, `workspace`, `authority`, `answer_guard`, `repo`, `graph`, `evidence`, `memory`, `orchestrate`, `job_status`.

Diagnostic only: `route_request`. Trusted host adapter only: `submit_result`.

Legacy branded tools are compatibility-only behind an explicitly selected legacy surface. There is no mandatory first MCP call on the neutral surface.

## Procedure

1. **Orient.** Read `projects/<slug>/nous-workspace/WORKSPACE.md`. Use `workspace` for bounded summary/tasks/briefs and `memory` only for continuity hints.
2. **Verify.** Use `repo` for every current-state claim. Use `graph` for source-location hints; never cite it as PASS. Inspect an `evidence` pointer before relying on it.
3. **Authorize.** Core policy always applies. Use `authorize_action` when an explicit explanation or dry run is useful. A blocked or approval-required action does not execute.
4. **Shape work.** Choose `direct|research|debug|design|implementation|review`, then apply the matching Claude Code/Superpowers procedure. Input length affects context budget, not risk classification.
5. **Plan once.** Use `orchestrate` to validate a bounded host-owned plan: declared capabilities, dependency DAG, scopes, acceptance, stop conditions, and host-owned isolation. `orchestrate` does not dispatch or execute.
6. **Execute natively.** Claude Code creates agents/workflows/worktrees. Parallel mutations require disjoint declared write scopes; unknown or overlapping scopes run serially. Subagents inspect live source inside their frozen capsule scope.
7. **Submit facts.** A subagent returns bounded structured facts or `needs_context`. Only the trusted host adapter uses `submit_result`; it never submits a transcript or marks achievement.
8. **Observe.** Hooks append bounded redacted events. Use `job_status` for polling; progress percentages are not completion proof.
9. **Project.** Deterministic workers advance lifecycle state, invalidation, workspace projection, milestones, and retention. Do not manually move plans to `achieved/` or promote continuity memory.
10. **Close honestly.** Acceptance closes only from current deterministic evidence with no blocker or open approval. `answer_guard`, Graphify, and memory cannot close acceptance.

## Reusable-practice lifecycle

Any repeated setup, operation, project foundation, artifact, workspace, procedure, or integration is a lifecycle asset—not permanent residue.

1. **Observe.** One bounded use stays direct. Before a second materially similar use, identify the stable invariant and concrete consumers.
2. **Choose the smallest form.** Use config/helper/template for deterministic reuse, script for repeatable operations, hook for host events, skill for recurring judgment, and MCP only for an audited external boundary.
3. **Declare.** Every reusable asset names its owner, consumers, authority ceiling, bounded parameters, validation, outputs, lifetime, and retirement predicate.
4. **Prove.** Validate at least two materially different uses. A copied example or one self-test does not prove reuse.
5. **Evolve semantically.** Consumers own their domain differences. Upgrade through reviewed diffs; never overwrite wholesale or retroactively claim existing consumers without an explicit migration decision.
6. **Measure necessity.** On every checkpoint close, verify current/planned consumers and authority need. Tests, sunk cost, cheap storage, or possible future use are not necessity.
7. **Retire completely.** Preserve only required bounded evidence or an authorized archive. Remove obsolete callers, config, tests, docs, workspaces, raw probes, caches, and generated residue together. Raw/prohibited output is destroyed, never promoted wholesale.

No automatic caller does **not** imply deletion when a surface is deliberately reviewer/PM-gated or preserves an authority boundary. A “clean” worktree does **not** imply safe deletion until status, unique commits, ancestry/patch equivalence, and archive disposition are verified. Never invent a metadata schema or generic CI/tagging/retention convention where an existing repository contract owns the class.

### Agent adoption contract

When reuse or retirement is relevant, every host-owned plan/task/subagent brief includes these required slots:

- `reuseDecision`: `direct|reuse|create|migrate|retire`, with existing alternatives inspected;
- `assetLifecycle`: owner, consumers, validation, lifetime, retirement predicate;
- `closure`: retained bounded outputs, disposable outputs, and unique-work verification.

The coordinator rejects a result that creates a second convention without this decision, retains residue without a consumer, deletes authority-gated work as “uncalled,” or removes a workspace without unique-work proof.

## Context and result boundaries

- A task capsule carries project/plan/run/generation/task identity, declared scope, acceptance, stop conditions, and at most five bounded references.
- Missing authority or needed scope returns `needs_context`; only the coordinator may issue a revised capsule.
- Reject stale plan version, generation, lease epoch, capsule digest, dependency fingerprint, or out-of-scope results.
- Store summaries, digests, and pointers—not raw source bodies, prompts, transcripts, stdout/stderr, credentials, or hidden reasoning.

## Memory and Graphify

- Meaningful lifecycle transitions may create one bounded milestone record. Routine reads, polls, grep, and unchanged state create none.
- A checkpoint is a new provenance-bound record. Recall still requires live revalidation.
- Graphify owns replaceable source structure. Lifecycle annotations stay in PostgreSQL and remain hints.

## Failure posture

If MCP or PostgreSQL is unavailable, disclose degraded lifecycle support, preserve host execution safety, and continue only where live repository evidence and host permissions allow. Never infer migration state, fabricate project binding, fall through to a developer database, or claim completion from documentation alone.

## Related skills

- `../nous-workspace/SKILL.md` — filesystem layer map.
- `../nous-memory/SKILL.md` — bounded continuity and checkpoint semantics.
