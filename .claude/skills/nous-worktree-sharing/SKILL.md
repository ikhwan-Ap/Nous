---
name: nous-worktree-sharing
description: Decide which per-worktree artifacts may be shared from the primary checkout and which must stay private, based on the detected project stack and where the host places its worktrees, before creating or removing a worktree.
applyTo:
  - governance
  - workspace
risk: medium
roles:
  - planner
  - implementer
---

# Nous Worktree Sharing

Follow `../nous-lifecycle/SKILL.md` and the active repository's `AGENTS.md` first.
This skill informs step 6 (**Execute natively**) only. The host owns worktree
creation, isolation, and removal. This skill produces a classification; it never
mutates Git state or removes a worktree by itself.

## Terms

- **Primary checkout** — the main working tree, where the lockfile and installed
  dependencies live.
- **Host worktree root** — wherever the current host places agent worktrees. This
  is host-owned and not fixed by Nous. Resolve it from the host rather than
  assuming a path; `git worktree list` reports the truth for any host.
- **Nested host** — one whose worktree root sits *inside* the primary checkout.
- **External host** — one whose worktree root sits outside it.

Whether a host is nested or external changes what may be shared. Determine it
before applying any row below.

## Asset lifecycle

| Slot | Value |
| --- | --- |
| Owner | The agent that creates the worktree |
| Consumers | Any agent working inside a host worktree |
| Authority ceiling | Advisory. It may set environment variables and create a link onto a non-existent path; it never overwrites an existing path, edits lockfiles, installs dependencies, or removes a worktree |
| Bounded parameters | Worktree path, host worktree root, detected stack, lockfile identity |
| Validation | Proven on at least two materially different stacks before this skill is treated as reusable |
| Outputs | A per-path classification, plus environment variables where the toolchain supports them |
| Lifetime | Re-derived per worktree; nothing is persisted |
| Retirement | Retire when a host provides equivalent sharing natively |

Proven so far: Node on a nested host. Every other combination below is unproven
and marked as such.

## Why this exists

A worktree isolates *tracked source*. It does not isolate ignored dependency and
build output, and it should not duplicate that output either — duplication wastes
disk and can drift from the lockfile. But sharing the wrong thing is worse:
shared mutable state lets one worktree corrupt another.

So the decision is never "share or don't" globally. It is per artifact class, per
stack, and — for ancestor-based reuse — per host layout.

## Classify, never hardcode a path list

Do not carry a fixed `node_modules|vendor|target` list. Detect the stack via
`detectStackDetailed()` in
`architecture/src/lib/integrations/graphify-stack-detect.ts`, then classify.

| Class | Test | Mechanism |
| --- | --- | --- |
| Deterministic dependency | Byte-identical given the same lockfile; read-mostly at runtime | Prefer the language's own ancestor resolution **where the host layout allows it**. Fall back to a link only when it does not |
| Shared cache | Build cache whose own tool handles concurrent access | Point a documented environment variable at a path inside the primary checkout |
| Must stay private | Mutable, per-run, or secret | Never shared, never linked. Stays inside the worktree or outside both |

`AGENTS.md` enumerates the must-stay-private set: `projects/*/runtime`, evidence
corpora, databases, logs, apply kits, and any other host worktree tree. Add to
that `.env`, uploads, screenshots, and process output. This skill relaxes none of
them.

## Host layout decides whether ancestor reuse works at all

Ancestor resolution only reaches the primary checkout's dependencies when the
worktree is nested inside it. This is the quiet dependency in the whole scheme:

- **Nested host** — the language walks up from the worktree and finds the primary
  checkout's tree. Nothing to configure, no link to create.
- **External host** — the walk never reaches the primary checkout. Ancestor reuse
  silently does not apply, and a language that resolves upward will simply report
  a missing dependency, or worse, resolve to an unrelated tree further up.

Never carry a "Node needs no link" conclusion across hosts without re-checking
the layout. Verify by resolving the worktree path against the primary checkout,
not by assuming.

## Per-stack table

Add a row only when a project of that stack is actually bound to Nous. An
unproven row is a hypothesis, not a licence to act.

| Stack | Deterministic dependency | Shared cache | Status |
| --- | --- | --- | --- |
| `nodejs-generic`, `nextjs`, `nextjs-monorepo` | `node_modules` | — | **Proven on a nested host.** Node resolves `node_modules` upward, so a nested worktree already reaches the primary checkout's copy while the lockfile is unchanged; no link is needed and none should be created. On an external host this does not hold — re-decide |
| `laravel`, `laravel-livewire`, `laravel-vue` | `vendor` | — | **Unproven.** Composer's autoloader does not resolve upward, so nesting does not help. Do not assume a mechanism until a Laravel project is bound and the choice is measured |
| Rust | — | `target` via `CARGO_TARGET_DIR`; toolchain via `CARGO_HOME` / `RUSTUP_HOME`; compiler cache via `SCCACHE_DIR` | **Unproven, and not yet a `GraphifyStack` value.** `target/` is not safe to share as a plain directory; route it through `CARGO_TARGET_DIR` so Cargo's own locking applies. Host layout does not matter here — the variable is absolute. Add the stack value and this row together when a Rust tree exists |
| Python | `.venv` | — | **Unproven.** A virtualenv encodes absolute paths and is not relocatable; treat as private until measured |
| Anything else | — | — | Isolate per worktree and record the gap |

## Procedure

1. Resolve the host worktree root and determine nested or external.
2. Detect the stack before creating the worktree.
3. Find its row. If the stack has no row, isolate per worktree — the safe default
   — and record the gap rather than inventing a mechanism.
4. For a deterministic dependency: prefer ancestor resolution where the layout
   permits. Use a link only where it does not, and only onto a path that does not
   already exist. Never replace an existing directory.
5. For a shared cache: point the environment variable at a path under the primary
   checkout, never under a host worktree root.
6. Never link anything in the must-stay-private set.
7. If the lockfile changes, serialise one install in the primary checkout after
   review. Do not install inside a worktree.

## Removal

A clean worktree is not automatically safe to remove. Verify all four first:

- working tree status is clean;
- no commits unique to its branch;
- ancestry or patch equivalence against the branch that absorbed the work;
- archive disposition recorded for anything unique.

A dirty worktree stays until its owner commits or its disposition is recorded.
Removing the directory removes neither the branch nor its commits.

## Links are a cleanup hazard

A junction or symlink is followed by recursive delete. A `rm -rf`, `git clean
-fdx`, or equivalent run inside a worktree can therefore delete the *contents of
the target*, not merely the link — destroying the primary checkout's shared tree.
Prefer ancestor resolution wherever the layout and language allow it, and treat
every link as a hazard during cleanup.
