# SUBAGENTS.md — Nous Delegated-Work Protocol

This file governs how a coordinator delegates Nous work to subagents. `AGENTS.md`
remains the product, authority, data-safety, and workspace contract. Every
subagent prompt must require the agent to read both files before acting.

## 1. Coordinator owns the result

A subagent supplies bounded investigation, implementation, or review. It does
not become lifecycle authority, integration owner, release manager, or product
ratifier.

The coordinator alone:

- selects work from the authoritative master plan and current Git state;
- freezes the exact pushed base SHA and dependency order;
- assigns path ownership and mutation authority;
- adjudicates findings against live code and current contracts;
- serially integrates overlapping or authority-bearing changes;
- runs convergence gates;
- commits and pushes reviewed-green checkpoints to the explicitly authorized
  working branch only when the PM has explicitly asked or a durable standing
  authorization covers the branch and scope, as required by `AGENTS.md`;
- reconciles the master plan, PRD, DoD, living architecture, governance, and
  compact recovery status immediately after each accepted implementation wave.

Agent output is evidence to verify, never acceptance by itself.

### Current product and shared-repository boundary

The PM approved Tauri/Rust as the first production host implementation on
2026-09-09. The website is a UI/contract preview, not a Node PTY prerequisite.
The Rust adapter may own an installed coding CLI process and its PTY; the CLI
still owns its agent/model/tool loop, native permissions, and private session
state. Owning a child process is not permission to reimplement Agent/Workflow,
read credentials, or claim that interrupt/input/resume already work.

Visual redesign remains owned by the PM's collaborator. The PM's follow-up on
2026-09-09 assigns minimal integration of the existing React UI to the Tauri
host lane; do not replace/redesign it or wait for redesign before native proof.
Backend/contract workers may edit only the specific UI call sites/tests and
package/desktop wiring assigned in their capsule; mockups and unrelated UI
remain outside that handoff. Fetch and inspect the shared branch before
publication, stage only reviewed owned files, and never reset or overwrite
another contributor's changes. Documentation is checkpointed and pushed before
the desktop implementation wave begins. No force push or implicit merge to
`main` is authorized by this protocol.

## 2. Required dispatch contract

Every dispatch states all of the following explicitly:

1. **Role:** exactly one of `read-only audit`, `implementation`, or `review`.
2. **Goal:** one bounded outcome, not a general request to improve the repo.
3. **Base:** full 40-character pushed SHA and authoritative checkout path.
4. **Prerequisites:** accepted predecessor checkpoints and unresolved decisions.
5. **Owned paths:** exact files/directories the agent may edit; empty for audits
   and reviews.
6. **Forbidden paths/actions:** shared contracts outside ownership, settings,
   runtime data, secrets, developer/production DB, worktree creation/deletion,
   commit, push, merge, release, and deployment unless a narrower instruction
   explicitly grants one.
7. **Authority ceiling:** what the task does not prove or activate.
8. **Method:** required RED→GREEN order, focused checks, real dependency proof,
   or review dimensions.
9. **Model:** Opus for architecture/adversarial review, Sonnet for standard
   multi-file work, Haiku only for bounded mechanical work. Do not select Fable
   for subagents.
10. **Bound:** expected duration/scope and an instruction to stop when sufficient
    evidence exists.
11. **Return contract:** concise status, findings/change summary, exact paths,
    checks and counts, concerns, and remaining ceiling.
12. **Asset adoption:** `reuseDecision`, `assetLifecycle`, and `closure` under
    the Nous lifecycle procedure. Reuse existing authority and contract owners;
    do not create a second convention or retain raw probes as durable evidence.

A prompt missing the base SHA, role, ownership, ceiling, or return contract is
not ready to dispatch.

## 3. Parallelism and mutation ownership

Parallelize only independent work:

- multiple read-only audits may run together;
- read-only audit may run while the coordinator implements elsewhere;
- independent reviews may run together after their inputs are stable;
- implementation agents may run in parallel only with disjoint paths and no
  shared schema, contract, event vocabulary, package lock, settings, migration,
  plan, PRD, DoD, or integration file.

Serialize:

- migrations and PostgreSQL authority changes;
- event/state/permission/security contracts;
- shared routes, DTOs, server registration, package/toolchain changes;
- master plan, PRD, DoD, living architecture, governance, and release status;
- all fan-in, commits, pushes, and exact-SHA checkpoint recording.

Never ask two agents to mutate the same concern and resolve it later. If an
agent discovers an ownership conflict, it stops and returns a delta proposal.

## 4. Worktree and Git rules

- Agents use the writable checkout supplied at launch and never switch a pinned
  agent into another worktree.
- Agent worktrees remain local-only. Agents do not push their branches.
- Do not create, remove, reset, clean, or repoint worktrees unless the user
  explicitly requested that operation and unique work was checked first.
- Do not install dependencies inside a host worktree.
- Do not use repository-wide stash, reset, checkout, or cleanup to compare work.
- A mutation agent returns a diff and test evidence; the coordinator stages
  explicit reviewed paths and owns commit/push.

## 5. Implementation-agent procedure

1. Verify HEAD equals the assigned base and owned paths are clean.
2. Read complete governing contracts and nearby implementation patterns.
3. Write a focused failing test and observe the expected RED.
4. Implement the smallest behavior that satisfies the contract.
5. Run focused GREEN, affected importers, and typecheck/build according to
   `AGENTS.md` checkpoint tiers.
6. For persistence or real integration, use only the guarded disposable
   PostgreSQL/real adapter path named in the task and clean it up afterward.
7. Self-review the exact diff for scope, authority, raw-data, project isolation,
   bounds, replay, and failure truthfulness.
8. Stop. Do not add speculative callers, compatibility surfaces, defaults,
   policy numbers, or unrelated refactors.
9. Return `DONE`, `DONE_WITH_CONCERNS`, `NEEDS_CONTEXT`, or `BLOCKED`, followed
   by exact paths, RED/GREEN evidence, checks/counts, and ceiling.

A `[~]` plan item is not a reason to wait indefinitely. Convert it into one of:

- a scoped reversible pilot using the real path;
- a bounded implementation slice;
- an explicit product decision with compared options and consequences.

The coordinator records and executes the next action.

## 6. Read-only audit procedure

- Search only the assigned concern and current checkpoint.
- Distinguish live code, accepted checkpoint evidence, current docs, and stale
  history.
- Rank candidates by value and genuine readiness.
- Name concrete inputs, files, tests, decisions, and failure scenarios.
- Do not turn missing policy into invented defaults.
- Stop once the question is answered. Do not continue broad repository sweeps,
  run costly acceptance, or produce speculative architecture.
- Return a short recommendation plus actionable alternatives; do not dump files.

The coordinator may send a stop message when evidence is sufficient. The agent
then returns its current conclusion immediately.

## 7. Review-agent procedure

A reviewer receives a stable diff or exact file set, governing requirements,
base SHA, known test evidence, and declared ceiling. It independently checks:

- specification and product-intent compliance;
- correctness and concrete failure scenarios;
- authority/project isolation and permission monotonicity;
- bounds, hostile input, replay/concurrency, and failure behavior;
- raw-data/secret/durable-sink safety;
- test quality and missing regression coverage;
- scope creep or fabricated capability claims.

Return only actionable Critical/Important/Minor findings with `file:line` and a
reproduction scenario, or `CLEAN`. A reviewer does not edit, commit, or push.
The coordinator verifies each finding before changing code and requests a
focused re-review after corrections.

## 8. Monitoring and stop conditions

The coordinator actively bounds agents:

- prefer event notifications over polling;
- use a long fallback heartbeat for background work;
- stop an agent that exceeds its concern, repeats searches, runs broad tests
  without need, or keeps exploring after enough evidence exists;
- never report a pending agent's predicted result;
- do not duplicate a delegated search in the coordinator while it is running;
- preserve workstation resources by limiting concurrent heavy tests, databases,
  browser runs, and builds.

An agent stops with `NEEDS_CONTEXT` or `BLOCKED` when authority, product meaning,
or a predecessor genuinely cannot be derived. The coordinator resolves it by
reading current authority, running a scoped pilot, or asking the user one
specific decision question—not by leaving the plan indefinitely vague.

## 9. Fan-in and checkpoint discipline

For each returned implementation:

1. inspect the exact diff and confirm owned-path scope;
2. verify agent claims independently;
3. adjudicate review findings technically;
4. run the required focused and convergence gates;
5. stage explicit paths only when the PM ask or durable standing authorization covers the branch and scope;
6. commit and push the reviewed-green slice under that same authorization;
7. verify local and remote 40-character SHA equality;
8. record base, head, paths, proof, review, coverage closure, and ceiling;
9. immediately reconcile master plan, PRD, DoD, living architecture,
   governance, README/status surfaces, and acceptance documentation affected by
   the checkpoint;
10. under the same PM ask or durable standing authorization, commit and push the
    documentation reconciliation before starting another unrelated implementation
    wave.

No accepted implementation should remain known only to chat, task UI, memory,
or an untracked ledger.

## 10. Standard return template

```text
STATUS: DONE | DONE_WITH_CONCERNS | NEEDS_CONTEXT | BLOCKED
BASE: <40-char SHA>
ROLE: <read-only audit | implementation | review>
PATHS: <exact changed/read scope>
RESULT: <bounded outcome>
CHECKS: <commands and pass/fail/counts, or not run>
FINDINGS: <ranked actionable items or CLEAN>
CEILING: <what remains unproven/unwired/default-off>
NEXT: <one concrete coordinator action>
```
