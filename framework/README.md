# Framework

External framework compatibility adapters and workflow templates.

## Status: SANDBOX

This folder contains experimental adapters — not production code.

## Contents

### `compat/bmad/`

BMAD (Bulk Markdown Analysis/Discovery) compatibility layer. Maps BMAD multi-agent workflow patterns into Hermes governance.

| File | Purpose |
|---|---|
| `BMAD_COMPAT_DECISION.md` | Adoption rules: Hermes governance always wins |
| `BMAD_ROLE_MAPPING.md` | BMAD → Hermes role mapping |
| `BMAD_HANDOFF_MINIMAL.md` | Minimal handoff template |
| `BMAD_REVIEW_GATE_ADAPTER.md` | Review gate adapter |
| `BMAD_SMOKE_TEST.md` | Smoke test scenario (T-999 dummy) |
| `bmad-verification.cjs` | Verification script |
| `bmad_verification_report.json` | Verification results |
| `handoff_a*.md` | Sample handoff artifacts |

## Rules

- Hermes governance always wins over external frameworks
- Adapters are sandbox/template only — not runtime dependencies
- No external framework can modify core governance docs
