# Consolidated Handoff — 2026-06-07

> Merged from 10 individual handoff files. Originals archived in `docs/handoffs/archive/`.

## Main Merge

```
Main HEAD: ea7342f
Security hardening: 4474485
Integration: 62438b1
Feature (1k-md): ccd5c95
```

Merge path: main @ 1c95efc + security hardening + integration/master = main @ ea7342f

## Flowise → n8n

- Flowise REMOVED (all references cleaned)
- n8n is the visual UI (OpenAI-compatible node → Hermes)
- Flowise handoff file is historical only

## Project Isolation + Topic Lock

- Scope buttons + UX guards merged to main
- Project isolation enforced
- Topic lock prevents cross-project context bleed

## Security Hardening

- API token required for all endpoints
- CORS allowlist
- Telegram allow-list
- SQL read-only guard
- LLM timeout + retry
- XSS guard (`escapeHtml`)

## Runtime Quality Fixes (Phase 1-5)

### P0/P1 Audit Fixes
- 5 critical + 10 high severity items fixed
- ESM fix: `__dirname` → `import.meta.url + fileURLToPath`

### Dashboard Redesign v2
- Modern CSS (glow/shimmer/semantic)
- Chart.js enhanced
- ARIA accessibility
- Print media
- Color-coded KPI, status dots

## Composer & Evidence Layer

- Escalation tiers + self-awareness
- Evidence synthesis + memory lifecycle checkpoint
- Domain ownership guard
- Vendor/client scope split + routing unify
- Composer tier awareness

## Code-Source Search Authority

Trust label `code` added. Sources:
```
apps/backend/prisma/schema.prisma
apps/backend/src/**/*
apps/admin/src/**/*
apps/notification/src/**/*
```

## Output Cleanup

- Small-talk guard
- Compact mode
- Model shown in response
- Internal critic/loop hidden by default
- Project-agnostic + PM-as-final-gate prompt

## Runtime Status

```
Phase 4 runtime: PM APPROVED 2026-06-07; awaiting HERMES_RUNTIME_ENABLED=true
Autonomous execution: BLOCKED (P-003)
Mode: analysis_only_read_only
```

---
*Original files: HANDOFF_2026-06-07_COMPOSER_TIER_SELFAWARENESS_SECURITY.md, HANDOFF_2026-06-07_EVIDENCE_SYNTHESIS_MEMORY_LIFECYCLE_CHECKPOINT.md, HANDOFF_2026-06-07_HERMES_N8N_VISUAL_UI.md, HANDOFF_2026-06-07_HERMES_RUNTIME_QUALITY_FIX_PHASE_1_5.md, HANDOFF_2026-06-07_HERMES_TOPIC_LOCK_MAIN_MERGE.md, HANDOFF_2026-06-07_HERMES_V2_DOMAIN_OWNERSHIP_GUARD.md, HANDOFF_2026-06-07_HERMES_V2_FLOWISE_FINAL.md, HANDOFF_2026-06-07_HERMES_V2_MAIN_MERGE_COMPLETE.md, HANDOFF_2026-06-07_VENDOR_CLIENT_SCOPE_SPLIT_ROUTING_UNIFY.md, HANDOFF_2026-06-07_HERMES_PROJECT_ISOLATION_TOPIC_LOCK.md*
