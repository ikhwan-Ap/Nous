# Hermes Artifact Lifecycle Promotion Plan

Status: partially achieved
Created: 2026-06-25
Owner: PM
Scope: Hermes build artifacts, runtime artifacts, executor/advisor artifacts, release archives

## Goal

Stop artifact buildup while keeping useful release/debug/evidence material.

Hermes should not treat every generated file as source. Generated outputs move through a lifecycle:

```text
generated -> retained -> promoted -> released/archived -> expired/dropped
```

## Definitions

### Source

Files humans maintain and review.

Examples:

- `src/`
- `architecture/scripts/`
- `docs/`
- `package.json`
- config templates

Policy:

- tracked in git
- reviewed in PR/commit
- never auto-expired

### Generated Artifact

Files produced by tools/builds/runs.

Examples:

- `dist/`
- `.vite/`
- coverage reports
- test reports
- executor/advisor raw outputs
- temporary logs

Policy:

- not tracked in git by default
- stored temporarily when useful
- auto-expired unless promoted

### Promoted Artifact

Generated output accepted as useful evidence or release material.

Examples:

- approved advisor result summary
- release `dist.zip`
- migration bundle
- security report attached to a milestone

Policy:

- must have metadata
- must reference source commit/tag
- can be stored in docs, GitHub Release, registry, or external object storage depending on type

## Lifecycle States

### 1. Generated

Created by local build, CI, Hermes advisor, executor_pool, scanner, or test run.

Rules:

- Goes to ignored path by default.
- No direct git add.
- If sensitive, redact before any upload.

Default paths:

```text
dist/
.vite/
tmp/
Hermes/evidence/
Hermes/tmp/
.hermes/runs/
coverage/
test-results/
```

### 2. Retained

Kept temporarily for debugging, review, or handoff.

Storage:

- GitHub Actions artifact
- local ignored folder

Retention:

- PR/debug: 7 days
- main branch build: 14 days
- pre-release candidate: 30 days

### 3. Promoted

PM or automation marks artifact as valuable.

Promotion criteria:

- cannot be trivially regenerated, or
- needed for audit trail, or
- tied to a release/milestone, or
- contains summarized evidence, not raw noise

Required metadata:

```json
{
  "artifactId": "string",
  "type": "build|release|advisor|executor|test|security|migration",
  "sourceCommit": "git-sha",
  "sourceBranch": "string",
  "createdAt": "iso-date",
  "generatedBy": "workflow|local|hermes-v2|executor_pool",
  "buildCommand": "string",
  "digest": "sha256",
  "retention": "ephemeral|release|audit",
  "approvedBy": "PM|automation",
  "notes": "string"
}
```

### 4. Released / Archived

Long-lived artifact.

Storage choices:

- GitHub Release asset for versioned release outputs
- npm/GHCR package if installable/deployable
- docs/evidence summary for human-readable governance evidence
- object storage for large internal archives

Rules:

- Release artifacts must be tied to a git tag.
- Runtime raw logs should not become release assets.
- Evidence should be summarized before docs promotion.

### 5. Expired / Dropped

Deleted because it is redundant/noisy/regenerable.

Drop criteria:

- can be rebuilt from source
- only useful during old debug session
- duplicate of release artifact
- contains stale hashed bundle
- contains raw logs without audit value
- exceeds retention window

## Decision Matrix

| Artifact | Git | Actions Artifact | Release Asset | External Storage | Drop |
|---|---:|---:|---:|---:|---:|
| `dist/` Vite build | No | Yes | Only tagged release | Optional | Yes |
| test report | No | Yes | No | Optional | Yes |
| coverage | No | Yes | No | Optional | Yes |
| advisor raw run | No | Yes/local ignored | No | Optional | Yes |
| advisor summary evidence | Yes, if curated | Optional | No | Optional | No |
| migration bundle | No | Yes | Yes | Optional | No |
| Docker image | No | No | No | GHCR | No |
| package tarball | No | Optional | Yes/npm | Optional | No |

## Hermes Policy

### Git-Tracked

Keep:

```text
src/
architecture/scripts/
docs/
package.json
package-lock.json
vite.config.ts
tsconfig.json
runtime-config templates
```

### Git-Ignored

Ignore:

```text
dist/
.vite/
coverage/
test-results/
tmp/
Hermes/evidence/
Hermes/tmp/
.hermes/runs/
```

### CI Artifacts

Upload:

```text
hermes-dist-${sha}              retention 14d
hermes-test-report-${sha}       retention 7d
hermes-coverage-${sha}          retention 7d
hermes-advisor-debug-${sha}     retention 7d
```

### Release Artifacts

Attach to GitHub Release:

```text
hermes-vX.Y.Z-dist.zip
hermes-vX.Y.Z-migration-bundle.zip
hermes-vX.Y.Z-artifact-manifest.json
```

## Minimal Implementation Plan

### Phase 1: Stop Local Noise

Status: partially achieved.

- Add `dist/`, `.vite/`, `coverage/`, `test-results/` to `.gitignore`.
- Untrack existing `dist` with `git rm -r --cached dist`.
- Keep local `npm run build` behavior unchanged.

Achieved:

- `.cline/` ignored in Hermes repo.
- report image artifacts removed from SmartPOS report folders during cleanup.

Remaining:

- confirm/update Hermes `.gitignore` for all generated artifact paths.
- untrack any already-tracked generated outputs if present.

### Phase 2: CI Retention

Status: not started.

- Add `.github/workflows/hermes-artifacts.yml`.
- Run install, typecheck, test, build.
- Upload `dist` as artifact with 14-day retention.
- Upload test/coverage reports with 7-day retention if present.

### Phase 3: Promotion

Status: not started.

- Add script `scripts/artifact-manifest.ts` or simple Node script.
- Generate SHA256 digest for promoted files.
- Emit `artifact-manifest.json`.
- Require PM approval/tag for release archive.

### Phase 4: Release

Status: not started.

- On tag `v*`, build `dist`, zip it, generate manifest.
- Attach zip + manifest to GitHub Release.
- Optional: add GitHub artifact attestation later.

### Phase 5: Hermes Runtime Integration

Status: partially achieved.

- Advisor/executor raw artifacts stay ignored.
- Curated summaries can be promoted to docs/evidence.
- Add `retention` metadata to advisor/executor results.
- Add cleanup command for expired local runtime artifacts.

Achieved:

- executor pool generated artifacts now register DB lifecycle state `generated`.

Remaining:

- add digest metadata.
- add retention windows and cleanup command.
- add promotion/expiration events.
- add curated summary promotion path for executor/advisor outputs.

## Future Hardening

- GitHub artifact attestations for release bundles.
- SLSA-style provenance for release builds.
- SBOM for release artifacts.
- GHCR if Hermes runtime becomes containerized.
- Object storage if artifacts exceed GitHub retention needs.

## Recommended First Commit

Do only:

- add this plan
- update `.gitignore`
- untrack `dist`

Do not implement CI/release automation in the same commit.
