# Nous Lifecycle Contract V1

**Schema version:** `1`
**Status:** Frozen for MVP implementation
**Scope:** Nous lifecycle authority and validation vocabulary; no runtime wiring or database migration

## Authority boundary

Claude Code owns execution, permissions, cancellation, agents, and worktrees. Nous owns durable lifecycle identities, events, projected state, acceptance evidence, decisions, invalidation, and checkpoints. PostgreSQL is the sole Nous lifecycle persistence authority. Graphify is structure-only; memory and continuity artifacts are not current-state proof.

## Plan contract

A lifecycle plan contains:

- `schemaVersion`, exactly `1`;
- stable `planId` and `planVersion`;
- state: `proposed | approved | active | blocked | verified | achieved | stale | superseded`;
- uniquely identified requirements;
- uniquely identified acceptance criteria linked to known requirements.

Acceptance closure classes are:

- `deterministic`;
- `pm_review`;
- `security_review`;
- `legal_review`.

A required criterion in a `verified` or `achieved` plan must be `verified`, have no blocker, and reference current durable evidence. A non-deterministic criterion additionally requires explicit `approved` status. LLM output may propose candidates but cannot close these gates.

## Event envelope

Every persisted lifecycle event uses the executable `LifecycleEventEnvelope` in `architecture/src/lib/lifecycle/contracts.ts`:

```ts
{
  schemaVersion: '1';
  idempotencyKey: string;
  projectId: string;
  sessionId: string;
  taskId?: string | null;
  runId?: string | null;
  hostEventId: string;
  eventClass: EventClass;
  source: EventSource;
  type: string;
  subject: { type: string; id: string };
  generation: number;
  trustLevel: TrustLevel;
  causationId?: string | null;
  correlationId: string;
  occurredAt: string;
  receivedAt: string;
  payload: Record<string, unknown>;
}
```

Allowed sources are `claude-code-hook`, `nous-worker`, `nous-mcp`, and `pm-controller`. Event classes and trust levels reuse the existing richer Nous vocabulary exported by the TypeScript contract.

Idempotency keys derive from stable host or domain identity, never receipt time or raw payload. PostgreSQL persistence in Task 1 must enforce uniqueness and return an honest `success | deduped | degraded | failed` result.

Payloads are UTF-8 JSON capped at 10 KiB. Nested `transcript`, `toolOutput`, `stdout`, `stderr`, `rawOutput`, and `promptText` fields are forbidden. This key prohibition supplements, rather than replaces, value-level secret redaction required before persistence.

## PostgreSQL schema reuse and missing logical entities

Task 1 must reconcile against the current PostgreSQL reality rather than create duplicate authorities:

- Reuse `projects`, `tasks`, `decisions`, `approvals`, and `agent_runs` from `architecture/db/schema.sql` where lifecycle records need those existing identities and operational links.
- The current `nous_events` table in `architecture/src/lib/events/store.ts` lacks lifecycle identity, idempotency, causation, correlation, generation, and trust fields. It requires Task 1 forward-only reconciliation.
- Reuse `artifact_registry`/`artifact_events`, `decision_candidates`/`decision_candidate_artifacts`, and `memory_records`/`memory_outbox` from the existing migrations for artifact, decision-candidate, and continuity/checkpoint concerns.
- The minimal missing logical entities are a versioned lifecycle plan/requirements/acceptance operational projection; an event projector cursor/idempotency record if not represented by the reconciled event model; and explicit dependency edges/invalidation state.

These are logical gaps, not a frozen migration design. Task 1 must reconcile existing authorities and extend them forward-only rather than create duplicate authorities.

## Dependency fingerprints

Verified resume records bounded fingerprints with:

- kind: `plan_version | decision_authority | git_head | worktree | files | evidence | graphify | capsule_digest`;
- opaque `ref`;
- hexadecimal digest;
- ISO-8601 `observedAt`.

Resume verifies live authority in this order: plan version, active decisions, repository/worktree, bounded files, evidence, Graphify freshness, then capsule integrity. The verdict is `valid | stale | degraded | missing`. Graphify mismatch is a structure-freshness signal and can never independently prove PASS.

## Neutral orchestration contract

A plan carries capability requirements, a bounded task DAG, host-owned isolation, review policy, and at least one stop condition. Tasks require stable IDs, prompts, dependencies, capability requirements, and an output-schema version. Cycles, duplicate IDs, unknown dependencies, empty prompts, missing output schemas, and non-host worktree ownership are invalid.

A result contains one bounded result per task with `succeeded | failed | blocked | cancelled`, structured output, and evidence pointers. With plan context, unknown or duplicate task results are invalid. Host execution does not directly mark lifecycle achievement.

## Achievement and checkpoint invariant

`achieved` is allowed only after deterministic validation of the current plan version, all required acceptance gates, current durable evidence, required approvals, no blockers, and matching dependency fingerprints. The first transition emits one idempotent achievement event and one verified continuity checkpoint. The checkpoint stores a summary and pointers, never logs, diffs, prompts, or transcripts, and always requires live revalidation on resume.

## Compatibility and change control

V1 readers reject unknown schema versions. Additive changes require a new ratified contract version; removing or redefining a required field requires an explicit compatibility plan. Runtime migrations and hook activation are outside this freeze.

## Normative references

- Executable contract: `architecture/src/lib/lifecycle/contracts.ts`
- Contract tests: `architecture/src/lib/lifecycle/__tests__/lifecycle-contracts.test.ts`
- Host mapping: `CLAUDE_CODE_HOST_ADAPTER_V1.md`
- Pointer rules: `NOUS_ARTIFACT_POINTER_V1.md`
- Omni boundary: `OMNI_EXPERIMENT_CONTRACT_V1.md`
- MCP ledger: `docs/mcp/MCP_CAPABILITY_DISPOSITION_LEDGER.md`
