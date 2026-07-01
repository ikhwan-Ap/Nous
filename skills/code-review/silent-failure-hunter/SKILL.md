---
name: silent-failure-hunter
description: Find unhandled errors, silent catches, missing error boundaries, swallowed exceptions, and error paths that fail without user feedback. Use when reviewing error handling quality in TypeScript/JavaScript code.
applyTo:
  - hermes
  - typescript
  - javascript
  - smartpos
risk: low
---

# Silent Failure Hunter

## When to Use
- Code review focused on reliability
- After adding new async/await code
- Before production deploy
- PM asks "is error handling solid?"

## What to Look For

### Critical (Must Fix)
```typescript
// 1. Empty catch — swallows ALL errors silently
try { await riskyThing(); } catch {} // ❌

// 2. Catch that only logs — user never knows
try { await save(); } catch (e) { console.log(e); } // ❌

// 3. .catch(() => {}) on promises
fetch(url).catch(() => {}); // ❌

// 4. No error return — caller thinks success
async function save() {
  try { await db.insert(data); }
  catch { return; } // ❌ caller gets undefined, assumes success
}
```

### Warning (Review Case by Case)
```typescript
// 5. Generic catch without rethrow
catch (error) {
  logError(error); // OK if error is also propagated
  // But if function returns normally after this = silent failure
}

// 6. Optional chaining hiding bugs
const name = user?.profile?.name ?? 'Unknown'; 
// OK for display, ❌ if user should NEVER be null here

// 7. Boolean return instead of throw
function validate(): boolean { return false; } 
// Caller must remember to check — easy to miss
```

### Acceptable Patterns
```typescript
// Intentional fire-and-forget with comment
cache.set(key, value).catch(() => undefined); // ponytail: cache miss is acceptable

// Fallback with explicit default
const config = loadConfig() ?? DEFAULT_CONFIG; // clear fallback

// Logging + rethrow
catch (e) { logger.error(e); throw e; } // propagates correctly
```

## Audit Process

1. `grep -rn "catch\s*{}" lib/` — find empty catches
2. `grep -rn "catch.*{" lib/ | grep -v "throw\|return.*error\|reject"` — catches that don't propagate
3. `grep -rn "\.catch\(\(\)" lib/` — swallowed promise rejections
4. Review each: is the silence intentional? Is there a comment explaining why?

## Report Format

```markdown
| File:Line | Pattern | Severity | Fix |
|-----------|---------|----------|-----|
| memory.ts:45 | Empty catch | Critical | Add error return or rethrow |
| llm.ts:120 | .catch(() => {}) | Warning | Log + fallback or propagate |
```
