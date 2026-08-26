# Nous Checkpoint-Wave Execution Design

**Status:** Ratified
**Date:** 2026-08-21

## Goal

Complete the Nous roadmap with parallel implementation where boundaries are genuinely independent, without losing authority, evidence, or recovery state during context compaction.

## Core flow

```text
reviewed stable checkpoint
  → freeze shared contracts
  → fan out isolated capsule worktrees from one base SHA
  → test and review each capsule
  → fan in accepted capsules serially
  → run convergence acceptance
  → create the next stable checkpoint
  → remove transferred or rejected worktrees
```

The integration branch is the only program authority. Worktrees produce bounded transfer commits; they do not update global status or silently redefine shared contracts. This operating law grants no push, merge, deploy, activation, force-push, or destructive cleanup authority.

## Stable checkpoint gate

Fan-out begins only from a recorded commit that has:

- focused and adjacent regression tests;
- a green full suite: zero failures, with exact total/pass/fail/skip counts recorded;
- typecheck and build where applicable;
- real PostgreSQL acceptance for persistence changes;
- `git diff --check` and a secret scan;
- independent Critical/Important review;
- truthful current documentation.

No baseline exception is permitted at this gate. A known-failing test is a blocker, never an accepted baseline, because the checkpoint is the fan-out base for every capsule in the next wave.

Every capsule records the same `baseSha`. Uncommitted integration state is never a fan-out base.

## Capsule contract

Each implementation capsule declares:

- goal and non-goals;
- `baseSha`;
- owned write paths;
- read-only dependencies;
- frozen interfaces and versions;
- forbidden paths and operations;
- typed inputs and outputs;
- prerequisite capsule IDs;
- integration order: a unique positive integer within the wave;
- RED and GREEN checks;
- integration and failure expectations;
- lane identity and eligibility: `laneId`, `prerequisiteLaneIds`, `laneStatus`, `readOnly`, and `claimsAcceptance`;
- deletion rule: a surface without a live caller, unique responsibility, or acceptance proof is deleted rather than retained defensively.

A worker may not broaden its write scope. A missing shared contract becomes a bounded contract-delta proposal to the integration branch; it is never patched independently in several worktrees.

### Exact-base worktree preflight

Every executable capsule runs the read-only preflight before its first RED/edit and again at handoff:

```text
node scripts/worktree-preflight.mjs \
  --wave <wave.md> --capsule <capsule-id> \
  --authority-repo <integration-checkout> --authority-ref <recorded-authority-ref> \
  --worktree <candidate-worktree> --mode <pre-edit|handoff> \
  [--gate <name=pass|fail|skipped>]...
```

`pre-edit` requires the authority ref, wave checkpoint, capsule base, and candidate `HEAD` to be the same full SHA, verifies that the candidate shares the authority repository, and rejects any dirty path. It reports a mismatch but never checks out, merges, resets, rebases, switches, or otherwise moves the worktree. The safe response to a stale pinned worktree is to create a fresh worktree at the recorded checkpoint, or use a clean coordinator-owned workspace already at that checkpoint.

`handoff` requires `HEAD` to descend from the checkpoint, combines committed paths in `checkpoint..HEAD` with current dirty/untracked paths, and rejects every path outside the capsule's normalized `ownedPaths`. Its JSON report records base, authority, head, changed paths, and closed gate statuses for the coordinator; the report is transfer metadata, not acceptance evidence by itself.

### Lane eligibility

Eligibility is mechanical, not editorial. Each capsule carries a stable `laneId` naming the master-plan lane it implements (for example `G2`, `F1`, `E1`), and `prerequisiteLaneIds`, the exact lane IDs that must already be accepted. Lane IDs are the master plan's own lane identifiers, so a validator can compare them without interpreting prose.

The wave file embeds one JSON object. That object is the only parseable wave contract; `JSON.parse` consumes it and never the master plan. A human copies `knownLaneIds` from the master plan into this object.

```json
{
  "checkpointSha": "replace-with-full-40-char-checkpoint-sha",
  "knownLaneIds": ["G2", "F1"],
  "acceptedLanes": [
    { "laneId": "G2", "status": "accepted", "evidence": "task #305 independent review, Spec PASS / Quality APPROVED" }
  ],
  "capsules": []
}
```

`knownLaneIds` is the closed set of master-plan lane identifiers; a capsule `laneId` or `prerequisiteLaneIds` entry not in this list is unknown and is rejected. `acceptedLanes` is the subset already accepted at this checkpoint. Each accepted entry is minimal — a lane ID, `status`, and the evidence pointer needed to validate it. An entry is usable only when `status` is `accepted`, `evidence` is a non-empty pointer, and `laneId` is in `knownLaneIds`. A lane absent from `acceptedLanes` is treated as unaccepted; absence is never optimistic. `capsules` holds the per-capsule objects.

`laneStatus` is exactly one of `executable` or `blocked-preparation`. It is decided from the master-plan DAG before any worktree is created; creating a worktree never confers eligibility, and no capsule may bypass the DAG by declaring its own status.

- `executable` requires that every ID in its `prerequisiteLaneIds` appears in `acceptedLanes` with `status: "accepted"`, and that every `dependsOn` capsule is present in the same wave manifest with a lower `integrationOrder`. An executable capsule may write inside its `ownedPaths` and may claim lane acceptance when its GREEN and integration checks pass.
- `blocked-preparation` is the only status available to a lane whose master-plan prerequisites are unmet. It requires `readOnly: true`, an empty `ownedPaths`, and `claimsAcceptance: false`. Such a capsule produces audit findings or proposed frozen-contract text as its typed output; the integration controller, not the capsule, writes any accepted text to the integration branch. It never creates a transfer commit and its checks can never be cited as lane acceptance.

`claimsAcceptance: true` is permitted only when `laneStatus` is `executable`.

### Validator requirements

The wave validator rejects a manifest when any of the following holds:

- a required field is missing, or an unreplaced placeholder value remains;
- `laneStatus` is not one of the two allowed values;
- `laneStatus` is `blocked-preparation` and `readOnly` is not `true`, `ownedPaths` is non-empty, or `claimsAcceptance` is not `false`;
- `claimsAcceptance` is `true` while `laneStatus` is not `executable`;
- an `executable` capsule names a `prerequisiteLaneIds` entry that is absent from `acceptedLanes` or recorded there without `status: "accepted"` and a non-empty evidence pointer;
- a capsule's `laneId` is missing, empty, or not in `knownLaneIds`;
- a `prerequisiteLaneIds` entry is not in `knownLaneIds`;
- `knownLaneIds` itself contains duplicates;
- an `acceptedLanes[].laneId` is not in `knownLaneIds`;
- `prerequisiteLaneIds` contains duplicates, or a lane ID duplicated across `acceptedLanes` entries;
- a capsule lists its own `laneId` in `prerequisiteLaneIds` (self-dependency);
- capsule IDs are duplicated, or base SHAs differ across capsules;
- any `baseSha` is not a full 40-character hexadecimal SHA — abbreviations are rejected because they are ambiguous over time;
- a `dependsOn` ID is unresolved in the wave manifest;
- the `dependsOn` relation contains a cycle;
- any dependency's `integrationOrder` is not strictly lower than its dependent's;
- `integrationOrder` is not a unique positive integer across the wave;
- two capsules' `ownedPaths` overlap under prefix containment.

### Owned-path normalization

Overlap is decided only after normalization, because the platform is Windows and raw manifest text is not comparable:

1. replace every backslash with a forward slash;
2. collapse repeated separators;
3. strip a trailing slash;
4. reject an absolute path, a drive-letter path, a UNC path, and any path with a segment equal to `.` or `..` at any position, not only at the start. A segment that merely contains a dot, such as `x.ts`, is valid;
5. reject an empty path and a bare root — a capsule owns named paths, never the repository root.

Two normalized paths `a` and `b` overlap when `a === b || a.startsWith(b + '/') || b.startsWith(a + '/')`. Because Windows filesystems are case-insensitive, comparison also rejects paths that collide only by case; the normalized form is compared case-folded so `Architecture/Src` and `architecture/src` are treated as the same owned path.

### Capsule delivery

A validated capsule reaches its writer either as inline JSON in the dispatch message or as an absolute read-only path inside the integration tree. The wave manifest lives under `.superpowers/`, which is ignored by Git; it is therefore never copied into a worktree or a review kit, since an ignored file carried into a worktree becomes an untracked artifact that no reviewer can trace to the manifest.

## Parallelism rules

Safe parallel lanes have disjoint write scopes and consume frozen contracts. Examples include pure validators, parser-specific selectors, isolated filesystem components, UI components against frozen DTOs, read-only audits, independent reviews, and Graphify structural work that does not change lifecycle authority.

One serial owner is required for:

- PostgreSQL schema and migration order;
- event vocabulary and lifecycle state transitions;
- project identity and authority semantics;
- achievement and invalidation policy;
- shared MCP catalog and route composition;
- central security/redaction policy;
- shared generated types and dependency manifests;
- package-lock changes;
- master plan, PRD, and Definition-of-Done status.

Many writers may run in one wave, but only one writer may own each shared surface. Integration remains serial.

## Fan-in discipline

A capsule reaches the integration queue only after focused tests, self-review, and independent review. The controller then:

1. verifies the capsule base SHA and write scope;
2. inspects its transfer commit semantically;
3. integrates one capsule at a time;
4. runs boundary and affected convergence tests;
5. accepts, repairs, or rejects the capsule;
6. records the integrated commit and evidence.

Conflicts are resolved by authority and proven behavior, never by automatic ours/theirs selection.

## Worktree lifecycle

Worktrees contain tracked source and their declared write scope only. They never contain copied runtime corpora, databases, logs, evidence bodies, review kits, nested worktrees, or per-worktree `node_modules`.

After integration or rejection, for worktrees created by the current wave only:

- inspect for unique dirty work;
- record the disposition;
- retain only required canonical evidence/reports;
- remove the worktree;
- prune its registration;
- delete its branch only when `git merge-base --is-ancestor replace-with-capsule-branch replace-with-integration-branch` exits `0`.

A completed wave with leftover disposable worktrees created by that wave is not done. Pre-existing worktrees are a separate non-blocking audit: never mass-delete them, and retain any branch with unique/unmerged work until its disposition is reviewed.

## Compaction recovery

`.superpowers/sdd/progress.md` is the local recovery ledger. It records only current checkpoints, active capsules, review state, blockers, and next action. It is not project authority and never contains raw prompts, transcripts, command output, source bodies, or secrets.

After compaction, controllers must read the self-contained ledger, Git status/log, and the absolute current-master-plan path recorded by the ledger before dispatching work. Those three sources plus current evidence are the only recovery inputs; there is no separate task-graph artifact to consult. The ledger lists active task IDs with one-line scopes and verification pointers. Stale entries are replaced, not accumulated.

## Wave acceptance

A wave is complete only when:

- every accepted capsule came from the recorded base SHA;
- write scopes did not overlap without an explicit serial owner;
- every capsule passed independent review;
- no `blocked-preparation` capsule was counted as lane acceptance; its output is audit or draft text only;
- all accepted capsules were integrated serially;
- convergence tests and real-PostgreSQL gates passed where required;
- the full suite is green with zero failures and exact totals recorded, with no baseline exception;
- typecheck/build/diff/secret checks passed;
- current documentation is truthful;
- a new reviewed checkpoint commit exists;
- transferred and rejected worktrees are removed.

## Initial adoption

The current dirty integration tree is not yet a valid fan-out base. Task #305 is independently reviewed and approved. Task #324 passed core review but carries confirmed Important follow-up work, so it still blocks the checkpoint until that work is implemented and re-reviewed; its earlier suite totals are pre-follow-up and are not final gate evidence. Task #323 remains active until re-review. Complete the follow-up, receive the outstanding reviews, run convergence verification, review the staged manifest, and create a curated checkpoint commit under the recorded authorization.

The next roadmap wave may then fan out `executable` capsules only for lanes whose master-plan prerequisites are accepted. Lanes still blocked by the master-plan DAG take `blocked-preparation` capsules under the eligibility rules above: read-only, no owned paths, and no acceptance claim. Candidate preparation includes native-host proof, E1 evidence identity, decision authority, K1 eligibility, lazy workspace, MCP caller deletion, and control-room information architecture where their write scopes are disjoint.
