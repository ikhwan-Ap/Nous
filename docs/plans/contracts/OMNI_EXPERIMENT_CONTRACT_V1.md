# Omni Experiment Contract V1

**Schema version:** `1`
**Status:** Frozen for MVP implementation
**Scope:** Bounded token-saving adapter for Omni v0.7.4 in Hermes MVP
**Posture:** Omni is a leaf adapter, not an orchestrator, graph, or memory authority

## Purpose

Defines the narrow, measurable experiment that integrates Omni (`fajarhide/omni` v0.7.4) as a bounded subprocess token-saver for approved noisy command classes. This contract locks storage decisions, allowed ownership, safety metrics, and the pass/fail gate.

## Storage decision (locked)

### PostgreSQL does not replace Omni SQLite

Audited upstream Omni v0.7.4:
- Statically bundles `rusqlite`
- Owns/migrates its schema on every `open()`
- Exposes only `OMNI_HOME` and `OMNI_DB_PATH` environment overrides
- Has no PostgreSQL backend or storage adapter

Replacing it requires a permanent fork and moves plaintext raw command output into the backed-up authority store. Not approved in V1.

### Approved V1 storage architecture

```
Omni (subprocess, isolated SQLite, per-experiment temp dir)
  ↓ raw stdout/stderr captured
Hermes Worker (redaction, digest, signal check, distill)
  ↓ validated metadata only
PostgreSQL (runId, digest, exit, metrics, distilled output, pointer)
  ↓ optional, policy-gated
Temporary Omni rewind pointer (deleted after gate)
```

### Retention rules

- Default: After comparison/gate completion, delete raw output and temporary `omni.db`
- Preserve: Digest, metrics, distilled output, and redacted excerpts for failures or signal-loss investigation
- No full raw retention without separate encrypted-evidence design (not part of MVP)

## Forbidden ownership

Omni must not:

1. Replace Graphify (Omni graph stays internal; Hermes uses Graphify for source structure)
2. Become Nous/Hermes durable memory authority
3. Gate Composer control flow via loop/recommendation
4. Expose its MCP server wholesale into Hermes public MCP surface
5. Mutate Claude Code/Hermes configuration via installers without explicit authorization
6. Act as a security redaction boundary (Hermes redacts)

## Allowed V1 role

Approved command class (fixed by executable contract: `test_runner_output`) → raw stdout/stderr → Omni distillation → concise signal → raw digest/pointer → Hermes metrics.

## OmniExperimentRecord (from executable contract)

Per `architecture/src/lib/lifecycle/contracts.ts`:

```typescript
type OmniExperimentRecord = {
  schemaVersion: '1';
  runId: string;
  commandClass: 'test_runner_output';  // fixed for MVP
  commandDigest: string;
  rawDigest: string;
  exitCode: number;
  terminalState: 'succeeded' | 'failed' | 'killed' | 'timeout' | 'oom';
  bytesBefore: number;
  bytesAfter: number;
  tokensBeforeEstimate: number;
  tokensAfterEstimate: number;
  latencyMs: number;
  signalPreserved: boolean;
  storage: 'ephemeral_sqlite';
  durablePersistence: 'validated_postgres_metadata';
  rawRetention: 'delete_after_gate';
  rewindPointer: EvidencePointer | null;
};
```

Hybrid storage strings are fixed for MVP: `ephemeral_sqlite`, `validated_postgres_metadata`, `delete_after_gate`.

## Experiment metrics

Over representative real runs (target ~20), collect:

### Reduction metrics

- Input bytes, output bytes, reduction ratio
- Estimated input tokens, output tokens, token reduction

### Safety metrics (pass criteria)

- Exit status preserved (identical to raw)
- Terminal state preserved
- Errors, warnings, test failures preserved
- Security signals preserved (killed/OOM/SIGSEGV)

### Operational metrics

- Added latency < 20% of raw command time or < 500ms absolute
- Omni failure rate < 5% over sample
- Rewind resolution rate 100%

### Pass gate

Experiment passes V1 only when:

1. Token reduction > 20% over sample mean
2. Zero required signal loss
3. Exit status/terminal state identical in 100% of runs
4. Rewind pointers resolve in 100% of cases
5. Omni failure still leaves raw recovery path
6. Zero new public MCP tools added

## Isolation requirements

1. Pin Omni v0.7.4 by tag + checksum; record Apache-2.0 provenance
2. Override `OMNI_HOME` and `OMNI_DB_PATH` to Hermes-owned temporary directory per experiment
3. Prove isolation: real `~/.omni`, `%APPDATA%`, Claude Code settings, MCP config remain byte-identical
4. Delete temp directory after gate

## Raw output handling

1. Capture raw stdout/stderr in bounded worker before Omni sees it
2. Preserve real command exit/terminal state independently of Omni
3. Run Hermes security redaction before any durable crossing
4. Calculate digest of redacted raw output
5. Omni distills; Hermes compares signals
6. Temporary Omni rewind handle retained only for immediate recovery

## Worker integration

- Subprocess adapter: `architecture/src/lib/integrations/omni.ts`
- Injectable runner pattern (reuse from `external-worker.ts`)
- Fixture/evaluation runner: `architecture/src/cli/`
- Local reports/redacted artifacts: `projects/hermes/runtime/evidence/lifecycle-mvp/omni/`
- Reuse: `architecture/src/lib/security/redaction.ts`

Do not run `omni init`, trust project-local Omni signals without validation, access shared `~/.omni`, or import Omni MCP tools.

## Normative references

- Executable contract: `architecture/src/lib/lifecycle/contracts.ts` (`OmniExperimentRecord`, `validateOmniExperimentRecord`)
- Storage authority: `HERMES_LIFECYCLE_CONTRACT_V1.md`
- Artifact pointers: `NOUS_ARTIFACT_POINTER_V1.md` (rewind pointer schema)
- Master plan Task 7: approved operator-owned Nous stable-MVP master plan (outside Git)
- Upstream Omni: `https://github.com/fajarhide/omni` (audit v0.7.4 before pinning)
