# Hermes LLM Usage Policy

## Purpose

Keep Hermes predictable by defining which commands may call an LLM and which must remain deterministic.

## Current Rule

```txt
Only /rag calls LLM.
/status, /readiness, /validate, /source, /brief, and /curated must remain deterministic.
```

## Command Policy

| Command | LLM Allowed | Source Type | Reason |
|---|---:|---|---|
| `/rag <topic>` | yes | authority-filtered Raw RAG + anchors | User asks for synthesized answer |
| `/rag detail <topic>` | yes | authority-filtered Raw RAG + anchors | User explicitly asks for detailed synthesis |
| `/rag sources <topic>` | no | raw evidence list only | Must show evidence without interpretation |
| `/curated <topic>` | no | curated/evaluated summaries | Stable fallback when raw RAG is noisy |
| `/source <topic>` | no | metadata graph / Postgres | Authority lookup must be deterministic |
| `/brief <topic>` | no | business flow brief + metadata graph | Briefs are controlled context cards |
| `/validate *` | no | generated reports / Postgres checks | Validation must be reproducible |
| `/status` | no | canonical state / dashboard | Status must not be model-generated |
| `/readiness` | no | gates and policies | Readiness must be deterministic |
| `/task` | no | task ledger write | Write behavior must not depend on LLM |

## RAG Output Modes

```txt
/rag stock
  Executive summary. Short, semantic, policy codes expanded.

/rag detail stock
  Detailed synthesis. Includes Batch 1 metadata and LLM answer.

/rag sources stock
  Evidence only. No LLM call.
```

## Hard Rules

```txt
- Never use LLM output as authority by itself.
- Always display authority tier/status for /rag.
- Always keep raw RAG unrestricted blocked unless PM changes P-002.
- Do not let LLM trigger writes, migrations, code edits, or autonomous actions.
- Do not use LLM for validation verdicts.
- Do not hide blockers such as P-002, P-003, P-009; expand policy labels for humans.
```

## Phase 4 Runtime Boundary

```txt
LLM synthesis is not runtime authorization.
Phase 4 Runtime remains NOT_ENABLED.
P-003 autonomous execution remains BLOCKED.
```

## Next Review

Revisit this policy only when Hermes adds a new model-backed command beyond `/rag`.
