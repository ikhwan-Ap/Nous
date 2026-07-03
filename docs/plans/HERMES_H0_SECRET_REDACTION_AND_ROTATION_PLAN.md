# Hermes H0 Secret Redaction And Rotation Plan

Status: PARTIAL — H0A/H0B local audit passed; H0C remains open due suspected historical push/share
Created: 2026-06-25
Owner: PM
Scope: tracked secret audit, redaction evidence, token rotation decision, post-rotation smoke checks

## Summary

This plan is split out from `docs/plans/partial/HERMES_CONFIG_DEHARDENING_AND_ROUTE_SPLIT_PLAN.md`.

Reason: secret rotation can break running LLM integrations if done blindly. Hermes must not automatically replace or rotate active `sk-*`/LLM provider keys. PM controls any real credential change.

## Current Evidence

- `scripts/security-audit.ts` delegates to `architecture/src/cli/security-audit.ts`.
- `architecture/src/cli/security-audit.ts` uses a tightened OpenAI-style key pattern: `sk-[A-Za-z0-9]{20,}`.
- `.env` is intentionally ignored and may contain active local secrets. Do not commit it.
- 2026-07-03: `npm run security:audit` exits 0 with `high=0`, `medium=0`, `low=1` (`BACKUP_DIR_MISSING`).
- 2026-07-03: repo grep for tracked literal `sk-[A-Za-z0-9]{20,}` returned no file hits after test fixture redaction.
- H0 closure still needs PM decision on token rotation/defer.

## Batch H0A — Local Tracked Secret Audit — DONE 2026-07-03

Priority: P0. Risk: low.

Tasks:

- Run `npm run security:audit` locally.
- Confirm `summary.high === 0`.
- Confirm any findings are low/medium operational items, not tracked active secrets.
- Do not print secret values in reports.

Acceptance:

- `npm run security:audit` exits 0.
- No high-severity tracked secret findings.
- Audit output is summarized without exposing secret values.

## Batch H0B — Redaction Evidence — DONE 2026-07-03

Priority: P0. Risk: medium.

Tasks:

- Verify `audit/ledger.jsonl` does not contain active raw provider keys.
- If historical key-like text exists, redact value only, not the audit event itself.
- Replace docs/examples with placeholders such as `<API_KEY>` or `sk-hermes-local-example`.

Acceptance:

- Working tree has no tracked active `sk-[A-Za-z0-9]{20,}` values outside allowlisted placeholders.
- Redaction does not delete audit history.

## Batch H0C — PM Token Rotation Decision — OPEN

Priority: P0 if any real key was pushed/shared. Risk: high.

PM note 2026-07-03:

- PM suspects some tokens may have been pushed/shared historically.
- Decision: keep H0C open for manual provider-side rotation decision.
- No repo deletion, git history rewrite, `.env` edit, or automatic token rotation is approved in this step.

PM decision required:

- If a real key was ever pushed to GitHub, shared in chat, or stored in remote history: rotate it in the provider dashboard.
- If evidence shows no real key left the local ignored `.env`/local config: PM may defer rotation.

Non-automatic rule:

- Assistant must not rotate, replace, or invalidate active LLM keys automatically.
- Assistant must not edit `.env` or local provider config unless PM gives exact replacement values and approval.

## Batch H0D — Post-Rotation Smoke

Priority: P0 after any manual rotation. Risk: medium.

Tasks:

- Run a minimal LLM connectivity smoke after PM updates keys.
- Confirm Hermes/Nous still reaches configured LLM providers.
- If smoke fails, stop and ask PM; do not guess new keys.

Acceptance:

- LLM smoke passes after rotation, or rotation is explicitly deferred by PM.

## Non-Goals

- No git history rewrite without explicit PM approval.
- No automatic token rotation.
- No direct `.env` mutation by default.
- No disclosure of real secret values in logs, docs, or chat.
