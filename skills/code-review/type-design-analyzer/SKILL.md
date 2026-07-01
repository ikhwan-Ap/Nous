---
name: type-design-analyzer
description: Review TypeScript type system design — find overuse of `any`, missing discriminated unions, loose generics, stringly-typed patterns, and opportunities for type narrowing. Use when reviewing type safety and type architecture.
applyTo:
  - hermes
  - typescript
risk: low
---

# Type Design Analyzer

## When to Use
- Review type quality in a module
- After major refactor
- When adding new domain types
- PM asks "are our types solid?"

## What to Look For

### Critical
```typescript
// 1. any abuse
function process(data: any) { ... } // ❌
// Fix: define what data actually is

// 2. Type assertion hiding bugs
const user = response as User; // ❌ if response could be error
// Fix: validate/parse first, then narrow

// 3. Stringly-typed where enum/union fits
type Status = string; // ❌
// Fix: type Status = 'active' | 'blocked' | 'expired'
```

### Warning
```typescript
// 4. Object instead of specific shape
function handle(config: object) { ... } // ⚠️
// Fix: define the shape

// 5. Loose Record where strict keys known
type Routes = Record<string, Handler>; // ⚠️ if routes are finite
// Fix: type Routes = Record<'home' | 'about' | 'api', Handler>

// 6. Missing discriminated union
type Result = { ok: boolean; data?: T; error?: string }; // ⚠️
// Fix: type Result = { ok: true; data: T } | { ok: false; error: string }

// 7. Overloaded return type
function find(): User | null | undefined | false; // ⚠️ pick one
```

### Good Patterns to Preserve
```typescript
// Discriminated unions ✅
type ChainResult = 
  | { status: 'complete'; output: RoleOutput }
  | { status: 'blocked'; reason: string }
  | { status: 'timeout'; elapsedMs: number }

// Branded types for IDs ✅
type ProjectSlug = string & { readonly __brand: 'ProjectSlug' }

// Const assertions ✅
const TIERS = ['LIGHT', 'MEDIUM', 'HEAVY', 'CRITICAL'] as const;
type Tier = typeof TIERS[number];

// Explicit deps injection ✅
type OrchestratorDeps = { hermesRoot: string; databaseUrl: string; llm: LlmClient }
```

## Audit Process

1. `grep -rn ": any" lib/` — find any usage
2. `grep -rn "as " lib/ | grep -v "as const\|as string\|import.*as"` — type assertions
3. Review exported types: are unions discriminated? Are Records specific?
4. Check function signatures: do params and returns have proper types?

## Report Format

```markdown
| File:Line | Issue | Severity | Suggestion |
|-----------|-------|----------|------------|
| llm.ts:50 | `response: any` | Critical | Define `LlmRawResponse` type |
| memory.ts:80 | `as MemoryHit` | Warning | Validate with zod/typeguard first |
```
