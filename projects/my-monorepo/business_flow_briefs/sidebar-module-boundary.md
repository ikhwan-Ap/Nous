# Sidebar / Module Boundary Brief

## Status

```txt
processed_reference_candidate
```

## Verdict Rules

```txt
Read-only sidebar/module explanation: allowed_read_only
Sidebar audit plan: allowed_planning_only
Changing permission/module boundary: needs_pm_review
```

## Current Understanding

```txt
Sidebar visibility is UX, not security.
Every page/module should align L1 sidebar registry, L2 page guard, L3 API guard, and L4 data filter.
Platform modules and owner/tenant modules must stay separated unless support-mode rules apply.
```

## Citations

```txt
final_decision/STRICT_MODULE_CONTEXT_PERMISSION_UI_BOUNDARY.md
final_decision/PLATFORM_MODULE_BOUNDARY_CONTRACT.md
final_agent/project/state/PERMISSION_MATRIX.md
md_validation/clean_summaries/rbac-security-clean-summary.md
```

## Hard Blocks

```txt
- no sidebar visibility treated as backend security
- no module boundary change without PM
- no support-mode bypass
- no permission/data-scope mismatch accepted as final
```
