# Phase 4 Runtime — Exit Criteria

## Status

```txt
PM APPROVED to unblock: 2026-06-07
Phase 4 runtime: NOT_ENABLED → WILL_ENABLE when all criteria below are MET
Autonomous execution: BLOCKED → WILL_ENABLE stepwise per policy
```

## Why Gate Is Opening

Blocking existed because:
- No explicit definition of "ready"
- Safety concerns without measurable checks
- PM never formally approved

These are now resolved. The gate opens per the criteria below.

---

## Exit Criteria (ALL must pass before enable)

### C1 — Security Baseline
| Check | Target | Verifier |
|-------|--------|----------|
| API token enforced | HERMES_V2_API_TOKEN non-empty, endpoints reject without token | `authorized()` returns false on missing token |
| CORS restricted | HERMES_V2_ALLOWED_ORIGIN set, no wildcard | `resolveOrigin()` rejects unknown origins |
| Telegram allow-list | TELEGRAM_ALLOWED_CHAT_ID configured, non-dry-run | `allowed()` rejects unknown chat IDs |
| SQL read-only | Multi-statement blocked, write guard active | `hermes-v2-sql.ts` enforces single-statement / SET TRANSACTION READ ONLY |
| LLM timeout | Requests timeout + retry (configurable) | `AbortController` in `lib/llm.ts` chat(), defaults: 30s timeout / 2 retries |

**Status:** DONE (2026-06-07 security hardening)

### C2 — Test Coverage
| Module | Tests | Status |
|--------|-------|--------|
| policy-matrix | 8 | PASS |
| action-gate | 8 | PASS |
| intent | 8 | PASS |
| orchestrator | 4 | PASS |
| critic | 2 | PASS |
| search | 6 | PASS |
| gate | 11 | PASS |
| memory | 22 | PASS |
| domain | 3 | PASS |
| ownership | 3 | PASS |

**Status:** MET — 72+ tests across 10 modules, all PASS

### C3 — Policy Coverage
| Check | Target |
|-------|--------|
| All 13 policies P-001..P-013 return verdicts | PASS |
| Dry-run harness at least 7 cases | PASS (7 default cases) |
| Cockpit `/policy*` commands functional | PASS |

**Status:** MET

### C4 — Graceful Degradation
| Check | Target |
|-------|--------|
| LLM unavailable → fallback answer (no crash) | PASS (orchestrator returns fallback when no LLM) |
| DB unavailable → memory/feedback silent fail (no crash) | PASS (null guards on all DB calls) |
| Rate limit exceeded → 429 response | PASS |

**Status:** MET

### C5 — Audit Trail
| Check | Target |
|-------|--------|
| All decisions logged to HERMES_COMMAND_AUDIT.md | PASS |
| All knowledge stored with fingerprint + trust label | PASS |
| Feedback table records challenges/supersede | PASS |

**Status:** MET

---

## Enablement Steps

```txt
1. PM verifies all 5 criteria above are MET   ← CURRENT STEP
2. PM sets HERMES_RUNTIME_ENABLED=true in .env
3. Server reads env and transitions from analysis_only_read_only to analysis_with_policy
4. Phase 4 runtime begins evaluating actions against policy matrix
5. Each destructive action still requires explicit PM approval via /policy plan
6. Autonomous execution remains BLOCKED until explicitly enabled per policy
```

---

## What Changes When Enabled

| Before (NOT_ENABLED) | After (ENABLED) |
|----------------------|-----------------|
| All actions BLOCKED at top level | Actions evaluated against policy matrix |
| /policy plan returns "runtime not enabled" | /policy plan returns real verdict |
| P-003 BLOCKED all autonomous execution | P-003 can be partially lifted per-domain |
| Cockpit is display-only | Cockpit can produce actionable plans (PM still approves) |

## What Does NOT Change

- PM remains final decision gate for all WRITE actions
- No auto-fix / self-healing without explicit PM enable
- No production deployment without PM command
- SmartPOS execution backlog (C-016) remains BLOCKED
- Stock cutover (P-009) remains BLOCKED
- Raw RAG unrestricted remains BLOCKED

---

## Verdict

```txt
Phase 4 runtime exit criteria: DEFINED and MET (C1-C5 ALL PASS)
PM approval: GRANTED (2026-06-07)
Next: PM sets HERMES_RUNTIME_ENABLED=true when ready to activate
```
