---
name: git-workflow
description: Standard git workflow for executor agents — branching, committing, PR creation, conflict resolution. Use when writing code that will be committed.
applyTo:
  - hermes
  - smartpos
  - typescript
  - laravel
risk: low
---

# Git Workflow Skill

## When to Use
- Creating feature branch
- Writing commits
- Opening PR
- Resolving merge conflicts
- Working in worktrees (swarm/parallel)

## Branch Naming

```
<type>/<ticket-or-slug>/<short-desc>

Types:
  feat/     — new feature
  fix/      — bug fix
  refactor/ — code restructure (no behavior change)
  chore/    — deps, config, CI
  docs/     — documentation only
  hotfix/   — production emergency

Examples:
  feat/POS-123/order-discount-logic
  fix/payment-rounding-error
  refactor/hermes/split-orchestrator
  chore/upgrade-typescript-5.5
```

## Commit Messages

```
<type>(<scope>): <imperative description>

type: feat|fix|refactor|chore|docs|test|perf|ci
scope: module or domain (optional)
description: what it does, not what you did

Examples:
  feat(payment): add retry on gateway timeout
  fix(stock): correct rounding in dual-write check
  refactor(orchestrator): extract format helpers
  chore: upgrade @sentropic/graphify to 0.15.1
  test(signal): add edge case for empty input
```

### Rules
- Imperative mood ("add" not "added")
- Max 72 chars first line
- Body optional, wrap at 72
- Reference ticket if exists: `Refs: POS-456`
- Breaking changes: `BREAKING CHANGE:` in footer

## PR Workflow

```
1. Create branch from main/develop
2. Make focused commits (one concern per commit)
3. Push + open PR
4. PR title = same format as commit
5. PR body:
   - What: one sentence
   - Why: context/ticket
   - How: brief approach (if non-obvious)
   - Testing: how to verify
6. Request review
7. Address feedback (fixup commits OK, squash on merge)
```

## Conflict Resolution

```
When merge conflicts occur:

1. git fetch origin main
2. git rebase origin/main  (prefer rebase over merge)
3. For each conflict:
   - Read BOTH sides
   - If unsure → ask PM, don't guess
   - Keep the version that matches current business logic
4. git add resolved files
5. git rebase --continue
6. Force push (branch only, NEVER main)
```

### Rules
- Never force push `main` or `develop`
- Rebase feature branches, merge to main
- When in doubt about conflict resolution → escalate to PM

## Worktree Pattern (Swarm)

```bash
# Create worktree for parallel work
git worktree add ../hermes-feat-auth feat/auth-refactor

# Work in worktree (separate directory)
cd ../hermes-feat-auth
# ... make changes ...
git add . && git commit

# Remove when done
cd ../hermes
git worktree remove ../hermes-feat-auth
```

### Rules
- One worktree per task/agent
- Don't share worktrees between agents
- Clean up after merge
- Never checkout same branch in 2 worktrees

## Safety Guards

| Action | Rule |
|--------|------|
| `git push --force` | Only on feature branches, NEVER main |
| `git reset --hard` | Only if no uncommitted work |
| Delete branch | Only after merged PR |
| Rewrite history | Only on unshared branches |
| `git clean -fd` | Double check — deletes untracked files |

## Hermes-Specific

- PM gate applies to all PRs touching: payment, stock, RBAC, schema
- Executor agent creates branch + commits but does NOT merge
- Merge = PM action only (or after reviewer + audit pass)
- Worker contract output includes: branch name, commit list, files changed
