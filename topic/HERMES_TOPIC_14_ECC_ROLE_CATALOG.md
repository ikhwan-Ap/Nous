# HERMES_TOPIC_14 — ECC Role Catalog → Hermes Mapping

**Date:** 2026-07-01
**Status:** REFERENCE
**Scope:** ECC agent/subagent roles and Hermes equivalents
**Evidence:** `docs/research/ECC_DEEP_DIVE.md`

---

## 1. ECC Agent Definition Shape

```markdown
---
name: code-reviewer
description: Use this agent when user asks to review code...
model: inherit|sonnet|opus|haiku
color: blue|cyan|green|yellow|magenta|red
tools: ["Read", "Write", "Grep", "Bash"]
---

You are a senior code reviewer...
```

Trigger = `description` + examples + manual command.

---

## 2. ECC Role Catalog

| ECC Role | Purpose | Hermes Equivalent | Adopt? |
|----------|---------|-------------------|--------|
| `code-reviewer` | General code quality review | `reviewer` / `pr_reviewer_craft` | ✅ already |
| `code-explorer` | Explore codebase in parallel | Graphify + repo search | ✅ already/partial |
| `code-architect` | Propose architecture options | `architect` role | ✅ already |
| `test-generator` | Generate tests | `test_repair` / future test skill | ⚠️ partial |
| `documentation-writer` | Write docs/readme/handoffs | none explicit | ⚠️ add later |
| `security-auditor` | Security review | action-gate + reconcile + future repo-security | ⚠️ partial |
| `silent-failure-hunter` | Find swallowed errors | `skills/code-review/silent-failure-hunter` | ✅ added |
| `pr-test-analyzer` | Test coverage review | future skill | ⏳ later |
| `comment-analyzer` | Comment quality/noise review | future skill | ❌ low priority |
| `type-design-analyzer` | TS type architecture review | `skills/code-review/type-design-analyzer` | ✅ added |
| `code-simplifier` | Reduce complexity | `skills/code-review/code-simplifier` | ✅ added |

---

## 3. ECC Workflow Roles

### Feature Dev

```
Discovery
  → code-explorer x2-3 (parallel)
  → clarifying questions
  → code-architect x3:
      1. minimal diff
      2. clean architecture
      3. pragmatic balance
  → implementation
  → code-reviewer
  → summary
```

Hermes mapping:
- `signal-detector` decides weight
- `composer-chain` handles architect/planner/reviewer
- `executor_pool` handles implementation
- PM gate wraps writes

### PR Review

```
Parse diff
  → parallel reviewers:
      bugs
      style
      rule violations
  → validation subagents per finding
  → false-positive filtering
  → high-signal report
```

Hermes mapping:
- future `repo-security.ts`
- current `code-quality-audit` skill
- current `reviewer` role
- add specialized skills as context packs

### Swarm

```
Coordinator
  → agent per worktree
  → dependency state file
  → stop hook notifies coordinator
```

Hermes mapping:
- TOPIC-11 Swarm Coordinator
- use executor jobs + worktrees, not tmux state files

---

## 4. Roles Worth Copying as Hermes Skills

Already added:
- `skills/code-review/silent-failure-hunter/SKILL.md`
- `skills/code-review/type-design-analyzer/SKILL.md`
- `skills/code-review/code-simplifier/SKILL.md`
- `skills/governance/code-quality-audit/SKILL.md`

Later:
- `skills/code-review/pr-test-analyzer/SKILL.md`
- `skills/security/security-auditor/SKILL.md`

Skip:
- `comment-analyzer` — low value/noise risk
- `documentation-writer` — planner role already covers; Hermes = single PM, not multi-user
- generic `test-generator` — too broad unless tied to framework

---

## 5. Recommended Hermes Role Set

Keep small:

| Layer | Role/Skill |
|-------|------------|
| Core Composer | `architect`, `planner`, `reviewer`, `audit`, `qa`, `composer_judge` |
| Execution | `executor`, `ui_executor`, `diff_surgeon`, `test_repair`, `pr_reviewer_craft` |
| Evidence | Graphify query, repo search, memory search |
| Review Skills | code-quality-audit, silent-failure-hunter, type-design-analyzer, code-simplifier |
| Future Swarm | coordinator, worker-agent, verifier-agent |

---

## Current Truth Update — 2026-07-02

- This is a role mapping/reference doc, not current skill inventory authority.
- Current skills inventory belongs in Topic 15 and `skills/`.
- `repo-security.ts` exists; security-auditor mapping is no longer purely future.
- Graphify is wired as direct evidence, not hook-only.
- Task swarm exists as Hermes-native coordination, not an ECC clone.

*Status: REFERENCE — ECC roles mapped; inventory details deferred to Topic 15.*
