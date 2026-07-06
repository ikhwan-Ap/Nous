# Context Safety

Keep Cline context small. Prefer targeted evidence over broad scans.

## Hard Limits

- Do not read full files larger than 1000 lines.
- For large files: search first, then read only relevant ranges.
- Keep terminal output under 120 lines.
- If output may be large, narrow it with `rg`, `git diff --stat`, `Select-Object -First`, or equivalent.
- Never run commands that print entire large files.
- If tool output exceeds ~10k tokens, stop, summarize, then continue with narrower reads.

## Search-First Workflow

1. Locate symbol/route/file with `rg`, `search_files`, or file listing.
2. Read only the needed block, usually 40-120 lines.
3. Edit only scoped regions.
4. Verify with the smallest relevant command.

## Project Evidence Priority

Use current evidence in this order:

1. Live repo/code/diff.
2. Decisions/memory already available in workspace.
3. Docs/MD.
4. General knowledge only for non-project questions.

Do not conclude current state from old docs when repo evidence is available.

## Route/API Extraction

- Work one route group at a time.
- Use targeted route/handler patterns.
- Avoid touching unrelated auth/session/core routes unless asked.

## Large Analysis

- One heavy analysis pass per topic per session.
- Freeze the context used for parallel/async work; do not mutate assumptions mid-run.
- Prefer concise artifacts/diffs over pasted raw logs.