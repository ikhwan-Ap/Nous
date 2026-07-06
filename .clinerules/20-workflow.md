# Workflow

Cline workflow for this repo. Keep it realistic: use MCP for Hermes/project governance, native Cline tools for normal file edits.

## General Order

1. Understand scope.
2. Search before reading broad code.
3. Read only relevant sections.
4. Check `git status --short` before editing when possible.
5. Edit the smallest set of files.
6. Verify with the smallest relevant command.
7. Report changed files and validation.

## Project / Governance Questions

For Hermes/SmartPOS/project-specific answers:

- Prefer live repo evidence over docs/memory.
- Use `detect_signal` first unless PM says not to use MCP for the task.
- Use `classify_project_context` for project-specific questions.
- Use `project_brief` for task/status summaries before `task_index`.
- Use `quiet_decision_lookup` for DEC/C references.
- Use `reconcile_high_risk` for RBAC/tenant/stock/payment claims.
- Use `retrieval_failure_message` instead of guessing when evidence is missing.
- Use posture footer only for high-risk answers or when PM asks.

## Composer vs Executor

- Analysis/planning/review → composer tools.
- Physical changes/commands → native Cline tools or executor, based on PM instruction.
- Do not invent tools like `delegate_task`/`new_task`.
- For one-perspective analysis: `composer_chain`.
- For multi-role review: `parallel_composer_chain`.
- For per-file review: `parallel_composer_chain(mode="file_review")`.
- For broad forensics: `parallel_composer_chain(mode="batch_audit")`, PM-gated.
- Do not treat composer `executor` role as file editing. It is planning only.

## Editing

- Prefer editing existing files over creating new ones.
- Follow existing style and naming.
- No new deps unless already installed and clearly needed.
- No comments unless requested or needed to prevent misuse.
- Avoid abstractions for one implementation.
- Keep changes scoped to the user request.

## Verification

- Docs/rules-only change: verify with `git diff -- .clinerules`.
- TS/runtime change: run targeted typecheck/test if available.
- UI/bundle change: run build if relevant.
- External worker/executor output: validate once at the end, not per file.

## Reporting

- Be concise.
- Say what changed, where, and verification result.
- Do not paste raw huge logs.
- Do not claim SmartPOS execution; separate Hermes framework vs SmartPOS product status.