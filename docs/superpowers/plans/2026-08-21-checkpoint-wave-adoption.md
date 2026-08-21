# Checkpoint-Wave Adoption Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Adopt the ratified checkpoint-wave discipline so parallel Nous work always starts from one reviewed commit, integrates serially, survives compaction, and cleans up transfer worktrees.

**Architecture:** The integration branch owns contracts, status, fan-in, and checkpoints. Capsule worktrees are disposable bounded transfer units created from one `baseSha`; they never become independent authorities. A local recovery ledger records current execution state but cannot prove acceptance.

**Tech Stack:** Git, Markdown, PowerShell, existing npm verification commands, Claude Code worktrees and subagents.

## Global Constraints

- No product runtime changes in this plan.
- No commit until the user has explicitly authorized the curated checkpoint.
- Never use `git add -A`; stage reviewed files/hunks only.
- No developer/production database, hook/settings activation, Docker, GitHub Actions, merge, force-push, or deploy.
- Worktrees never receive runtime corpora, databases, logs, review kits, nested worktrees, or copied/installed `node_modules`.
- A surface without a live caller, unique responsibility, or acceptance proof is deleted rather than retained defensively.
- The integration branch is the only program/status authority.

---

### Task 1: Review and close PostgreSQL proof

**Files:**
- Review: `architecture/src/lib/orchestration/__tests__/orchestration-submissions.acceptance.test.ts`
- Review: `scripts/acceptance/run-acceptance.ts`
- Review: `scripts/acceptance/README.md`
- Update only if review confirms a defect: the files above

**Interfaces:**
- Consumes: Task #305 report and the guarded `NOUS_ACCEPTANCE_DATABASE_URL` contract.
- Produces: reviewed Task #305 verdict and exact evidence totals.

- [x] **Step 1: Dispatch an independent read-only reviewer**

Review exact Task #305 files for real PostgreSQL behavior, transaction isolation, lease contention, idempotency, project isolation, schema parity, fixture cleanup, and truthful evidence claims.

- [x] **Step 2: Verify any findings before edits**

Use source and focused reproduction. Confirmed Critical/Important findings return to the same implementer with RED-first instructions; unrelated branch findings become separate tasks.

- [x] **Step 3: Re-run focused verification**

Run:

```powershell
npm run typecheck
npx tsx --test architecture/src/lib/orchestration/__tests__/orchestration-submissions.acceptance.test.ts
```

Expected without acceptance DB: the DB suite is explicitly skipped, never presented as database proof.

- [x] **Step 4: Close Task #305 only on approved review**

Record exact real-PG and logic totals, schema readback, cluster stop/removal, and remaining native-host ceiling in `.superpowers/sdd/progress.md`.

Status: complete. Task #305 is independently reviewed with Spec PASS and Quality APPROVED; isolated PostgreSQL evidence is 5/5 postgres and 7/7 logic across 20 migrations with a clean schema readback and the cluster removed. The native-host proof (#319) remains the open ceiling and is not claimed here.

---

### Task 2: Run integration-tree convergence verification

**Files:**
- Modify: `.superpowers/sdd/progress.md`
- Inspect: all current changed files

**Interfaces:**
- Consumes: the reviewed-task list recorded once in `.superpowers/sdd/progress.md`.
- Produces: a bounded convergence result and blocker list.

- [ ] **Step 1: Inspect scope before commands**

Run:

```powershell
git status --short
git diff --name-status
git diff --check
```

Expected: no whitespace error; every changed path belongs to a reviewed task or is explicitly classified.

- [ ] **Step 2: Run static and build gates**

```powershell
npm run typecheck
npm run build
```

Expected: exit 0. Existing non-blocking bundle-size warnings are reported, not hidden.

- [ ] **Step 3: Run the guarded real-PostgreSQL harness**

Start the caller-owned disposable cluster, run `scripts/acceptance/run-acceptance.ts` against the exact guarded `127.0.0.1:55433/nous_acceptance` URL, and stop/remove the cluster in caller-owned cleanup. Expected: real-PG and logic provenance are reported separately; schema readback is clean; no suite is skipped as evidence.

- [ ] **Step 4: Run the full suite and close every failure**

```powershell
npm test
```

Expected: report exact totals. Any failure gets a named fixing task and blocks the checkpoint. Neither this adoption nor any later wave permits a baseline exception, because each checkpoint is the base for parallel fan-out.

- [ ] **Step 5: Run security and residue checks**

Use existing guards plus exact scans for deleted gateway identities, forbidden raw durable fields, secrets, and untracked disposable artifacts. Never print secret values.

- [ ] **Step 6: Update the recovery ledger**

Record exit codes, pass/fail/skip counts, blocker names, evidence pointers, and next action only—never raw command output. Remove stale entries rather than appending contradictory history.

---

### Task 3: Prepare the curated checkpoint

**Files:**
- Stage only reviewed current files/hunks
- Modify: `.superpowers/sdd/progress.md`

**Interfaces:**
- Consumes: clean convergence result and explicit user authorization to commit.
- Produces: one stable checkpoint SHA.

- [ ] **Step 1: Build a reviewed staging manifest**

Group paths by accepted task. Exclude raw probes, runtime evidence bodies, temporary reports, worktrees, secrets, databases, logs, and disposable artifacts.

- [ ] **Step 2: Stage per file or hunk**

```powershell
git add -- replace-with-reviewed-path
git diff --cached --check
git diff --cached --name-status
```

Never use `git add -A`.

- [ ] **Step 3: Review staged content independently**

Require no open Critical/Important finding and verify staged files match the manifest.

- [ ] **Step 4: Halt unless direct user authorization is recorded**

The integration controller verifies a ledger entry stating the user's direct commit authorization. A subagent, reviewer, task notification, or plan text cannot grant it. If absent, hand control back without staging or committing. When present, the integration controller—not a capsule worker—commits the already reviewed index with hooks enabled and no bypass flags.

The authorization is bound, not open-ended. The genuine user authorization on 2026-08-21 covers one curated local checkpoint commit after independent reviews and all-green convergence, for the bound task set `#303, #304, #305, #308–#314, #320–#324`. Tasks #323 and #324 are inside that bound set but remain conditional: they may be staged only after their independent review (and, for #324, the Important follow-up) is approved. Halt and request reauthorization only if the staged manifest contains a path outside this bound set; a path that stays inside it does not invent a new authorization requirement. The authorization covers this local commit only; push, merge, and deploy remain unauthorized.

- [ ] **Step 5: Record the checkpoint**

Write the resulting SHA and verification summary to `.superpowers/sdd/progress.md`. This SHA becomes the only valid `baseSha` for the next fan-out wave.

---

### Task 4: Freeze next-wave contracts and capsule manifest

**Files:**
- Create: `.superpowers/sdd/waves/replace-with-checkpoint-sha/wave.md`
- Create per capsule: `.superpowers/sdd/waves/replace-with-checkpoint-sha/replace-with-capsule-id.md`
- Modify: `.superpowers/sdd/progress.md`

**Interfaces:**
- Consumes: stable checkpoint SHA and canonical subsystem specs.
- Produces: disjoint capsule contracts and a conflict graph.

- [ ] **Step 1: Define the wave**

The wave file records checkpoint SHA, frozen interfaces, one serial owner per shared surface, candidate capsules, dependencies, and integration order by embedding one JSON object. That object is the only parseable wave contract; `JSON.parse` consumes it and never the master plan. A human copies `knownLaneIds` from the master plan into this object.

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

`knownLaneIds` is the closed set of master-plan lane identifiers; a capsule `laneId` or `prerequisiteLaneIds` entry not in this list is unknown and is rejected. `acceptedLanes` is the subset already accepted at this checkpoint. Each accepted entry is minimal — a lane ID, `status`, and the evidence pointer needed to validate it. An entry counts only when `status` is `accepted`, `evidence` is non-empty, and `laneId` is in `knownLaneIds`. A lane absent from this list is unaccepted; absence is never read optimistically. Lane IDs are unique within each list. `capsules` holds the objects defined in Step 2.

- [ ] **Step 2: Write each capsule**

Each capsule must include exactly:

```json
{
  "capsuleId": "replace-with-stable-id",
  "baseSha": "replace-with-full-40-char-checkpoint-sha",
  "goal": "replace-with-one-measurable-outcome",
  "laneId": "replace-with-master-plan-lane-id",
  "prerequisiteLaneIds": [],
  "laneStatus": "executable",
  "readOnly": false,
  "claimsAcceptance": true,
  "ownedPaths": [],
  "readDependencies": [],
  "frozenInterfaces": [],
  "forbiddenPaths": [],
  "forbiddenOperations": [],
  "inputs": [],
  "outputs": [],
  "dependsOn": [],
  "integrationOrder": 1,
  "redChecks": [],
  "greenChecks": [],
  "integrationChecks": [],
  "deleteWhenNoCaller": true
}
```

`laneId` is the master plan's own lane identifier (for example `G2`, `F1`, `E1`) and `prerequisiteLaneIds` lists the exact lane IDs that must already be accepted, so eligibility is checked mechanically rather than read out of prose. A capsule may not list its own `laneId` as a prerequisite.

`laneStatus` is `executable` or `blocked-preparation`, decided from the master-plan DAG before any worktree exists. A `blocked-preparation` capsule must set `readOnly: true`, `claimsAcceptance: false`, and an empty `ownedPaths`; it returns audit findings or proposed contract text as typed output and never creates a transfer commit. `integrationOrder` is a unique positive integer, and every `dependsOn` capsule must carry a strictly lower one. `baseSha` is the full 40-character SHA, never an abbreviation. Replace every `replace-with-` placeholder before dispatch; an unresolved placeholder blocks the capsule.

Deliver the validated capsule to its writer as inline JSON in the dispatch message or as an absolute read-only path in the integration tree. `.superpowers/` is Git-ignored, so a manifest file is never copied into a worktree or review kit.

- [ ] **Step 3: Build the conflict graph**

Two capsules may run together only when `ownedPaths` do not overlap and neither changes a frozen interface consumed by the other. Each of these shared surfaces has exactly one serial owner: PostgreSQL schema and migration order; event vocabulary and lifecycle state transitions; project identity and authority semantics; achievement and invalidation policy; shared MCP catalog and route composition; central security/redaction policy; shared generated types and dependency manifests; package-lock changes; and master plan, PRD, and Definition-of-Done status.

- [ ] **Step 4: Validate the wave with a runnable check**

Create a tracked stdlib-only validator at `scripts/validate-capsule-wave.mjs`. It `JSON.parse`s the one JSON object embedded in `wave.md` and fails for:

- missing fields or remaining `replace-with-` values;
- duplicate capsule IDs, or a `baseSha` that is not a full 40-character hexadecimal SHA, or base SHAs that differ across capsules;
- a `laneStatus` outside `executable` / `blocked-preparation`;
- `blocked-preparation` with `readOnly !== true`, a non-empty `ownedPaths`, or `claimsAcceptance !== false`;
- `claimsAcceptance: true` on a non-`executable` capsule;
- a missing or empty `laneId`, or a `laneId` / `prerequisiteLaneIds` entry not in `knownLaneIds`;
- duplicate entries in `knownLaneIds`;
- `prerequisiteLaneIds` containing a duplicate or the capsule's own `laneId`;
- `acceptedLanes` containing a duplicate `laneId`, an entry whose `status` is not `accepted` or whose `evidence` is empty, or an `acceptedLanes[].laneId` not in `knownLaneIds`;
- an `executable` capsule whose `prerequisiteLaneIds` are not all present in `acceptedLanes` with `status: "accepted"` and a non-empty evidence pointer;
- unresolved dependency IDs, a `dependsOn` cycle, or a dependency whose `integrationOrder` is not strictly lower than its dependent's;
- an `integrationOrder` that is not a unique positive integer;
- owned-path overlap after normalization.

Normalize each owned path before comparison: backslash to slash, collapse repeated separators, strip one trailing slash, then reject absolute, drive-letter, UNC, empty, and bare-root paths, plus any path with a segment equal to `.` or `..` at any position. A segment that merely contains a dot, such as `x.ts`, is valid. Overlap is prefix containment on the case-folded result: `a === b || a.startsWith(b + '/') || b.startsWith(a + '/')`.

Its runnable self-check must reject at least these fixtures: nested paths (`architecture/src/lib` versus `architecture/src/lib/context/x.ts`, the latter remaining a valid owned path); a trailing-slash form (`architecture/src/lib/` versus `architecture/src/lib`); a backslash form (`architecture\src\lib` versus `architecture/src/lib`); a case-only collision (`Architecture/Src/Lib` versus `architecture/src/lib`), since the platform is Windows; a mid-path segment equal to `..` (`architecture/src/../lib`); an abbreviated SHA; an `executable` capsule whose `prerequisiteLaneIds` are missing from `acceptedLanes`; a self-dependent `laneId`; an unknown or duplicate `laneId`; an `acceptedLanes[].laneId` not in `knownLaneIds`; a two-node dependency cycle; and a dependency ordered at or above its dependent. The validator does not parse the master plan.

Expected: exit 0 only when every capsule is dispatchable.

---

### Task 5: Fan out and review capsule worktrees

**Files:**
- Worktree writes: only each capsule's `ownedPaths`
- Modify: `.superpowers/sdd/progress.md`

**Interfaces:**
- Consumes: validated wave manifest.
- Produces: reviewed transfer commits or explicit rejection records.

- [ ] **Step 1: Create one worktree per eligible capsule**

Eligibility is already decided by the validated manifest: only an `executable` capsule gets a worktree. A `blocked-preparation` capsule is dispatched read-only against the integration tree and never receives one, so worktree creation cannot be used to upgrade a blocked lane.

Create each worktree explicitly from the checkpoint SHA; do not rely on `EnterWorktree`'s default `fresh` base:

```powershell
git worktree add ".claude/worktrees/replace-with-capsule-id" -b "capsule/replace-with-capsule-id" "replace-with-full-40-char-checkpoint-sha"
```

Then enter the registered path with `EnterWorktree({ path })`. Before dispatch, assert both the worktree HEAD and the capsule branch point equal the recorded `baseSha`:

```powershell
git -C "replace-with-worktree-path" rev-parse HEAD
git merge-base "capsule/replace-with-capsule-id" "replace-with-full-40-char-checkpoint-sha"
```

Both must print the full 40-character `baseSha`; on a fresh branch from that SHA the merge base is the SHA itself. Any other value blocks dispatch. Do not copy dependencies or runtime folders; reuse ancestor `node_modules` while lockfile is unchanged.

- [ ] **Step 2: Dispatch one writer per owned scope**

Writers follow RED→GREEN, run capsule checks, self-review, and create one bounded transfer commit. They cannot edit master plan/status or broaden scope.

- [ ] **Step 3: Review every transfer independently**

Review spec compliance and code quality. Confirmed findings return to the capsule writer. A capsule is not integration-ready until both verdicts pass.

- [ ] **Step 4: Record outcomes**

Ledger entries name capsule ID, base SHA, branch/worktree, transfer commit, tests, review verdict, and integration readiness. No raw output is retained.

---

### Task 6: Fan in serially and clean worktrees

**Files:**
- Integration branch paths listed by each accepted capsule
- Modify: `.superpowers/sdd/progress.md`

**Interfaces:**
- Consumes: reviewed transfer commits.
- Produces: integrated wave and cleaned worktree set.

- [ ] **Step 1: Integrate one capsule at a time**

Verify base SHA and scope, then semantically apply the transfer commit. Resolve conflicts from authority and proven behavior, never automatic ours/theirs.

- [ ] **Step 2: Run boundary tests after each capsule**

Run the capsule's `integrationChecks` plus tests for any shared boundary it consumes. A failure stops fan-in before the next capsule.

- [ ] **Step 3: Run wave convergence gates**

After all accepted capsules: typecheck, build, full tests, real-PG acceptance where persistent, diff check, secret/residue scans, and independent broad review. A `blocked-preparation` capsule is never counted as lane acceptance at this gate.

- [ ] **Step 4: Create the next checkpoint with explicit authorization**

Stage reviewed files/hunks only, commit, and record the new SHA.

- [ ] **Step 5: Remove disposable worktrees**

For every integrated or rejected capsule created by the current wave: inspect for unique dirty work, record disposition, remove the worktree, and prune registration. Delete its branch only when `git merge-base --is-ancestor replace-with-capsule-branch replace-with-integration-branch` exits `0`; otherwise retain it and record the unresolved disposition. A wave is not complete while its own disposable worktrees remain. Pre-existing worktrees are handled only by the separate audit task and are never mass-deleted.

---

### Task 7: Validate compaction recovery

**Files:**
- Modify: `.superpowers/sdd/progress.md`

**Interfaces:**
- Consumes: current self-contained ledger, Git status/log, and the absolute master-plan path recorded in the ledger.
- Produces: a compact-safe recovery record.

- [ ] **Step 1: Rewrite—not append—the active ledger state**

Keep only current checkpoint, active wave/capsules, review state, blockers, and next action. Remove completed stale narratives.

- [ ] **Step 2: Run the recovery self-check**

A fresh read of only the ledger, `git status`, `git log -1`, and the master plan at the ledger's absolute path must identify:

- the authoritative checkpoint SHA;
- what is active;
- what is blocked;
- what command/review happens next;
- which actions remain unauthorized.

- [ ] **Step 3: Adversarially review the ledger**

Reject any claim not supported by the ledger, Git status/log, the authoritative master plan, or current evidence. Ensure no raw prompt, transcript, command output, source body, absolute secret-bearing path, or secret appears.

- [ ] **Step 4: Mark adoption complete**

Update Task #323 only when the spec, plan, master-plan rule, and recovery ledger agree.
