# MCP Routing Simplify Proposal — 3 Lanes (Agent-Facing)

**Status:** Phase A landed (additive `lane` + `oneLiner` on `detect_signal`) — 2026-08-06  
**Date:** 2026-08-06  
**Context:** PM feedback that 5-tier signal routing (LIGHT / MEDIUM / HEAVY / CRITICAL / MECHANICAL) feels overcomplicated for agents, while production anti-halu + worker-first must stay.

**Sources read:** `architecture/src/lib/tools/signal-detector.ts`, `AGENTS.md` §1, `docs/mcp/MCP_HAPPY_PATH.md`, synthesize `worker_first` hard-block, `preferredTools` / `avoidDirectLlm` contract.

---

## 1. Honest critique — what’s good vs what’s overkill

### What’s good (keep the *intent*)

| Strength | Why it matters |
| -------- | -------------- |
| **Worker-first hard boundary** | `isWorkerFirstTier` + `synthesizeWorkerFirstRefusal` block chat-essay “audits” and “selesaikan fitur”. This is the anti-halu spine — not optional UX sugar. |
| **`preferredTools` + `avoidDirectLlm`** | Already the right agent API. Agents that honor these two fields don’t need to memorize five enums. |
| **Separate mechanical path** | Analysis (composer) ≠ physical write (executor). Mixing them is how agents claim “done” without patches/jobs. |
| **CRITICAL gates** | `action_gate` + `mission_boundary_check` before high-risk work is real safety, not ceremony. |
| **Pipeline deliverable** | `job_status` + artifacts + `evidence_inspect` (+ optional `memory_checkpoint`) beats a long chat synthesis. |

### What’s overkill (agent-facing)

| Pain | Why it’s ribet |
| ---- | -------------- |
| **Five named tiers in every doc** | Agents must map LIGHT→MEDIUM→HEAVY→CRITICAL→MECHANICAL *and* remember tool tables. Cognitive load is high; behavior clusters into ~3 actions anyway. |
| **LIGHT vs MEDIUM as separate *routing identities*** | Both allow direct/LLM chat path (`avoidDirectLlm: false`). Difference is “answer now” vs “compose + synthesize once” — a nuance, not a second product mode. |
| **HEAVY vs CRITICAL as separate *lanes*** | Both are composer workers with `avoidDirectLlm: true`. CRITICAL only adds gates + PM gate handler. That’s a *modifier inside analyze*, not a fifth top-level mode agents must choose. |
| **Docs duplicate the enum** | `AGENTS.md` §1, Happy Path, schema text, and handler notes all restate the same 5-row table. Agents skim and still pick `synthesize` for HEAVY. |
| **`handler` field is expert-facing** | `nous_direct` / `nous_composer_single` / `composer_chain_pm_gate` etc. are useful internally; agents should not reason about them. |

**Verdict:** Keep 5 tiers *internally* for rules, policy, and hard-blocks. Collapse *agent-facing* guidance to 3 lanes that map 1:1 to “what tool family do I call?”

---

## 2. Proposed agent-facing model — **3 lanes** (recommended)

Internal `SignalTier` stays as today (`SIGNAL_LIGHT` … `SIGNAL_CRITICAL`, plus `SIGNAL_CACHED`). Agents primarily see:

```txt
lane            ∈ { chat | analyze | execute }
preferredTools  string[]   # already shipped
avoidDirectLlm  boolean    # already shipped
oneLiner        string     # new additive instruction (proposed)
```

### Mapping (internal → agent)

| Internal tier | Agent `lane` | `avoidDirectLlm` | Agent action (one glance) |
| ------------- | ------------ | ---------------- | ------------------------- |
| `LIGHT`, `MEDIUM` | **`chat`** | `false` | Answer direct **or** `compose_context` + `synthesize_with_role` (single Q&A). Escalate multi-file/audit/feature → `analyze` / `execute`. |
| `HEAVY`, `CRITICAL` | **`analyze`** | `true` | Composer only: `composer_chain` / `parallel_composer_chain`. CRITICAL: run `action_gate` + `mission_boundary_check` first (still in `preferredTools`). Never synthesize alone. |
| `MECHANICAL` | **`execute`** | `true` | Executor only: `executor_pool` / `executor_dispatch` (+ PM gates). Analysis needed first → `analyze`, then `execute` separately. |
| `CACHED` | *(reuse)* | `false` | Return/reuse cached result; no new heavy path. Optional: treat as `chat` with empty tools. |

### Recommended 3-lane table (agent cheat sheet)

| Lane | When | Allowed | Forbidden |
| ---- | ---- | ------- | --------- |
| **`chat`** | Greeting, short Q&A, single-perspective explain | Direct answer; `compose_context` + `synthesize_with_role` | Using synthesize for multi-file review / audit / “selesaikan fitur” |
| **`analyze`** | Review, audit, multi-role plan, high-risk domain analysis | `composer_chain` / `parallel_composer_chain`; gates when CRITICAL; poll `job_status` | `synthesize_with_role` as substitute; claiming PASS from chat essay |
| **`execute`** | Mechanical patch/commands (PM-gated) | `executor_pool` / `executor_dispatch`; poll `job_status` | Chat “I’ll edit it”; analyze-only tools as if they wrote files |

### Example `oneLiner` strings (proposed)

| Lane | Example `oneLiner` |
| ---- | ------------------ |
| `chat` | `Chat lane: answer direct or compose+synthesize once; escalate multi-file work.` |
| `analyze` | `Analyze lane: composer workers only; honor preferredTools (gates if listed); do not synthesize.` |
| `execute` | `Execute lane: executor only with pmApproved/allowedFiles; poll job_status.` |

Agents that only read `lane` + `oneLiner` + `preferredTools` should route correctly without opening the 5-tier table.

---

## 3. Migration — additive, non-breaking

### Phase A (code — later, small)

On `detect_signal` / `SignalDetectionResult`, add fields only:

```ts
lane: 'chat' | 'analyze' | 'execute';  // derived from tier
oneLiner: string;                       // short agent instruction
// keep: tier, handler, preferredTools, avoidDirectLlm, reason, ...
```

Derivation sketch (no behavior change):

```ts
function laneFor(tier: SignalTier): 'chat' | 'analyze' | 'execute' {
  if (tier === 'SIGNAL_MECHANICAL') return 'execute';
  if (tier === 'SIGNAL_HEAVY' || tier === 'SIGNAL_CRITICAL') return 'analyze';
  return 'chat'; // LIGHT, MEDIUM, CACHED
}
```

- **Do not** remove or rename `tier` / `handler` / enum values.
- **Do not** change `isWorkerFirstTier` or synthesize hard-block conditions (still HEAVY+CRITICAL+MECHANICAL).
- Tests: assert `lane` mapping + existing `preferredTools` / refusal tests stay green.

### Phase B (docs — optional, after Phase A ships)

1. `AGENTS.md` §1: replace 5-row signal table with 3-lane table; keep one footnote: “internal tier still returned for compatibility.”
2. `MCP_HAPPY_PATH.md` step 3: “Work by **lane**” instead of five bullets.
3. Schema description for `detect_signal`: lead with `lane` / `oneLiner`; mention tier as internal.

### Compatibility

| Consumer | Impact |
| -------- | ------ |
| Existing agents reading `tier` | Unchanged |
| New / updated AGENTS | Prefer `lane` |
| Hard-block + ToolPolicy | Still keyed on `tier` |
| Happy path / evidence / memory | Unchanged contracts |

---

## 4. Optional later — collapse AGENTS to 3-lane table

When PM accepts this proposal and Phase A lands:

- §1 Preflight becomes: call `detect_signal` → honor `lane` + `preferredTools` + `avoidDirectLlm` (+ `oneLiner`).
- Worker-first sentence becomes: “`analyze` / `execute` → workers only; `synthesize` hard-blocked when `avoidDirectLlm`.”
- Keep CRITICAL behavior as: “if `preferredTools` includes gates, call them before composer” — no need for a fourth lane name.

Do **not** rewrite the whole routing guide in the same PR as the additive fields unless PM asks.

---

## 5. What NOT to remove

These stay production-critical — simplification must not touch them:

| Keep | Why |
| ---- | --- |
| **Hard-block `synthesize_with_role` on analyze/execute tiers** (`worker_first`, no LLM) | Prevents anti-halu regression; MEDIUM/`chat` only for synthesize |
| **`avoidDirectLlm` + `preferredTools`** | Already the right contract; lanes are a thin label on top |
| **`job_status` as default poll** | Async truth; not_found ≠ success; estimated % ≠ completion |
| **`evidence_inspect` freshness gate** | Promote ≠ forever-true; current_state needs `repo_*` |
| **CRITICAL gates inside analyze** | `action_gate` / `mission_boundary_check` remain in preferredTools |
| **Executor PM gates** | `pmApproved` + `approvalScope` + `allowedFiles` |
| **Internal 5-tier enum + rules engine** | Compatibility + precise policy (`deriveToolPolicy`, mechanical vs heavy) |
| **Anti-halu Core** | `critique_answer`, `retrieval_failure_message` — never soft-deprecate |

---

## 6. Non-goals (this proposal)

- No collapsing MECHANICAL into HEAVY (different tool family).
- No removing LIGHT/MEDIUM distinction internally (token/policy caps still useful).
- No implementing lane fields in this change set (proposal + WORKSPACE note only).
- No soft-deprecating composer/executor/status/evidence tools.

---

## 7. Recommendation for PM

**Approve 3-lane agent UX** (`chat` / `analyze` / `execute`) as additive fields on `detect_signal`, keep 5-tier internals, then optionally shrink AGENTS/Happy Path tables.

**Lebih baik karena…** Agents only need one question — chat, analyze, or execute — while worker-first hard-blocks, preferredTools, gates, `job_status`, and `evidence_inspect` stay the same production spine; five names become an internal implementation detail instead of a memorization tax.

---

*Refs:* `signal-detector.ts` (`routingHintsFor`, `isWorkerFirstTier`, `synthesizeWorkerFirstRefusal`), `AGENTS.md` §1, `docs/mcp/MCP_HAPPY_PATH.md`, `architecture/src/mcp/tool-handlers.ts` synthesize hard-block.
