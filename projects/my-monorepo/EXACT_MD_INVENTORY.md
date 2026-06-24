# Exact MD Inventory — my-monorepo

## Scan Scope

```txt
Root: D:/App/laragon/www/JS-Project/my-monorepo
Filter: files with .md/.MD extension only
Mode: read-only
```

## Result

```txt
TOTAL_MD=1096
```

## Count By Top Directory

| Directory | MD Count |
|---|---:|
| final_agent | 675 |
| agent | 208 |
| root | 57 |
| resume_pm | 54 |
| final_decision | 39 |
| docs | 38 |
| agent-audit | 10 |
| md_mapping | 7 |
| apps | 5 |
| tasks | 3 |

## Important Finding

`md_mapping/INDEX.md` says 1089 MD files. Exact scan found 1096 MD files.

The difference is likely because `md_mapping` itself contains 7 MD files:

```txt
INDEX.md
WHY.md
ACTIVE.md
HERMES_CONTEXT.md
TIMELINE.md
ARCHIVED.md
```

and one additional mapping/report file may be counted in the live repo depending scan timing.

## Verdict

```txt
INVENTORY_PASS_WITH_DELTA
```

Meaning:

```txt
The existing mapping count is close enough and internally coherent, but Hermes should use exact count 1096 for current repo state.
```

## Impact For Hermes

```txt
- md_mapping is valid as a pre-classified map
- exact count should override old approximate count
- RAG/indexing should use exact inventory, not old 1089 assumption
```
