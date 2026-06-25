# Workflow

Standard working order for any codebase.

## Before Editing

1. Understand the task scope. Ask if unclear.
2. Search for relevant files and code (`rg`, `glob`, `grep`).
3. Read only the relevant section, not the entire file.
4. Check for existing uncommitted changes (`git status --short`).
5. Do not overwrite unrelated changes.

## Editing

- Prefer editing existing files over creating new ones.
- Follow existing code style, naming conventions, and patterns.
- Do not add comments unless asked.
- Do not add dependencies unless the project already uses them.
- Make small, focused changes. One concern per edit.

## After Editing

- Run typecheck if available (`npm run typecheck`, `npx tsc --noEmit`, etc.).
- Run relevant tests if available.
- Run build if UI or bundle was affected.
- Report what changed and why. Do not explain unless asked.

## Commits

- Only commit when explicitly asked.
- Group related changes into one commit.
- Use conventional commit style if the repo already uses it.
- Stage only intended files. Never stage secrets or generated output.

## Destructive Actions

These require explicit approval:
- Deleting files or directories
- Dropping database tables or columns
- Rotating or invalidating credentials
- Rewriting git history
- Force-pushing branches
- Modifying CI/CD pipelines
- Changing firewall, proxy, or server configs
