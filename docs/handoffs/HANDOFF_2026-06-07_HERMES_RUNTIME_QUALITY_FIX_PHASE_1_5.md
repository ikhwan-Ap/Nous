# HANDOFF — Hermes Runtime Quality Fix (Phase 1-5)

**Date:** 2026-06-07
**Mode:** analysis-only (HERMES_AUTONOMOUS_ENABLED=false), Phase 4 runtime NOT_ENABLED
**Scope:** Hermes framework runtime only. No SmartPOS/my-monorepo source mutation.
**HEAD before work:** 32039ec
**Status:** Phase 1-5 implemented + verified, NOT committed (awaiting PM review).
**Tests:** 235 PASS / 0 fail. Typecheck clean.

---

## 1. What Was Done

Executed all 5 phases from `HERMES_RUNTIME_GAP_AUDIT_AND_EXECUTION_PLAN.md`.

### Phase 1 — Synthesis & leak hardening
```txt
- llm.ts: RAG prompt softened — structure is now guidance (default 3-6 bullets), labels optional, no longer forced.
- search.ts buildContext: added { meta } option; LLM-facing context no longer carries "### path (trust=x, score=y)" framing.
- orchestrator.ts + advisor-loop.ts: use human-readable evidence framing ("Bukti dari ...") instead of raw metadata headers.
- critic.ts: iteration penalty only applies when answer reports insufficient/placeholder, not for healthy retries.
```

### Phase 2 — Intent & scope
```txt
- domain.ts: definitional/conceptual questions ("apa itu pos?", "jelaskan konsep ...") classify as general_tech, NOT project authority.
- Guard: if question carries active-project/lifecycle signal OR hermes_meta strong signal, it stays project/hermes_meta (no false general routing).
```

### Phase 3 — Retrieval ranking & language
```txt
- search.ts scoring: log-dampened term frequency (repeat counts less) + distinct-term coverage bonus (docs covering many query terms rank higher than single-term spam).
- search.ts termVariants: conservative Indonesian prefix stripping (meng/meny/mem/men/me/ber/di/peng/pen/pe/ter/ke/se) for tokens >=6 chars.
- memory.ts fuzzy recall: tightened to >=60% token overlap and min 3 matches (topic already filtered in SQL).
```

### Phase 4 — Deep reasoning in chat
```txt
- orchestrator.ts: high/execution complexity (from routeTask) gets extra bounded iterations (cap 3).
- env flag HERMES_DEEP_REASONING_IN_CHAT (default "true"); set "false" to revert to base iterations.
- Note: runAdvisorLoop remains wired at /api/compose; chat path uses the existing role-rotation loop with raised cap (lower cost/latency risk than full multi-stage in chat).
```

### Phase 5 — Registry metadata index + de-hardcode start
```txt
- NEW lib/registry-index.ts: loads projects/<slug>/registry_split/domains/*.yaml (lightweight YAML parse), caches by dir mtime.
- search.ts: optional registryIndex param applies authority-tier boost (tier 1-2 strong, >5 minimal).
- orchestrator.ts: passes registry index into searchSources.
- Safe fallback: if registry absent/empty, behavior unchanged. Raw RAG stays BLOCKED.
```

---

## 2. Files Touched

```txt
architecture/scripts/hermes/lib/llm.ts
architecture/scripts/hermes/lib/critic.ts
architecture/scripts/hermes/lib/domain.ts
architecture/scripts/hermes/lib/search.ts
architecture/scripts/hermes/lib/memory.ts
architecture/scripts/hermes/lib/orchestrator.ts
architecture/scripts/hermes/lib/advisor-loop.ts
architecture/scripts/hermes/hermes-v2-server.ts        (earlier: source metadata surfaced to API)
architecture/scripts/hermes/lib/registry-index.ts      (NEW)
architecture/scripts/hermes/lib/__tests__/domain.test.ts
architecture/scripts/hermes/lib/__tests__/search.test.ts
architecture/scripts/hermes/lib/__tests__/orchestrator.test.ts
docs/hermes-learning/HERMES_RUNTIME_GAP_AUDIT_AND_EXECUTION_PLAN.md
docs/hermes-learning/HERMES_LEARNING_CASEBOOK.md       (earlier)
```

---

## 3. Verification

```txt
npm.cmd run typecheck  -> clean
npm.cmd test           -> 235 PASS / 0 fail
```

New regression tests:
```txt
- definitional questions route to general_tech; project signal keeps project scope
- deep-reasoning flag off keeps iterations bounded
- registry index loads + boost does not break ranking
- (prior) lifecycle/asisten-owner/C013->C016/no-raw-leak tests still green
```

---

## 4. Guardrails Respected

```txt
HERMES_AUTONOMOUS_ENABLED=false (unchanged)
Phase 4 runtime NOT_ENABLED (unchanged)
writeAccess=false, executor wiring absent
No SmartPOS/my-monorepo code change
No raw RAG, no Postgre raw import, no stock cutover
No hardcoded role/module/tenant/branch values added
PM remains final gate
```

---

## 5. Rollback

```txt
Per-file revert:
  git checkout -- architecture/scripts/hermes/lib/<file>

Phase 4 quick disable (no revert):
  set HERMES_DEEP_REASONING_IN_CHAT=false

Phase 5 auto-fallback:
  remove/empty registry_split/domains -> search reverts to prior ranking
```

---

## 6. Not Done / Deferred (next handoff)

```txt
- Phase 5.1: populate per-entry path metadata for registry_split/levels/*.yaml and sensitivity/*.yaml
  (currently aggregate-count stubs only: block-default=158, restricted=633, etc.). Code is ready to
  consume per-path entries once present; this is data-entry work (PM/batch script), no Hermes code change needed.
- runAdvisorLoop multi-stage in /v1/chat is now wired but default OFF (HERMES_ADVISOR_IN_CHAT) to control cost/latency.
- Automatic learning-casebook append from critic failures (G-D) — still manual.
- Real Telegram live re-test by PM (runtime smoke deferred).
```

## 6b. Remaining-work follow-up (completed 2026-06-07 post-audit)

```txt
DONE 2.1 — follow-up-aware gates (smallTalk/topicIntro/ambiguous inherit prior locked topic)
DONE 2.2 — general path tries limited project-context retrieval before pure LLM
DONE 3.1 — density-based scoring normalization (signal-per-size + coverage + log-dampened frequency)
DONE 4.1/4.2/4.3 — runAdvisorLoop wired to /v1/chat + /api/ask for high/execution complexity, behind HERMES_ADVISOR_IN_CHAT (default off)
DONE 5.2 — retrieval_policy enforced at search time (registry block → drop)
DONE 5.3 — sensitivity category metadata loaded (aggregate; per-path deferred to 5.1)
DONE 5.4 — hard_blocks loaded from domain registry as single source
DONE 5.5 — PROJECT_PROFILES externalized to config/project-profiles.json (overlay + fallback)
DONE 5.8 — PIPELINE_PRESETS externalized to config/pipeline-presets.json (overlay + fallback)
STILL OPEN 5.1 — per-path metadata population (data-entry, not code)
Tests: 235 PASS, typecheck clean.
```

---

## 7. Recommended Next Step for PM

```txt
1. Review this handoff + plan ledger.
2. If acceptable, commit as one reviewed change set (Hermes-only).
3. Live-test via Telegram /ask with: asisten owner, C013->C016, "apa itu pos", a deep design question.
4. Decide whether to proceed to config de-hardcode batch.
```
