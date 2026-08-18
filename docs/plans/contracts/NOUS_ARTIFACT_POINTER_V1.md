# Nous Artifact Pointer Contract V1

**Schema version:** `1`
**Status:** Frozen for MVP implementation
**Scope:** Hermes/Nous artifact identity, evidence pointer URIs, and lifecycle states

## Purpose

Defines how Nous references durable evidence, the URI schemes that bind lifecycle records to filesystem artifacts, and the lifecycle states that artifacts move through. Artifacts live in the Nous workspace (`projects/<slug>/nous-workspace/` and `projects/<slug>/runtime/evidence/`); pointers are what lifecycle contracts, memory checkpoints, and MCP tools resolve.

## Artifact URI schemes

### Nous pointer (`nous://`)

Reference to an artifact within the Nous workspace.

```
nous://<project-slug>/<artifact-class>/<path>
```

| Fragment | Value | Example |
|---|---|---|
| `project-slug` | Registered project identifier | `sample-project`, `workspace-a` |
| `artifact-class` | `plan`, `report`, `evidence`, `brief`, `probe`, `output` | `evidence` |
| `path` | Relative path under the class directory | `lifecycle-mvp/p0-contracts/review.md` |

Example: `nous://hermes/evidence/lifecycle-mvp/p0-contracts/review.md`

### Case pointer (`case://`)

Reference to a Composer/parallel-composer case result.

```
case://<case-id>/<result-class>
```

| Fragment | Value |
|---|---|
| `case-id` | Composer case ID |
| `result-class` | `verdict`, `artifacts`, `summary`, `raw` |

Example: `case://R004/verdict`

### Artifact pointer (`artifact://`)

Reference to a registered artifact by its lifecycle-registry ID.

```
artifact://<artifact-id>
```

Example: `artifact://artif_01ABC123`

### Git pointer (`git://`)

Reference to a repository commit revision.

```
git://<revision>
```

Example: `git://a1b2c3d4e5f6`

### Omni rewind pointer (`omni-rewind://`)

Ephemeral reference to temporary Omni raw output.

```
omni-rewind://<run-id>/<sequence>
```

Example: `omni-rewind://run-1/0`

## EvidencePointer fields (from executable contract)

Per `architecture/src/lib/lifecycle/contracts.ts`:

```typescript
type EvidencePointer = {
  uri: string;
  trust: 'artifact' | 'evidence' | 'continuity' | 'structure' | 'ephemeral';
  freshness: 'current' | 'stale_risk' | 'stale' | 'missing';
  durable: boolean;
  maySupportCurrentState: boolean;
};
```

Contract rules:

- `omni-rewind://` pointers must have `durable: false`
- `continuity`, `structure`, or `ephemeral` trust cannot have `maySupportCurrentState: true`

## Artifact lifecycle states

```
generated → promoted → released → archived → expired
      ↓
    stale (from any state when source changes)
```

- `generated`: Raw agent/worker output. Expires per intermediate-artifact policy.
- `promoted`: Flagged as meaningful. May still be intermediate.
- `released`: Reviewed, satisfies ≥1 acceptance gate. Pointed to by verified evidence refs.
- `archived`: Out of active workspace, preserved for audit.
- `expired`: Eligible for deletion per retention policy.
- `stale`: Underlying source/dependency changed. Resolves but does not support live claims.

## Agent writing rules

### Where to write

```
projects/<slug>/
  nous-workspace/          -- plans, achieved/, WORKSPACE.md
  runtime/evidence/
    composer/              -- raw/aggregated composer results
    executor/              -- executor output
    tool-outputs/          -- bounded tool captures
    context-snapshots/     -- frozen composer packs
    omni-rewind-pointers/  -- temporary rewind handles
```

### What not to write

- Full conversation transcripts (chat dumps)
- Source graph copies (Graphify owns structure, not Nous)
- Binary blobs or databases
- External dependency artifacts (pointer + digest only)

## Evidence resolution

1. Parse URI scheme from pointer
2. Locate artifact (filesystem for `nous://`, Composer store for `case://`, registry for `artifact://`, Git for `git://`)
3. Compute current content digest
4. Compare against stored digest at verification time
5. Match + freshness within policy: resolve as valid
6. Mismatch or stale: set `maySupportCurrentState: false`

## Normative references

- Executable pointer contract: `architecture/src/lib/lifecycle/contracts.ts` (`EvidencePointer`, `validatePointer`)
- Lifecycle contract: `HERMES_LIFECYCLE_CONTRACT_V1.md`
- Claude adapter: `CLAUDE_CODE_HOST_ADAPTER_V1.md`
- URI resolution code: `architecture/src/lib/persistence/artifact-lifecycle.ts` (Task 2)
- Workspace structure: `AGENTS.md` section 15
