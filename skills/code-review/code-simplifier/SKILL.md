---
name: code-simplifier
description: Find overly complex code and suggest simplifications — reduce nesting, extract helpers, flatten conditionals, remove dead code, consolidate duplicates. Use when reviewing maintainability or before refactor.
applyTo:
  - hermes
  - typescript
  - javascript
  - smartpos
risk: low
---

# Code Simplifier

## When to Use
- File feels "too long" or hard to read
- Nested conditionals > 3 levels deep
- Multiple similar blocks that could be one
- PM asks "can we simplify this?"

## What to Look For

### Critical (Unmaintainable)
```typescript
// 1. Deep nesting (> 3 levels)
if (a) {
  if (b) {
    if (c) {
      if (d) { ... } // ❌
    }
  }
}
// Fix: early returns
if (!a) return;
if (!b) return;
if (!c) return;
if (!d) return;
// ... flat code

// 2. God function (> 100 lines)
export async function orchestrate(deps) {
  // ... 200 lines of everything ...
} // ❌
// Fix: extract stages into named functions

// 3. Copy-paste code (> 5 lines duplicated)
// If you see nearly identical blocks: extract helper
```

### Warning
```typescript
// 4. Boolean parameters changing behavior
function fetch(url: string, useCache: boolean, retryOnFail: boolean) // ⚠️
// Fix: options object { cache?: boolean; retry?: boolean }

// 5. Long ternary chains
const x = a ? b : c ? d : e ? f : g; // ⚠️
// Fix: if/else or lookup table

// 6. Unnecessary intermediate variables
const result = await db.query(sql);
const rows = result.rows;
const first = rows[0];
return first;
// Fix: return (await db.query(sql)).rows[0];

// 7. Over-abstraction (wrapping for no reason)
function getConfig() { return config; } // ⚠️ just use config directly
```

### Simplification Techniques

| Pattern | Technique |
|---------|-----------|
| Nested ifs | Early returns / guard clauses |
| Switch > 5 cases | Lookup table / object map |
| Repeated try/catch | Wrapper function |
| Long parameter lists | Options object |
| if/else returning booleans | Direct return expression |
| Repeated string checks | Set + `.has()` |
| Multiple array transforms | Single `.reduce()` or pipeline |

## Audit Process

1. Find files > 500 lines (size = complexity proxy)
2. Find functions > 50 lines
3. Find nesting > 3 levels: `grep -n "^      " <file>` (6+ spaces indent)
4. Find duplicated blocks (manual or AST tool)
5. For each: can it be split, flattened, or deleted?

## The Key Question

> "If I delete this, does anything break?"
> If no → delete it.
> If yes → "Can this be one line instead of ten?"

## Report Format

```markdown
| File:Line | Complexity | Suggestion |
|-----------|-----------|------------|
| orchestrator.ts:400 | God function (200 lines) | Extract format*, evidence*, escalation* helpers |
| nine-router.ts:200 | Mixed concerns | Split DB/HTTP/business |
| action-gate.ts:30 | Hardcoded rules | Move to config JSON |
```
