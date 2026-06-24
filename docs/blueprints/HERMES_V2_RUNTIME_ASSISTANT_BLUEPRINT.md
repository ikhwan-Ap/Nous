# HERMES v2 Runtime Assistant Blueprint

## Purpose

Hermes v2 is a real PM assistant: Hermes controls the workflow, LLM acts as senior advisor, and Postgre stores resolved knowledge. Hermes must not become a template bot or a blind executor.

## Core Flow

```txt
USER INPUT
  Any natural language: question, command, review request, correction, challenge.

HERMES PARSE
  Detect intent, topic, domain, challenge/correction signals, and whether this is new work or continuation.

ANTI-REPEAT MEMORY CHECK
  Check Postgre canonical/advisory knowledge, task ledger, handoff, command audit, decisions, and recent answers.
  If already done, Hermes warns user and explains what changes if work is repeated.

SEARCH + GATHER
  Search all readable sources:
    - Postgre canonical/advisory knowledge
    - Hermes curated summaries and briefs
    - hermes-mapping governance
    - my-monorepo/final_agent
    - agent-audit
    - md_mapping / mapping docs
    - task ledger / risk register / conflict matrix
  Authority tier is trust label, not read blocker.

CONFIDENCE EVALUATION
  High: enough evidence from trusted/consistent sources.
  Medium/Low: ask LLM senior advisor with gathered context.
  User challenge always lowers confidence and enters re-check mode.

LLM SENIOR LOOP
  Hermes asks LLM specific questions based on gathered context.
  LLM output is internal draft only.
  Hermes critic checks evidence, conflicts, authority, completeness, impact.
  Bounded loop: max 3 iterations. If still ambiguous, escalate with options.

HERMES CRITIC
  Before final answer, Hermes checks:
    - Did we already do this?
    - What conflicts with existing decisions?
    - What impact if user follows this?
    - What related tasks/risks/reminders matter?
    - What is usable now vs not usable?

FINAL RESPONSE
  Non-template. Must include:
    - direct answer
    - usable / not usable / needs discussion
    - evidence paths + trust labels
    - impact / reminder if relevant
    - next action

LEARNING
  Store resolved assistant knowledge in Postgre.
  Store user challenge/correction as implicit feedback.
  Next similar query uses memory first, but re-checks if source context changed.
```

## Trust Model

```txt
Readable does not mean canonical.
All tiers can be searched.
Authority/trust is shown in output.
Canonical write happens only for assistant knowledge, not SmartPOS code changes.
```

## Challenge Handling

Trigger words:

```txt
kok, yakin, emang, setau saya, gak sesuai, beda, salah, bukannya, masa iya, kenapa begitu
```

When triggered:

```txt
1. Freeze previous answer.
2. Lower confidence.
3. Search for counter-evidence.
4. Ask LLM critic to challenge the old answer.
5. Return diff: what changed, why, what is still ambiguous.
```

## Anti-Repeat Behavior

Before recommending any work, Hermes must check whether it has already been done.

Expected user-facing behavior:

```txt
Ini sudah pernah dilakukan di <source> dengan hasil <result>.
Kalau diulang, dampaknya <impact>.
Saran: lanjut dari delta / skip / reopen karena <reason>.
```

## Escalation Rules

Hermes asks the user only when:

```txt
- business decision conflict remains after bounded loop
- two high-authority sources conflict
- requested action would change SmartPOS code/data/runtime
- confidence remains low after 3 LLM loops
```

## Data Storage

New Postgre tables:

```txt
assistant_knowledge
assistant_feedback
```

These store Hermes learning, not SmartPOS business data.

## Definition of Done

Hermes v2 is acceptable when:

```txt
1. User can ask natural language without command formatting.
2. Hermes searches before answering.
3. Hermes calls LLM when knowledge is missing/weak/challenged.
4. Hermes critic catches unsupported LLM answers.
5. Hermes warns about repeated work.
6. Hermes outputs usable / not usable / discuss further.
7. Hermes stores resolved knowledge and feedback.
8. Runtime remains analysis/runtime-assistant only, not auto-fix executor.
```

## Implemented Components

```txt
architecture/db/hermes_v2_assistant.sql            assistant_knowledge + assistant_feedback tables
architecture/scripts/hermes/hermes-v2-assistant-migrate.ts   migration runner (npm run hermes:v2:migrate)
architecture/scripts/hermes/lib/search.ts          multi-source search + trust label + confidence
architecture/scripts/hermes/lib/memory.ts          recall, store, supersede, feedback
architecture/scripts/hermes/lib/critic.ts          challenge detection, anti-repeat, quality gate
architecture/scripts/hermes/lib/orchestrator.ts    parse -> memory -> search -> LLM loop -> critic -> learn
architecture/scripts/hermes/hermes-v2-server.ts    HTTP server: UI + /api/ask + OpenAI-compatible /v1
ui/                                                web cockpit (index.html, hermes.css, hermes.js)
```

## Run

```txt
npm run hermes:v2:migrate     # create tables (one time)
npm run hermes:v2:server      # serve UI + API at HERMES_V2_PORT (default 8731)
Telegram: /ask <pertanyaan>   # same engine via bot
```

## Open WebUI Integration

```txt
Hermes v2 server is OpenAI-compatible.
- Base URL: http://localhost:8731/v1
- Model: hermes-v2
- API key: any placeholder (e.g. hermes-local); server does not validate keys
- Endpoints: GET /v1/models, POST /v1/chat/completions (stream + non-stream)
Use any local OpenAI-compatible UI (no deploy, no external hit):
- Open WebUI (docker, local)
- NextChat (docker: yidadaa/chatgpt-next-web, local)
- Chatbot UI / LobeChat (npm run dev, local)
All data stays local: UI -> localhost:8731 -> local 9router. Nothing leaves the machine.
The server itself has no bundled UI; root path shows a small info page only.
```

## Knowledge Lifecycle (truth evolves)

```txt
Answers are not absolute truth. What is correct now may be wrong later.
- status: active | superseded | rejected
- challenge signal lowers confidence and supersedes prior answer (kept, not deleted)
- feedback recorded in assistant_feedback for learning
- knowledge re-checked when source context changes
```
