# Context Safety

Prevent context window overflow and token waste.

## Rules

- Do not read full files larger than 1000 lines.
- For large files, use search first (`rg`, `grep`, `ripgrep`), then read only relevant line ranges.
- Never run commands that print entire files.
- Keep terminal output under 120 lines. If output may be large, narrow the query first.
- If expected output exceeds 120 lines, use `| head`, `| Select-Object -First`, or `--max-count` to limit.
- Never auto-attach large files to context unless explicitly asked.
- Prefer `git diff --stat`, `git status --short`, `rg`, and line-range reads over full file scans.
- If context exceeds 10k tokens of tool output, stop and summarize before continuing.

## Large File Workflow

For files over 1000 lines:
1. Use `rg` to locate symbol, route, function, class, or keyword.
2. Read only the relevant range, usually 80 lines around the match.
3. Edit only the scoped region.
4. Run targeted verification (typecheck, test, build) — not full suite unless needed.

## Route/API Extraction

- Do not scan entire large server files with custom one-liner scripts.
- Use `rg` with targeted patterns to extract routes, handlers, or endpoints.
- Work one route group at a time.
- Avoid touching unrelated auth, session, or core routes unless explicitly asked.
