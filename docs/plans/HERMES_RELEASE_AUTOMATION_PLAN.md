# Hermes Release Automation Plan

Status: PARTIAL — E1 local manifest generator implemented; E2/E3 remain manual/deferred
Created: 2026-06-25
Owner: PM
Scope: release manifest, GitHub Release assets, optional attestation/SBOM for promoted Hermes artifacts

## Summary

Runtime persistence/artifact lifecycle is closed in `docs/plans/achieved/HERMES_V2_PERSISTENCE_ARTIFACT_FLOW_GAP_PLAN.md`.

This plan tracks the separate release automation lane. It must not block local Hermes runtime governance.

## Goals

- Generate a release artifact manifest for curated release bundles.
- Attach release bundles only during explicit tag/release flow.
- Keep runtime raw logs, worker scratch output, and uncurated payloads out of release assets.
- Preserve digest/provenance metadata for promoted bundles.

## Batch E1 — Local Release Manifest — DONE 2026-07-03

Priority: medium. Risk: low.

Tasks:

- Add a local manifest generator script.
- Include file path, size, SHA256 digest, git commit, git tag if available, generated timestamp.
- Add npm script such as `artifact:release:manifest`.
- Keep output local/generated and ignored unless explicitly promoted.

Acceptance:

- Manifest generation works without GitHub credentials.
- Manifest excludes runtime raw logs and patch backups by default.
- Typecheck/build still pass.

Evidence 2026-07-03:

- Added `scripts/release-manifest.ts`.
- Added npm script `artifact:release:manifest`.
- Command writes ignored `.hermes/release-manifest.json` with path, size, SHA256, commit, optional tag, generated timestamp.
- `npm run artifact:release:manifest` passed locally.
- `npm run typecheck` passed.

## Batch E2 — Manual GitHub Release Attach

Priority: low. Risk: medium.

Tasks:

- Document manual release flow using `gh release upload` or GitHub UI.
- Require PM-created tag/release.
- Attach only curated bundle + manifest.

Acceptance:

- Release asset is tied to a git tag.
- No automatic upload happens from local runtime commands.

## Batch E3 — GitHub Actions Automation

Priority: deferred. Risk: medium-high.

Tasks:

- Add release workflow triggered only by `v*` tag or published release.
- Build, generate manifest, upload curated assets.
- Add optional attestation/SBOM later.

Acceptance:

- Workflow cannot run on normal branch push.
- Token permissions are minimal.
- Raw runtime artifacts are excluded.

## Non-Goals

- No automatic release from Hermes runtime.
- No upload of advisor/executor raw payloads.
- No credential rotation or git history rewrite.
