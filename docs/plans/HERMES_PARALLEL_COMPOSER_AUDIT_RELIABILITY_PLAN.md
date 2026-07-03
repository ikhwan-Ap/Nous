# Hermes Parallel Composer Audit Reliability Plan

Status: PLANNED / PRODUCTION-GRADE FIRST
Owner: PM + opencode
Date: 2026-07-03
Depends on: `docs/plans/HERMES_RUNTIME_PROJECT_SCOPE_GRAPHIFY_PLAN.md` Phase 7

## 0. Purpose

Fix `parallel_composer_chain` audit modes before the multi-project runtime boundary migration, so Hermes can produce reliable per-file/folder evidence and we do not repeat manual audits after each implementation slice.

Target behavior:

```txt
PM asks for file/folder audit
-> Hermes deterministically resolves target files
-> each role reviews the exact evidence
-> response includes per-file findings with evidence excerpts
-> artifacts persist under projects/<slug>/runtime/*
-> long scans do not fail with MCP timeout
```

## 1. Confirmed gaps

Observed in live review:

```txt
batch_audit explicit target/folder review -> filesMatched=0
file_review with 11 explicit files -> MCP timeout at 120s
file_review with 1 file -> completes but response omits findings/summaries
team_review -> completes but summaries are truncated/partial; not enough as source of truth
```

Source evidence:

| Area | Evidence | Gap |
|---|---|---|
| Glob pattern matching | `architecture/src/lib/search/file-scanner.ts:21-30` | `*.ts` style patterns are treated as substring, so `*.ts` does not match `foo.ts`. |
| Batch audit requires patterns | `architecture/src/lib/analysis/project-forensics.ts:231-235` | Explicit file/folder scopes can be filtered to zero by bad/over-strict patterns. |
| Batch audit handler ignores `targets` | `architecture/src/mcp/tool-handlers.ts:1122-1149` | `batch_audit` only forwards `includePaths`; user-supplied `targets` do not define scan scope. |
| File review reads target correctly | `architecture/src/lib/tools/task-swarm.ts:241-249` | Core can scan target files, but output is later stripped. |
| File review response strips findings | `architecture/src/mcp/tool-handlers.ts:1250-1264` | MCP response returns role metadata only; no `findings`, `summary`, `parseError`, `judge.synthesis`, or evidence. |
| Task-swarm artifact path | `architecture/src/lib/tools/task-swarm.ts:435-442` | Persists to `.hermes/task-swarm`, not canonical `projects/<slug>/runtime/evidence/composer/*`. |
| Timeout behavior | `architecture/src/lib/tools/task-swarm.ts:117-130`, `tool-handlers.ts:1195-1274` | Per-role timeout exists, but whole MCP call can still exceed client/request budget. |

## 2. Production requirements

### R1 — Deterministic scan contract

Every audit response must report:

```txt
cwd
requested targets/includePaths/patterns/extensions/excludes
normalized scan scope
filesMatched
filesRead
filesSkipped[] with reason
truncation limits
```

If `filesMatched=0`, result must be `needs_review`, not `pass`.

### R2 — Correct path + glob semantics

Supported input forms:

```txt
targets: explicit files/folders for file_review or batch_audit
includePaths: folder scope for batch_audit
patterns: optional glob/name/content scope, not mandatory for explicit file targets
includeExtensions: extension allowlist
excludePaths: deterministic exclusions
```

Pattern rules:

```txt
*.ts          -> extension/name glob
**/*.svelte   -> path glob
foo           -> basename/path substring
src/foo.ts    -> exact normalized path
```

No external dependency unless already installed. If no existing glob library, implement minimal glob-to-regex for `*`, `**`, `?`, exact path, basename substring.

### R3 — Structured finding contract

Each role must return or be normalized to:

```json
{
  "target": "architecture/src/lib/integrations/graphify.ts",
  "role": "audit",
  "status": "ok",
  "model": "provider/model",
  "findings": [
    {
      "id": "AUD-001",
      "severity": "high",
      "category": "boundary_violation",
      "title": "Graphify writes to target app root",
      "evidence": {
        "file": "architecture/src/lib/integrations/graphify.ts",
        "lineStart": 475,
        "lineEnd": 481,
        "excerpt": "const outDir = join(resolvedProjectPath, '.graphify')"
      },
      "impact": "Target apps are mutated; Hermes is not central runtime owner.",
      "recommendation": "Write Graphify output to projects/<slug>/runtime/graphify.",
      "confidence": 90,
      "autoFixSafe": false
    }
  ],
  "coverage": {
    "filesSeen": ["..."],
    "charsRead": 12000,
    "truncated": false
  }
}
```

Non-JSON role output may be parsed as fallback, but must be marked:

```txt
parseStatus=heuristic
sourceStatus=unverified
confidence<=60
```

### R4 — Response must include findings

MCP `parallel_composer_chain(mode=file_review)` response must include per task:

```txt
target
verdict
confidence
judge.synthesis
judge.conflicts
judge.blockers
roles[].summary
roles[].findings
roles[].parseError
roles[].model metadata
```

Cap response size safely, but never drop all findings. If too large:

```txt
findingsPreview: first N findings
artifactPath: full result
truncated: true
```

### R5 — Long-run orchestration

Heavy modes must not depend on one synchronous MCP call completing all LLM work.

Plan:

```txt
small scan <= threshold -> synchronous response
large scan > threshold -> dispatch job + return jobId/artifact path/status endpoint
```

Threshold inputs:

```txt
estimated role calls = filesMatched * roles.length
estimated context chars = filesMatched * maxFileChars
requested timeoutMs
```

Acceptance: 11-file review must not hit MCP timeout; either completes or returns a pollable job with partial artifact.

### R6 — Canonical artifact storage

All audit artifacts go under Hermes runtime:

```txt
projects/<slug>/runtime/evidence/composer/file-review/<runId>.json
projects/<slug>/runtime/evidence/composer/batch-audit/<runId>.json
projects/<slug>/runtime/evidence/composer/.registry/<runId>.json
```

`.hermes/task-swarm` becomes legacy fallback only.

### R7 — Judge must not false-pass unknown coverage

Rules:

```txt
filesMatched=0 -> needs_review
all roles no content -> failed
parseError on all roles -> failed
no findings but full coverage + valid JSON -> pass allowed
truncated evidence with no findings -> needs_review unless role explicitly says coverage sufficient
role conflict -> needs_review + judge reason
```

### R8 — Executor pack only from confirmed findings

Executor packs must only include files from confirmed/high-confidence findings, not every scanned file by default.

```txt
allowedFiles = confirmed finding files
not all scanned files
```

For validation-only executor, scanned files may be allowed only when PM explicitly passes `allowedFiles`.

## 3. Implementation phases

### Phase A — Reproduction tests first

Add failing tests before code changes:

1. `file-scanner` matches `*.ts`, `**/*.svelte`, exact explicit files, folders.
2. `batch_audit` accepts explicit `targets` or maps them into include paths correctly.
3. `batch_audit` with existing explicit files returns `filesMatched > 0` even with extension globs.
4. `file_review` MCP response includes `roles[].findings`, `roles[].summary`, `judge.synthesis`.
5. `file_review` 11 files does not rely on one request if above threshold.
6. `filesMatched=0` returns `needs_review`, not pass.
7. Artifacts write to `projects/<slug>/runtime/evidence/composer/*`.

### Phase B — Scanner normalization layer

Create one shared scan resolver used by `composer_chain`, `batch_audit`, and `file_review`:

```txt
resolveScanScope(cwd, request) -> ScanScopeResult
```

Output:

```ts
type ScanScopeResult = {
  cwd: string;
  requested: {...};
  normalized: {...};
  files: string[];
  skipped: Array<{ path: string; reason: string }>;
  diagnostics: string[];
}
```

No mode should implement its own silent target filtering.

### Phase C — Batch audit input contract

Update `parallel_composer_chain(mode=batch_audit)`:

```txt
if targets provided -> use targets as primary scan scope
else use includePaths
patterns optional when targets are explicit files
patterns required only for broad folder/project scans
```

Return scan diagnostics even when zero files.

### Phase D — File review response contract

Update task-swarm and MCP handler to return detailed findings:

```txt
roles[].summary
roles[].findings
roles[].parseError
judge.synthesis
coverage
artifactPath/fullArtifactPath
```

Keep model metadata already present.

### Phase E — Timeout/job mode

Add bounded orchestration:

```txt
estimatedRoleCalls <= syncThreshold -> run sync
estimatedRoleCalls > syncThreshold -> persist queued/running job and return jobId
```

Reuse existing durable job/artifact patterns where possible. Do not create a second executor-like system unless required.

### Phase F — Runtime artifact migration

Move task-swarm artifacts from:

```txt
.hermes/task-swarm/<runId>.json
```

To:

```txt
projects/<slug>/runtime/evidence/composer/file-review/<runId>.json
```

Keep read-only compatibility for old artifacts.

### Phase G — Production verification

Run:

```txt
npm run typecheck
npm test -- architecture/src/lib/__tests__/task-swarm.test.ts
npm test -- architecture/src/lib/__tests__/batch-audit.test.ts
npm test -- architecture/src/lib/__tests__/file-scanner.test.ts
```

Then live smoke:

```txt
parallel_composer_chain(mode=batch_audit, targets=[existing files], patterns=["*.ts"], pmApproved=true)
parallel_composer_chain(mode=file_review, targets=[11 files], roles=["reviewer","audit"], pmApproved=true)
```

## 4. Acceptance criteria

- `batch_audit` explicit target scan returns `filesMatched > 0` for existing files.
- `*.ts` / `**/*.svelte` patterns work.
- `file_review` response includes actionable findings, summaries, parse status, and judge synthesis.
- 11-file review does not timeout synchronously; returns completion or `jobId`.
- Full result artifact is stored under `projects/<slug>/runtime/evidence/composer/*`.
- Zero-match scans fail closed with diagnostics.
- Executor pack is built from confirmed findings only.
- Existing team_review/execution behavior remains unchanged.

## 5. Non-goals

- No Graphify boundary migration in this plan.
- No target-app writes.
- No executor auto-apply.
- No new LLM provider routing architecture unless required for timeout/job mode.
- No legacy dashboard work.

## 6. Recommended order before multi-project boundary work

```txt
1. Phase A tests
2. Phase B scan resolver
3. Phase C batch_audit scope fix
4. Phase D file_review response fix
5. Phase G minimal verification
6. Then Hermes multi-project boundary Phase 1-6
7. Phase E/F if live 11-file smoke still exceeds request budget
```

This order gives useful audit output quickly but still keeps the production architecture path clear.
