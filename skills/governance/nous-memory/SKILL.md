---
name: nous-memory
description: Use bounded Nous continuity without treating recall, checkpoints, Graphify, or model output as current proof.
applyTo:
  - governance
  - memory
risk: medium
roles:
  - planner
  - audit
---

# Nous Memory

Follow `../nous-lifecycle/SKILL.md` and `../nous-workspace/SKILL.md` first.

Memory is continuity only. It never closes acceptance, ratifies a decision, or proves the current repository state.

## Storage and ownership

| Data | Owner |
| --- | --- |
| Continuity turns/checkpoints | PostgreSQL `memory_records` / `memory_outbox` |
| Acceptance proof | `runtime/evidence/` plus live `evidence` inspection |
| Current source truth | Live `repo` reads |
| Source structure hints | Replaceable `runtime/graphify/` output |
| Decision authority | Ratified decision store, not memory classification |

## Neutral memory modes

- `memory.recall`: bounded hints for resuming a known project/task.
- `memory.status`: counts and recent bounded continuity metadata.
- `memory.checkpoint`: explicit provenance-bound checkpoint only when the supplied evidence pointer resolves.

Automatic continuity belongs to the deterministic milestone worker. It writes only on meaningful projected transitions (`started|blocked|resumed|completed|decision ratified|evidence verified|session ended with progress`). Routine reads, polls, grep, and unchanged status produce no writes.

The legacy `HERMES_MEMORY_AUTO_HOOK` post-tool writer is default-off compatibility behavior. Do not enable it on the neutral lifecycle path; doing so can duplicate milestone continuity.

## Recall procedure

1. Bind recall to the active project and task/capsule scope.
2. Prefer exact active plan/task/decision/evidence links.
3. Exclude forgotten and superseded authority by default.
4. Keep subagent fallback to at most five validated references.
5. Inspect every evidence pointer and re-read live repository state before making a current-state claim.
6. Treat stale/missing references as a revalidation request, not as PASS or failure evidence.

## Retention

- Ordinary old unreferenced continuity may be soft-forgotten.
- Achieved checkpoints, decision history, and active-plan/task/capsule/evidence references are never automatically deleted.
- Payload expiration preserves registry identity, digest, state, and history.
- Hard deletion remains a separate privacy/security workflow.

## Never persist

Raw prompts, transcripts, stdout/stderr, source bodies, credentials, model hidden reasoning, full tool JSON, Graphify graph bodies, or Omni SQLite/output bodies.
