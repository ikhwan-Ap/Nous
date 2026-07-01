---
name: folder-structure
description: Enforce consistent folder/file naming conventions when creating or moving files. Use when executor creates new modules, components, routes, or reorganizes code. Covers TypeScript/Node, Laravel, Next.js, and monorepo patterns.
applyTo:
  - hermes
  - smartpos
  - typescript
  - laravel
  - nextjs
risk: low
---

# Folder Structure Skill

## When to Use
- Creating new module/component/route/service
- Reorganizing existing code
- Reviewing PR that adds new files
- PM asks "where should this go?"

## Universal Rules

1. **One concern per folder** — don't mix utils with domain logic
2. **Index exports** — folders with 3+ exports get `index.ts`
3. **Colocate tests** — `__tests__/` next to source, not separate tree
4. **Flat > nested** — max 4 levels deep from src/
5. **Name = purpose** — folder name tells you what's inside without opening

## TypeScript / Node (Hermes Pattern)

```
src/
├── lib/                    # Core modules (one file = one domain)
│   ├── memory.ts
│   ├── search.ts
│   └── orchestrator.ts
├── mcp/                    # MCP server layer
│   ├── tool-schemas.ts
│   └── tool-handlers.ts
├── routes/                 # HTTP routes (if express/fastify)
│   └── api/
config/                     # Runtime config (JSON, presets)
skills/                     # Markdown skill definitions
├── <category>/
│   └── <skill-name>/
│       └── SKILL.md
tests/                      # Integration tests
```

### Naming

| Type | Convention | Example |
|------|-----------|---------|
| Module file | `kebab-case.ts` | `signal-detector.ts` |
| Type/Interface | `PascalCase` | `SignalDetectionResult` |
| Function | `camelCase` | `detectSignal()` |
| Constant | `UPPER_SNAKE` | `FRESHNESS_STALE_HOURS` |
| Config file | `kebab-case.json` | `hermes-llm.json` |
| Skill folder | `kebab-case/` | `silent-failure-hunter/` |

### Anti-patterns
- ❌ `utils.ts` (dumping ground — name the utility domain)
- ❌ `helpers/` (what does it help? be specific)
- ❌ `misc/`, `common/`, `shared/` without sub-categorization
- ❌ Nested `src/lib/core/base/` (too many layers)

## Laravel (SmartPOS Pattern)

```
app/
├── Models/                 # Eloquent models
├── Http/
│   ├── Controllers/
│   │   └── Api/           # API controllers
│   ├── Requests/          # Form validation
│   └── Resources/         # JSON transformers
├── Services/              # Business logic (not in controllers)
├── Actions/               # Single-purpose actions (Laravel Actions pattern)
├── Repositories/          # DB query abstraction (optional)
├── Events/
├── Listeners/
├── Policies/              # Authorization
└── Enums/                 # PHP 8.1 enums

resources/
├── views/
│   └── livewire/          # Livewire components
├── js/
└── css/

database/
├── migrations/            # Timestamped
├── seeders/
└── factories/
```

### Laravel Naming

| Type | Convention | Example |
|------|-----------|---------|
| Model | Singular PascalCase | `Order.php` |
| Controller | PascalCase + Controller | `OrderController.php` |
| Migration | `yyyy_mm_dd_HHMMSS_verb_noun` | `2024_03_15_create_orders_table` |
| Service | PascalCase + Service | `PaymentService.php` |
| Action | Verb + Noun | `CreateOrder.php` |
| Event | Past tense | `OrderCreated.php` |

## Next.js / React

```
src/
├── app/                   # App Router (Next 13+)
│   ├── (auth)/            # Route groups
│   ├── api/               # API routes
│   └── layout.tsx
├── components/
│   ├── ui/                # Generic (button, modal, input)
│   └── features/          # Domain-specific (OrderTable, CartSidebar)
├── hooks/                 # Custom React hooks
├── lib/                   # Non-React utilities
├── types/                 # Shared TypeScript types
└── stores/                # State management (zustand/jotai)
```

## Decision Tree

```
New code needed?
  │
  ├── Is it a React component? → components/<category>/
  ├── Is it a hook? → hooks/
  ├── Is it an API endpoint? → app/api/ or routes/
  ├── Is it business logic? → lib/ or services/
  ├── Is it a type only? → types/ or colocate with module
  ├── Is it config? → config/
  ├── Is it a skill? → skills/<category>/<name>/SKILL.md
  └── Not sure? → lib/<domain-name>.ts (can split later)
```
