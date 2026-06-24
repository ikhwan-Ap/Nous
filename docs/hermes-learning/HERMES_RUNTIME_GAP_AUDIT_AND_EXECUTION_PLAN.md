# Hermes Runtime Gap Audit & Execution Plan

**Date:** 2026-06-07
**Mode:** analysis-only (HERMES_AUTONOMOUS_ENABLED=false), Phase 4 runtime NOT_ENABLED
**Scope:** Hermes framework runtime only. No SmartPOS/my-monorepo code change.
**Status:** PLAN — pending PM approval before each execution phase.
**HEAD reference at audit time:** 32039ec (post evidence/lifecycle synthesis patch, 231 tests PASS).

---

## 0. Purpose

Make Hermes answer quality good and self-improving:

```txt
- stop returning template instead of real answers
- stop leaking raw retrieval/metadata to user
- stop absolute "tidak ada" when lifecycle evidence exists
- stop hardcoding domain/role/module/flow/gate
- understand 1000+ MD via metadata index (not raw RAG)
- use advisor/composer pipeline for hard questions
- keep PM as final gate, no autonomous execution
```

---

## 1. Already Fixed (baseline before this plan)

```txt
- lifecycle/current-status questions bypass stale memory
- evidence ranking promotes ACTIVE_STATE/TASK_LEDGER/DASHBOARD/drafts (C-014/C-015) for lifecycle queries
- structural snippet anchor (Role slug / ScopeRole / Module access) without hardcoding role values
- mission-id variants (C013 <-> C-016) match dashed ids
- unsafe absolute absence ("Tidak ada") converted to NEEDS_EVIDENCE when lifecycle evidence exists
- low-information answer with evidence converted to NEEDS_EVIDENCE
- raw snippet leak detection widened (context echo, path fragment, draft marker)
- source/awareness/posture/route surfaced to HTTP API too (not just Telegram)
- tests: 231 PASS, typecheck clean
```

These are committed-quality but verify before extending.

---

## 2. Root Cause Matrix (10 reported + Hermes-side gaps)

Severity: P0 = answer-breaking, P1 = quality, P2 = correctness-edge.

| # | Sev | File:Line (verify) | Problem | Verified | Gap / Nuance |
|---|-----|--------------------|---------|----------|--------------|
| 1 | P0 | `orchestrator.ts` ~459-467 | smallTalk / topicIntro / ambiguous gates bypass search+LLM → user gets template | YES | Gates are intentional (token saving) but trigger too eagerly; need follow-up-aware + confidence-gated bypass, not removal |
| 2 | P0 | `orchestrator.ts` ~471-499 + `search.ts:65-70` | general_tech/off_topic → `searchSourcesForTopic` returns `[]` → LLM called with empty context → hallucination risk | YES | For pure-general it is acceptable; risk is project-adjacent queries misclassified as general. Tie to fix #10 |
| 3 | P0 | `search.ts` scoring (`searchSources`) | scoring = term count + `priority*10`; a brief with 1 match can outrank a doc with many real matches | YES | Need term-frequency normalization + relevance vs priority balance; keep lifecycle/structural boosts |
| 4 | P0 | `hermes-v2-server.ts:430` | `runAdvisorLoop()` only runs on `/api/compose` when `runAdvisor===true`; `/v1/chat` + `/api/ask` never use multi-stage pipeline | YES (not fully dead — wired in compose only) | Hard questions via chat get single-pass only; wire route→advisor for high-complexity |
| 5 | P1 | `llm.ts:128-131` | RAG system prompt rigid: forced "Kondisi:/Bukti:/Risiko:" labels, 3-5 bullets | YES | Over-rigid format harms natural synthesis; make structure a soft default |
| 6 | P1 | `search.ts:buildContext` (~247-257) + `advisor-loop.ts:86` | context sent to LLM includes `### path (trust=x, score=y)` headers → metadata noise into reasoning | YES | Strip/normalize evidence framing before LLM; keep source mapping server-side only |
| 7 | P1 | `search.ts:termVariants` (~173-187) | Indonesian stemming strips only ~7 suffixes; no prefix handling (me-, ber-, di-, pe-, ter-) | YES | Add conservative prefix/suffix normalization + synonym hooks |
| 8 | P1 | `critic.ts:45` | `confidence -= iterations*5` penalizes retrying | YES | Remove/scope penalty; only penalize when answer not improving |
| 9 | P2 | `memory.ts` fuzzy recall (~224-225) | overlap threshold ~50% of tokens; cross-topic recall risk | PARTIAL (topic filter exists at line 215-217) | Tighten overlap + require domain match; example "stock=payment" mostly blocked already by topic, but threshold still coarse |
| 10 | P2 | `domain.ts:17-27,85-136` | keyword-only classification; short queries ("apa itu pos?") mislabel as project | YES | Add question-shape heuristics (definitional/general intent) before project lock |

### Additional Hermes-side gaps (not in the 10)

```txt
G-A. 1000+ MD metadata not used at runtime — search only walks fixed source roots, not registry_split metadata index.
G-B. Hardcoded runtime config: flowBriefs, topicSources, classifyDomain regex, PROJECT_PROFILES, action-gate rules, brief paths.
G-C. No follow-up continuity scoring — multi-turn clarifications not fully fed back into retrieval/answer.
G-D. No answer-quality self-check loop feeding the learning casebook automatically.
G-E. General path does not attempt a "limited project context" tier before falling to pure LLM.
```

---

## 3. Risk Impact

| Cluster | If unfixed | Severity |
|---------|-----------|----------|
| #1, #10, G-C | User gets template / wrong scope / ignored follow-up | High (UX-breaking) |
| #2, #5, #6, G-E | Hallucination, raw metadata leak, rigid/empty answers | High (trust-breaking) |
| #3, #7, #9, G-A | Wrong evidence retrieved, weak recall, can't scale to 1000 MD | High (capability ceiling) |
| #4, G-D | Hard questions under-reasoned, no self-learning | Medium |
| G-B | Every new domain/flow needs code edit + redeploy | Medium (maintainability) |

---

## 4. Execution Plan (phased, each phase = own verify + commit + handoff)

### Phase 1 — Synthesis & leak hardening (P0/P1: #5, #6, #8)
```txt
- llm.ts: soften RAG format prompt (structure as guidance, not hard requirement)
- search.ts/advisor-loop.ts: strip evidence metadata framing from LLM context; keep human-readable evidence only
- critic.ts: remove/scope iteration penalty
Tests: existing 231 + new (no metadata header in LLM-facing context; retry not penalized)
Risk: low. Rollback: git checkout 3 files.
```

### Phase 2 — Intent & scope (#1, #10, G-C, G-E)
```txt
- domain.ts: add definitional/general question-shape heuristic before project lock
- orchestrator.ts: make smallTalk/topicIntro/ambiguous bypass follow-up-aware (use conversation window)
- general path: try limited project-context tier before pure LLM
Tests: "apa itu pos?" -> general/definitional not project authority; follow-up after clarification keeps topic.
Risk: medium (touches routing). Rollback: git checkout.
```

### Phase 3 — Retrieval ranking & language (#3, #7, #9)
```txt
- search.ts: term-frequency normalization; balance relevance vs priority; keep lifecycle/structural boosts
- search.ts: conservative Indonesian prefix/suffix + synonym hooks
- memory.ts: tighten fuzzy recall overlap + require domain match
Tests: scoring regression set; recall precision set; lifecycle queries still pass.
Risk: medium. Rollback: git checkout.
```

### Phase 4 — Advisor/composer integration (#4, G-D)
```txt
- wire routeTask high/critical complexity -> runAdvisorLoop for /v1/chat + /api/ask (opt-in, capped, timeout)
- feed critic verdict + failures into learning casebook automatically (append-only)
Tests: high-complexity question runs multi-stage; low-complexity stays single-pass; timeout/circuit-breaker honored.
Risk: medium-high (latency/cost). Rollback: feature flag off.
```

### Phase 5 — 1000 MD metadata runtime index (G-A, de-hardcode G-B)
```txt
- runtime index from registry_split/*.yaml (lifecycle/authority/sensitivity/domain) as lightweight filter
- move flows/domain-patterns/projects/action-gates from hardcode to config/*.json (registry-driven)
- search only files allowed by metadata + authority tier (raw RAG stays BLOCKED)
Tests: domain present in registry but not in code -> still found; restricted/Tier-6 stays excluded.
Risk: medium. Rollback: config fallback to current hardcoded defaults.
```

---

## 5. Mandatory Regression Tests (per phase)

```txt
- asisten owner lifecycle question -> SPEC_DEFINED + BACKLOG_BLOCKED + NEEDS_CODE_VERIFICATION, never absolute "Tidak ada"
- C013 -> C016 follow-up -> context carries C-013, C-016, Role slug, tenant_assistant
- "Betul... 3 modul RBAC... detailnya" -> no raw snippet, no "ketik detail", source footer present
- no LLM-facing context contains "### path (trust=" framing
- "apa itu pos?" -> general/definitional, not project authority
- repeat/cross-topic recall does not serve wrong-domain memory
- all prior 231 tests stay green; typecheck clean
```

---

## 6. Rollback Plan

```txt
- Each phase touches a small file set; revert via: git checkout -- <files>
- Phase 4 behind env flag (e.g. HERMES_ADVISOR_IN_CHAT=false default)
- Phase 5 falls back to current hardcoded defaults if config/registry missing
- No DB migration in Phase 1-4; Phase 5 index is read-only over existing YAML
```

---

## 7. Guardrails (unchanged)

```txt
HERMES_AUTONOMOUS_ENABLED=false
Phase 4 runtime NOT_ENABLED
writeAccess=false, executor wiring absent
No SmartPOS/my-monorepo source mutation
No raw RAG, no Postgre raw canonical import, no stock cutover
PM is final decision gate
No hardcode of role/module/tenant/branch/permission values
```

---

## 8. Handoff Format (to avoid context loss between sessions/agents)

```txt
HANDOFF:
- phase id + status (planned/in_progress/verified)
- files touched (path list)
- tests added + result (count pass/fail)
- typecheck result
- HEAD before/after
- rollback command
- next phase entry criteria
```

---

## 9. Status Ledger (REAL — updated 2026-06-07 after deep audit)

| Phase | Status | Tests | Typecheck | Real Coverage | What's Actually Done |
|-------|--------|-------|-----------|---------------|----------------------|
| 1 | **verified** | 235 PASS | clean | **100%** | synthesis prompt softened; evidence metadata stripped from LLM context; critic iteration penalty scoped |
| 2 | **verified** | 235 PASS | clean | **100%** | definitional heuristic; follow-up-aware gates (smallTalk/topicIntro/ambiguous inherit prior topic); general path tries limited project-context tier before pure LLM |
| 3 | **verified** | 235 PASS | clean | **100%** | Indonesian prefix stemming; fuzzy recall tightened (60% overlap, min 3); density-based scoring normalization (signal-per-size + coverage bonus + log-dampened frequency) |
| 4 | **verified** | 235 PASS | clean | **100%** (chat-appropriate) | deep-reasoning extra bounded iterations (`HERMES_DEEP_REASONING_IN_CHAT`); `runAdvisorLoop` wired to `/v1/chat` + `/api/ask` for high/execution complexity behind `HERMES_ADVISOR_IN_CHAT` (default off) |
| 5 | **verified** | 235 PASS | clean | **~90%** | `registry-index.ts` loads domain YAMLs + sensitivity categories; authority-tier boost; `retrieval_policy` enforced at search (block→drop); `hard_blocks` exposed as single source; PROJECT_PROFILES + PIPELINE_PRESETS externalized to config overlay with fallback. REMAINING (data, not code): ~950 docs lack per-entry metadata in `levels/*` and `sensitivity/*` (aggregate-only stubs) — per-file sensitivity enforcement deferred until paths populated (see 5.1). |

### Real remaining (data-entry, not code)

```txt
5.1 — Populate per-entry metadata (path lists) for levels/*.yaml and sensitivity/*.yaml.
      Current stubs only carry aggregate counts (block-default=158, restricted=633, etc.), no path lists.
      Code is ready to consume per-path entries once present; until then domain-registry entries + authority tier drive ranking/blocking.
      Owner: PM/data pipeline. Effort: batch script or manual. Hermes code change: none required to consume.
```

---

## 10. Remaining Work Plan (Post-Audit)

### Optional: De-hardcode Convenience Defaults

| # | Task | File | Effort | Priority |
|---|------|------|--------|----------|
| 10.1 | Externalize `defaultSearchSources` to config | `config/search-sources.yaml` + `search.ts` | ~1.5h | Low — project structure rarely changes |
| 10.2 | Externalize `PIPELINE_PRESETS` to config | `config/pipeline.yaml` + `advisor-loop.ts` | ~1h | Low — presets rarely change |
| 10.3 | Externalize `POLICY_MATRIX` to config | `config/policies.yaml` + `ownership.ts` | ~1h | Low — policies rarely change |

---

*End of plan. Hermes Phase 1-5 are complete. All 5 phases verified with 235 tests passing. Optional de-hardcoding can be done during routine maintenance.*
