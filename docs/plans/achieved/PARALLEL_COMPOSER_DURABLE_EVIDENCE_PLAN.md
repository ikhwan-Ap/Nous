# Parallel Composer Durable Evidence Plan

Status: ACHIEVED FOR MVP
Date: 2026-06-17
Scope: Hermes v2 / Composer runtime

## Problem

`parallel_composer_chain` currently returns role results and aggregate verdict through MCP response, but the parallel case is not guaranteed to be durable in Hermes v2 evidence flow.

Observed gap:

```txt
parallel_composer_chain
  -> PAR-* ephemeral case id
  -> run roles
  -> aggregate result
  -> return JSON to caller
  -> context can disappear
```

Expected flow:

```txt
input
  -> chunk / packet
  -> role workers
  -> role artifacts
  -> aggregate / judge artifact
  -> evidence promotion
  -> Postgre / Hermes v2 memory
  -> recall/search in later sessions
```

MCP is tool boundary, not long-term data store. Valuable composer output must become artifact/evidence.

## Fix Target

Minimal durable fix:

1. `parallel_composer_chain` creates case via `ArtifactRegistry.createCase()`.
2. Parallel workers receive that real case id.
3. Complete role outputs continue to register artifacts.
4. Failed/timeout/parse-error roles also become artifacts, so failure evidence is not lost.
5. Aggregate/judge output is registered as a `judge` artifact, separate from worker roles.
6. Returned `caseId` can be passed to `promote_to_evidence(caseId)`.
7. `promote_to_evidence` keeps existing behavior:
   - copies artifacts to `Hermes/.registry/<case>/evidence/`
   - calls `storePromotedEvidenceKnowledge()` when `HERMES_DATABASE_URL` exists
   - inserts/supersedes Postgre memory rows

## Non-goals

- No new Postgre schema in MVP.
- No raw markdown canonical import.
- No SmartPOS source changes.
- No Graphify schema design in this pass.

## Validation

Required checks:

1. TypeScript typecheck passes.
2. Focused smoke can create a parallel case artifact without real LLM dependency if possible.
3. Artifact registry has manifest and aggregate artifact.
4. `promote_to_evidence(caseId)` remains compatible.

## Remaining Future Work

2026-06-25 reconciliation:

Achieved:

- parallel composer creates durable artifacts/cases.
- aggregate/judge artifact support exists.
- evidence promotion path remains available through `promote_to_evidence`.
- focused tests cover durable parallel artifacts and promotion.

Remaining future work remains the formal PostgreSQL composer schema below.

Proper v2 schema later:

```txt
composer_cases
composer_role_runs
composer_artifacts
composer_evidence
```

For now, file registry + existing Postgre memory promotion is enough.
