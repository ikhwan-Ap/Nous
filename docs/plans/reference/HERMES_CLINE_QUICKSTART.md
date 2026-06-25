# Cline Configuration — Hermes Governance Embed

Status: REFERENCE / NOT VERIFIED — `.cline/` config not present in this workspace

**Version**: 1.0.0
**Date**: 2026-06-24
**Purpose**: Cline as Hermes Nous primary editor agent

---

## Quick Start

## Reconciliation 2026-06-25

Not verified / not achieved as written:

- `D:/App/laragon/www/JS-Project/.cline/` was not found during repository scan.
- Embedded Cline skill files are not present in this Hermes repo.
- Current active workspace guidance is `.clinerules` in target repo plus Hermes MCP tools.

Decision needed:

- create actual `.cline/` config later, or archive this quickstart as obsolete.

---

1. Install Cline: `npm i -g cline`
2. Cline config sudah ada di `D:/App/laragon/www/JS-Project/.cline/`
3. Set env: `export OPENAI_API_BASE=http://localhost:20128/v1`
4. Set working directory: `cd D:/App/laragon/www/JS-Project`
5. Run: `cline`

---

## File Map

```
D:/App/laragon/www/JS-Project/.cline/
├── cline-settings.json     # Cline settings (API key, model, etc.)
├── cline-mcp.json          # MCP servers config (optional fallback)
├── skills/
│   ├── hermes-governance/  # Hermes governance skill
│   │   ├── SKILL.md        # Compressed rules (145 lines)
│   │   ├── rules.json      # Action gate rules
│   │   └── model-pool.json # Role→model mapping
│   └── hermes-composer/    # Composer patterns
└── tests/
    └── smoke-questions.md  # 10 pertanyaan uji governance
```

**Global**: semua subfolder (hermes/, my-monorepo/, dll) bisa pakai config yang sama.

---

## Architecture

```
Cline (Hermes-Nous conductor)
    ↓ OPENAI_API_BASE=http://localhost:20128/v1
9router (combo resolver)
    ↓ provider_spread_first
LLM Pool (Groq, OCG, Anthropic, OpenAI, KMC, AL, Xiaomi)
    ↓
Parallel Composer (architect/planner/reviewer/audit/qa/judge)
    ↓
Hermes Governance (embedded via SKILL.md)
    - Signal detection
    - Context budget
    - Action gate
    - Token deprecation
    - Evidence registry
```

---

## LLM Conductor: Hermes-Nous

- **Combo alias**: `Hermes-Nous`
- **Base URL**: `http://localhost:20128/v1` (9router local)
- **API Key**: `sk-hermes-local`
- **Resolution**: 9router resolves to parallel pool (11+ models, role-based)
- **Fallback**: `groq/llama-3.3-70b-versatile`, `kmc/minimax-m3`

---

## Hermes Governance Rules

All rules from `AGENTS.md` are embedded in `skills/hermes-governance/SKILL.md`.

Key governance behaviors:
- **Signal routing**: detect_signal before every tool call
- **Context budget**: 8K (light), 32K (team_review), 128K (execution)
- **Token deprecation**: >12K summarize, >30K artifact_only
- **Action gate**: high-risk actions require PM approval
- **Evidence registry**: writes to PostgreSQL + local disk

---

## Environment Variables

```bash
# Required
export OPENAI_API_BASE=http://localhost:20128/v1
export OPENAI_API_KEY=sk-hermes-local

# Optional
export HERMES_ROOT=D:/App/laragon/www/JS-Project/hermes
export HERMES_DATABASE_URL=postgresql://postgres:postgres@localhost:5432/hermes_dev
export HERMES_PROJECT_SLUG=my-monorepo
```

---

## Verification

```bash
# 1. Cline installed
cline --version

# 2. 9router accessible
curl http://localhost:20128/v1/models -H "Authorization: Bearer sk-hermes-local" | head -c 500

# 3. Hermes-Nous combo resolvable
cline --list-models  # should show Hermes-Nous

# 4. Hermes v2 running (sidecar)
curl http://localhost:8731/api/health
```

---

## Troubleshooting

### Cline tidak connect 9router
- Verify `OPENAI_API_BASE` env var set
- Verify 9router running: `curl http://localhost:20128/v1/models`

### Hermes-Nous combo not found
- Check `config/hermes-llm.json` parallel.roles section
- Check 9router model list

### Governance skill not loaded
- Copy `skills/hermes-governance/SKILL.md` to Cline skills folder
- Verify Cline loads custom skills from `~/.cline/skills/`

### MCP tools unavailable
- Run `hermes-mcp-server.ts` separately: `npm run hermes:mcp`
- Or use MCP bridge via `cline-mcp.json`

---

## Support

- Hermes workspace: `D:/App/laragon/www/JS-Project/hermes`
- Plan: `docs/plans/HERMES_CLINE_GOVERNANCE_EMBED_PLAN.md`
- Governance mapping: `docs/plans/HERMES_CLINE_GOVERNANCE_MAPPING.md`

---

**Last updated**: 2026-06-24
