---
name: code-quality-audit
description: Audit TypeScript/JavaScript module quality. Check file size, function length, type safety, error handling, modularity, test coverage hints. Use when PM asks to review code structure, find god files, or assess maintainability.
applyTo:
  - hermes
  - typescript
  - javascript
risk: low
---

# Code Quality Audit Skill

## When to Use

- PM asks "is this code clean?" / "gimana kualitas code ini?"
- Review a module / folder for maintainability
- Find god files / complexity hotspots
- Pre-refactor assessment

## Checklist (Run These)

### 1. TypeScript Typecheck
```bash
npx tsc --noEmit
```
- Clean = good baseline
- Errors = must fix first

### 2. File Size Scan
```powershell
Get-ChildItem -Path "lib" -Filter "*.ts" | ForEach-Object { 
  $lines = (Get-Content $_.FullName | Measure-Object -Line).Lines
  [PSCustomObject]@{ File = $_.Name; Lines = $lines }
} | Sort-Object Lines -Descending | Select-Object -First 20
```
- > 500 lines = review candidate
- > 1000 lines = god file, split recommended

### 3. Long Function Detection
```bash
# Look for functions > 50 lines
grep -n "^export function\|^function\|^async function" <file> 
# Then check distance to closing brace
```

### 4. Test Coverage Check
```bash
# Check if __tests__ folder exists
ls lib/__tests__/ 2>/dev/null || echo "No tests folder"
```

## Quality Signals

### Good Signs ✅
- Explicit types (no `any` abuse)
- `deps` object pattern (dependency injection)
- Pure functions (input → output, no side effects)
- Consistent error handling (`try/catch` in async)
- Domain separation (one file = one concern)
- Connection pooling for DB

### Bad Signs ⚠️
- God files (> 1000 lines, multiple unrelated concerns)
- Magic strings/numbers without constants
- Nested callbacks > 3 levels
- `any` type overuse
- Global mutable state
- Mixed sync/async without clear boundary
- No error handling in async functions

## Report Format

When reporting, use this structure:

```markdown
## Code Quality Audit: [module/folder]

| Metric | Result |
|--------|--------|
| Typecheck | PASS/FAIL |
| Largest file | X lines |
| Files > 500 lines | N |
| God files | N |
| Tests exist | YES/NO |
| Overall score | X/10 |

### Good Patterns Found
- ...

### Problems Found
- P1: ...
- P2: ...

### Recommended Actions
1. ...
2. ...
```

## Scoring Guide

| Score | Meaning |
|-------|---------|
| 9-10 | Production-ready, well-maintained |
| 7-8 | Functional, minor issues |
| 5-6 | Works but needs refactor |
| 3-4 | Technical debt high |
| 1-2 | Needs rewrite |

## Integration with Hermes

This skill is read-only. It does NOT:
- Modify code
- Run tests
- Execute anything dangerous

It DOES:
- Read files
- Run type checker
- Count lines
- Report findings

PM gate: not required (read-only analysis).
