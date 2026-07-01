# Declarative Commands Format

Define reusable pipeline commands as markdown files with YAML frontmatter.

## File Rules

- Location: `config/commands/*.md` (flat, no nesting)
- Frontmatter keys: `name`, `description`, `triggers`, `pipeline`, `risk`
- File name = command slug (e.g., `audit-risk.md` → `audit-risk`)

## Frontmatter Schema

```yaml
---
name: string                    # Human-readable name
description: string             # One-line purpose
triggers: string[]              # Keywords that match user input
risk: low | medium | high       # Risk level → picks preset
pipeline:                       # Override pipeline stages (optional)
  - role: string                # advisor stage role name
    timeoutMs: number
    required: boolean
    fallback: skip | escalate
---
Markdown body — shown to user as command description. Supports full markdown.
```

## Loader

`lib/command-loader.ts` reads `config/commands/*.md`, parses frontmatter, and returns `DeclarativeCommand[]`. Called by `advisor-loop.ts` when user input matches a trigger keyword.

## Matching Logic

1. Tokenize user input → extract keywords (nouns, verbs, known patterns)
2. Match against all command `triggers` arrays
3. If exactly 1 match: use that command's pipeline + risk
4. If multiple matches: take highest risk level
5. If no match: fall back to normal signal-based routing

## Example

```markdown
---
name: Audit Risk
description: Run full risk audit pipeline on a project or topic
triggers: [audit, risk, assess, threat, security-review]
risk: high
pipeline:
  - role: architect
    timeoutMs: 60000
    required: true
    fallback: escalate
  - role: planner
    timeoutMs: 30000
    required: true
    fallback: escalate
  - role: reviewer
    timeoutMs: 30000
    required: true
    fallback: escalate
  - role: audit
    timeoutMs: 30000
    required: false
    fallback: skip
---
Run a comprehensive risk audit. This pipeline engages architect → planner → reviewer → audit roles.
Use when PM asks for risk assessment or security review.
```
