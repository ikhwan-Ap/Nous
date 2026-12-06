# Nous doc revisions — proposed (draft for the docs WP)

**Author:** Randomx (read-only review) · **Date:** 2026-12-07 (Asia/Jakarta)
**Base:** `/workspace/nous-live/Nous` @ `45a751a` (branch `gemini/agy-harness`, includes PR #17 `044d98d`: Cursor ACP desk kept, Antigravity dropped). Nothing in that tree was edited.
**Line numbers** are at that HEAD. Every `old` block below was machine-checked as an exact substring at the stated line (see "Verification" at the end).
**Authority:** Adit's two decisions of 2026-12-07 —
- **A1** Nous is *caller of record* for its own semantic lane: it may store provider keys in the OS keychain (Windows Credential Manager / macOS Keychain / Linux Secret Service; never a plaintext file; UI/API show only a `configured` boolean) and may choose models. Jev/K2 = an LLM lane in the K2/K3 slot, with a labeled calibration set + deterministic prefilter.
- **A2** Permissions auto-allow inside the workspace folder and deny outside, decided by the host / ACP client (never Nous core, MCP, or the TS lifecycle services). Permission decisions are never stored raw in `nous_events`; only bounded facts.

**Still-valid guardrails kept verbatim in spirit:** no raw prompt/transcript/stdout/stderr/source body in durable state; bounded facts only; candidates only (`authorityGranted=false`); fail closed when no binding; no OpenAI-compatible gateway *served by* Nous; no live provider/model discovery; no silent failover (see Q1).

**Conventions:** IDs are kept (D10, B1, R15, K2…). Superseded text is marked `Superseded 2.3` in the new wording. Proposed module names (`credential-store.ts`, `k2-model-selection.ts`, `permissions.rs`) are placeholders; WP-09/10 may rename, guards reference them via one constant.

**Facts this draft rests on (checked at HEAD):**
- D10 claims "provider URLs/API keys … absent" but `architecture/src/lib/knowledge/k2-jev-adapter.ts:45` already does `fetch(endpoint…)` with a Bearer token from `NOUS_K2_JEV_TOKEN` (`k2-adapter-config.ts:18,29`; README:100). **No guard enforces D10's wording** — the doc is already false vs reality.
- Non-test `fetch(` in `architecture/src`: only `routes/control-room-routes.ts:47,56` (n8n), `lib/browser/engine.ts:83` (loopback CDP), `lib/knowledge/k2-jev-adapter.ts:45`.
- `src-tauri/src/acp.rs:70`: Grok profile runs `grok agent --always-approve stdio` → Grok never sends `session/request_permission`, so A2 cannot apply to Grok today.
- `acp.rs:1282 permission_result` / `:1321 path_in_workspace`: lexical only (no canonicalize ⇒ symlink escape passes), any `X:` second char is rejected even when inside cwd (Windows absolute paths inside the workspace are denied), relative paths always `true`, pathless requests default allow (`unwrap_or(true)`, cited in the Dec 6 cross-check).
- Permission decisions currently go only to the UI (`acp.rs:973` `kind: "permission"`, `src/lib/acp-desk.ts:150`); `ACP_ACTIVITIES` (`architecture/src/lib/integrations/acp-activity.ts:20-28`) has no permission activity; `KEYS` (`:36-39`) is a closed set and unknown keys are refused (`:88-89`).
- The four target docs contain **no** mention of Antigravity, ACP, Grok or Cursor desk (README:40-100 does for ACP/Grok/Cursor). DoD/PRD/AGENTS are silent on the ACP desk → H0-ACP section proposed.
- Doc-content guards to respect: `architecture/src/__tests__/guards/acceptance-harness-guard.test.ts:1030-1058` requires every one of AGENTS.md, README.md, DoD, PRD, MASTER_PLAN, LIVING_ARCHITECTURE to keep `synthetic semantic fixtures`, `<N> migrations`, `7a99e0fd05a2ad30243153d2e92ac867cfe86c02`, `0/20`, `20 degraded`, `P0=4`, `P2=0`, `activationEligible … false`; `legacy-branding-docs-removed.test.ts` bans legacy-brand words in docs. Do not touch those strings when tidying.

---

## 1. NOUS_DEFINITION_OF_DONE.md (`docs/product/NOUS_DEFINITION_OF_DONE.md`)

### DoD-1 — header version (lines 4–5)
Reason: §11 protocol requires Version/Updated change; log already has 2.2.
```old
**Version:** 2.2
**Updated:** 2026-09-09
```
```new
**Version:** 2.3
**Updated:** 2026-12-07
```

### DoD-2 — Authority and execution (line 124)
Reason: "Hosts own … models" is no longer absolute under A1 (Nous picks the model for its own K2/Jev lane) and A2 names who decides permissions. Harness-driven work keeps host-owned model loop.
```old
- [ ] Hosts own execution, permissions, cancellation, models, native tools, and isolation.
```
```new
- [ ] Hosts own execution, cancellation, native tools, and isolation. A coding harness owns its own model/tool loop; Nous never runs one for it.
- [ ] Permission decisions belong to the host side: the Tauri/Rust ACP client (or the harness's native prompt) decides, never Nous core, the MCP surface, or the TypeScript lifecycle services. Nous may record bounded facts about a decision (see H0-ACP) and nothing else.
- [ ] For lanes Nous itself calls (K2/K3 Jev lane, B1), Nous is the caller of record: it may choose the model and holds the provider credential reference, under B1's bounds. No other lane gains a model call.
```

### DoD-3 — Privacy and boundedness (line 131)
Reason: keychain-held keys are not "durable lifecycle state"; spell out where a key may live and the only network crossing.
```old
- [ ] Raw prompt, transcript, stdout, stderr, source bodies, credentials, and secrets are absent from durable lifecycle state, memory, canonical evidence, corpus rows, PostgreSQL result JSON, and Git, and do not cross a network boundary by default.
```
```new
- [ ] Raw prompt, transcript, stdout, stderr, source bodies, credentials, and secrets are absent from durable lifecycle state, memory, canonical evidence, corpus rows, PostgreSQL result JSON, and Git, and do not cross a network boundary by default. The one sanctioned exception is a provider key read from the OS credential store (or its named environment override) and sent only as the authorization header to its own declared B1 endpoint; it is never written to a file, row, log, evidence, projection, error message, or API response. Raw permission requests (paths, commands, tool titles, option ids) are likewise absent from `nous_events`.
```

### DoD-4 — D3 harness ownership (line 181)
Reason: scope the sentence to harness-driven tasks so B1's Nous-called lane does not contradict it.
```old
- [ ] The selected harness owns its native model/tool loop, permissions, process cancellation semantics, and isolation; Nous owns canonical orchestration identity and lifecycle.
```
```new
- [ ] For harness-driven tasks the selected harness owns its native model/tool loop, process cancellation semantics, and isolation, and the host adapter owns permission decisions; Nous owns canonical orchestration identity and lifecycle. Nous-called semantic lanes are governed by K2 and B1, not by this row.
```

### DoD-5 — D7 caller bounds (line 224, fragment)
Reason: clarify that "callers cannot supply … credential" means the Continue/IPC caller; operator-declared bindings are a separate, dedicated surface.
```old
Callers cannot supply arbitrary command, executable, root, environment, model/provider setting, credential, or native handle.
```
```new
Callers cannot supply arbitrary command, executable, root, environment, model/provider setting, credential, or native handle. Operator-declared B1 bindings are set only through the dedicated settings surface and never ride a Continue/start request.
```

### DoD-6 — D10 provider/key criterion (line 268) — **main conflict**
Reason: current text says provider URLs/API keys and direct inference are absent; reality (`k2-jev-adapter.ts:45`) and A1 contradict it. ID D10 kept; the criterion is split so what stays forbidden stays guarded, and what is now allowed is confined. The old wording is marked superseded, not silently deleted.
```old
- [ ] Provider/account/model discovery, aliases/lineups/selection/routing, direct inference, provider URLs/API keys, branded/OpenAI-compatible gateways, and neutral compatibility wrappers are absent from Nous-owned runtime, UI, contracts, and configuration.
```
```new
- [ ] **Superseded 2.3 (2026-12-07):** the 2.2 wording ("direct inference, provider URLs/API keys … absent") is replaced by the three criteria below and by B1. Historical text is in the 2.2 change-log row.
- [ ] Live provider/account/model discovery, model ranking or price/latency routing, aliases/lineups, branded or OpenAI-compatible gateways *served by Nous*, and neutral compatibility wrappers remain absent from Nous-owned runtime, UI, contracts, and configuration. Nous is not a gateway for anyone else.
- [ ] Direct inference exists only for the declared K2/Jev lane (B1): exactly one outbound client module under `architecture/src/lib/knowledge/`; provider URLs come only from operator-declared binding configuration, never source constants; provider keys live only in the OS credential store (or the named env override) behind one credential module, and never in a file, database row, log, evidence, projection, error message, or API response (UI/API return only a `configured` boolean).
- [ ] Model selection is confined to one module and chooses only among model ids the operator declared or a checked-in static list; it performs no network discovery. Nous is the caller of record for that lane, and every call writes a payload-free receipt (B1).
```

### DoD-7 — status table D10 row (line 88, tail)
Reason: record the re-scope without changing the `[~]` status.
```old
and broader website/release acceptance remain open |
```
```new
and broader website/release acceptance remain open. The provider/key boundary was re-scoped at 2.3 (A1): direct inference is allowed only through the B1 binding and guarded by the confinement tests listed in the guard-change plan; until those land, `k2-jev-adapter.ts` is unguarded reality, not accepted scope |
```

### DoD-8 — K2: insert after line 312 ("Model failure, malformed output…")
Reason: Jev is now an LLM lane; it needs its own acceptance (calibration + prefilter) so "LLM cannot close acceptance" (§9) stays true.
```new
- [ ] The Jev/System One lane is an LLM in the K2/K3 slot behind the existing `K2SemanticAdapter` seam, called by a Nous worker (Nous is caller of record, B1). It proposes candidates only; all K2 bounds above apply unchanged (`authorityGranted=false`, no trust/audience/approval/publication selection).
- [ ] A deterministic prefilter runs before any model call and settles ineligible or low-value jobs with a stable noop reason and no model execution; only jobs that pass it reach the model.
- [ ] A versioned labeled calibration set (metadata-only, no raw source bodies in Git) measures the lane against the prefilter alone: per-class precision/recall and an operator-stated minimum. Below the minimum, or with no set present, the lane stays disabled and fails closed. The calibration result is recorded as a digest-bound receipt, not as acceptance by itself.
```

### DoD-9 — status table: add rows after K5 row (insert after line 95)
Reason: B1 and the ACP desk have no capability row at all.
```new
| B1 — Operator-supplied inference credentials (BYOK) | `[ ]` | Re-scoped 2.3: Nous is caller of record for the Jev lane; keys in OS keychain; one outbound module; confinement guards not yet written. `k2-jev-adapter.ts` exists with env-only token and no keychain, receipts, or calibration set |
| H0-ACP — ACP desk (Grok Build, Cursor Agent) | `[~]` | Rust ACP client drives `grok agent stdio` / `cursor-agent acp`; Antigravity removed at `044d98d` (PR #17). Permission policy is lexical only (`acp.rs:1321`), Grok runs `--always-approve` (`acp.rs:70`), no permission facts reach `nous_events`; real-CLI permission proof absent |
```

### DoD-10 — B1 intro (line 371)
Reason: the caller-of-record decision is now ratified; the "no criterion may be marked" gate changes to "marked only with the new proof".
```old
Checkpoint two, per PRD §6.2. No criterion below is marked, and none may be marked before the caller-of-record decision named in PRD R15 is ratified — that decision determines whether B1's outbound criteria bind a Nous worker or a host adapter, so marking any of them first would record a gate against an unbuilt architecture. Every criterion here is unstarted; this section is scope, not progress.
```
```new
Checkpoint two, per PRD §6.2. The caller-of-record decision named in PRD R15 was ratified on 2026-12-07: **Nous is the caller of record** for its own K2/Jev lane (a Nous worker makes the outbound call; it is not delegated to a host adapter). Criteria below bind that worker. Every criterion is still unstarted; this section is scope, not progress, and none may be marked from the existing `k2-jev-adapter.ts` alone.
```

### DoD-11 — B1 binding contract (line 373)
Reason: "Nous never chooses / one model / no fallback" conflicts with A1. Replaced by a frozen binding that names a bounded model choice. **Fallback is deliberately left as an open decision (Q1).**
```old
- [ ] The binding contract is frozen before any outbound code: exactly one endpoint, one model identifier, and one credential *reference*. There is no provider list, model list, alias, lineup, ranking, routing rule, fallback, or retry-onto-a-different-target. A caller supplies no endpoint, model, credential, or header.
```
```new
- [ ] The binding contract is frozen before any outbound code: one endpoint, one declared model identifier per call, and one credential *reference* in the OS credential store. Model choice is made by one confined module from operator-declared or checked-in ids; there is no network discovery, ranking, price/latency routing, alias, or lineup. A caller supplies no endpoint, model, credential, or header. **Superseded 2.3:** "exactly one model identifier" and "Nous never chooses".
- [ ] **No silent failover.** A call is made against one binding. Retrying the same binding is bounded (ceiling in the contract). Moving to a different endpoint, credential, or model is not allowed unless it is an explicit, operator-visible, receipted event. *Whether that explicit switch is allowed at all is an open decision for Adit (Q1); until he decides, the default is: not allowed.*
```

### DoD-12 — B1 secret handling (line 374)
Reason: say where the key lives, and that only a boolean is exposed.
```old
- [ ] The secret value never reaches PostgreSQL, Git, memory, logs, evidence, projections, error messages, or any API response. Read paths return only the reference and a bounded presence/validity state. A dedicated forbidden-sink scan covers the secret the way the existing scans cover prompts and transcripts.
```
```new
- [ ] The secret value never reaches PostgreSQL, Git, memory, logs, evidence, projections, error messages, any API response, or any plaintext file (no `providers.secrets.json` or equivalent). It lives only in the OS credential store — Windows Credential Manager, macOS Keychain, or Linux Secret Service — read through one credential module, or in the explicitly named environment override (precedence: Q2). Read paths and the UI return only the reference and a `configured` boolean plus a bounded validity state, never a value, prefix, length, or hash. A dedicated forbidden-sink scan covers the secret the way the existing scans cover prompts and transcripts. Where no credential store exists (headless Linux), the lane fails closed or uses the env override; there is no file fallback (Q3).
```

### DoD-13 — B1 invalid binding (line 376)
Reason: removes the absolute "never substitutes" so Q1 stays open instead of being pre-decided.
```old
- [ ] A declared-but-invalid binding (revoked key, unreachable endpoint, refused model) degrades to the same closed failure as absence and never silently substitutes another target or credential.
```
```new
- [ ] A declared-but-invalid binding (revoked key, unreachable endpoint, refused model) degrades to the same closed failure as absence. It never *silently* substitutes another target, credential, or model; any permitted substitution is governed by the explicit-switch rule above (Q1).
```

### DoD-14 — B1 outbound body (line 377)
Reason: A1 allows the model id to be Nous-chosen; the body assertion still pins exactly what leaves.
```old
- [ ] What crosses the network is exactly the frozen K2 capsule plus the declared model identity — no raw prompts, transcripts, source bodies, command output, or secrets. Proven by asserting the serialized outbound body against the frozen contract, not by reviewing the call site.
```
```new
- [ ] What crosses the network is exactly the frozen K2 capsule plus the chosen model identity (body) and the authorization header — no raw prompts, transcripts, source bodies, command output, or other secrets. Proven by asserting the serialized outbound body and header set against the frozen contract, not by reviewing the call site.
```

### DoD-15 — B1 receipts + live acceptance + proof (lines 378, 380, 382) and new bullets after 380
Reason: receipts already say "declared model identifier" → "chosen"; live acceptance must include calibration + keychain.
```old
- [ ] Per-call receipts persist binding identity, capsule digest, declared model identifier, provider-reported usage counts where the provider returns them, and outcome. Receipts carry no payload. Usage the provider does not report is recorded as absent, never estimated.
```
```new
- [ ] Per-call receipts persist binding identity, capsule digest, chosen model identifier, the reason code of the model choice, provider-reported usage counts where the provider returns them, and outcome. Receipts carry no payload and no credential material. Usage the provider does not report is recorded as absent, never estimated.
```
Insert after line 380 (the last bullet):
```new
- [ ] Keychain round trip is proven on each supported OS family with the real credential store (Windows Credential Manager, macOS Keychain, Linux Secret Service where present): set, read-through-module, configured-boolean, delete; the absent-store case fails closed and is proven separately.
- [ ] The Jev lane runs only after its deterministic prefilter and passes its calibration threshold (K2); a lane below threshold or without a calibration set is disabled, not degraded to a different model.
```
```old
**Proof:** frozen contract tests, absent/invalid/refused-path tests, an outbound-body assertion against the frozen capsule shape, a secret-specific forbidden-sink scan across PostgreSQL/logs/evidence/responses, cross-project isolation tests, and one guarded-cluster live-binding acceptance. Until the last of these exists, R15 stays Post-MVP and no paid claim may be made.
```
```new
**Proof:** frozen contract tests, absent/invalid/refused-path tests, an outbound-body and header assertion against the frozen capsule shape, a secret-specific forbidden-sink scan across PostgreSQL/logs/evidence/responses and every file the product writes, source-confinement guards (one outbound module, one credential module, one model-selection module), cross-project isolation tests, a real credential-store round trip, calibration/prefilter tests, and one guarded-cluster live-binding acceptance. Until the last of these exists, R15 stays Post-MVP and no paid claim may be made.
```

### DoD-16 — H0 permission prompts (line 424)
Reason: this row is the PTY/Claude path; do not let it be read as governing the ACP desk.
```old
Preserve native permission prompts; Escape/Ctrl-C/signals are not assumed equivalent.
```
```new
On the PTY path preserve native permission prompts; Escape/Ctrl-C/signals are not assumed equivalent. (The ACP desk's permission policy is governed by H0-ACP.)
```

### DoD-17 — new section after line 429 (end of "H0 / D1 Tauri host is done when")
Reason: DoD is silent on the shipped ACP desk and on A2. New ID `H0-ACP`; no existing ID changes.
```new

### H0-ACP — ACP desk is done when

Scope: the Rust ACP client that drives `grok agent stdio` and `cursor-agent acp` (`src-tauri/src/acp.rs`). The harness set is `grok-build` and `cursor-agent`; `claude-code` is refused by this desk; Antigravity was removed at `044d98d` (PR #17) and must not be reintroduced without a new decision.

- [ ] The Rust host is the ACP client and the only place that answers `session/request_permission`; the policy lives in one module (placeholder `src-tauri/src/permissions.rs`). Nous core, the MCP surface, and TypeScript services contain no permission-answering logic.
- [ ] Policy: a request whose target resolves, after canonicalization, inside the project workspace root is auto-allowed; a target outside is denied. `..` traversal, symlink/junction escape, Windows drive-prefixed and UNC paths, and case/short-name aliases are resolved before the decision. A request whose target cannot be resolved to a path is not auto-allowed (Q5).
- [ ] A harness flag or mode that makes the harness skip permission requests (for example `--always-approve`) is not used for an ACP-desk session, or the same containment is proven another way; otherwise this policy is not in force for that harness (Q6).
- [ ] The renderer/UI cannot change, widen, or bypass the policy; it only displays the decision.
- [ ] `nous_events` receives only a bounded fact per decision: harness, closed tool kind, `decision` (`allowed`|`denied`), closed `reasonCode` (`inside_workspace`|`outside_workspace`|`path_escape`|`unresolved_target`), and an observation id. No path, command, tool title, `rawInput`, option id, or message text. Unknown keys are refused by the activity mapper rather than dropped.
- [ ] Real-CLI proof per supported harness: one allowed in-workspace action, one denied outside-workspace action, one denied symlink/`..` escape, each leaving exactly the bounded fact and nothing else.
- [ ] Rust tests/fmt/clippy, TypeScript checks/build, and independent review pass on the exact candidate.
```

### DoD-18 — Rejection conditions (insert after line 468, "LLM/Graphify/memory closes acceptance;")
Reason: new guarded invariants should reject "done" like the existing ones.
```new
- a provider key reaches any file, database row, log, evidence, projection, error message, or API response;
- model selection or an outbound provider call exists outside its single confined module;
- a permission decision is made outside the host adapter, or a raw permission payload reaches `nous_events`;
```

### DoD-19 — Change log (insert as first row under the table header at line 516; row 2.2 is currently at 517)
Reason: §11 step 2. Also tidy: rows run `2.2, 0.1 … 2.1` (2.2 sits first, out of order) — move 2.2 to the end after 2.1 in the same edit.
```new
| 2.3 | 2026-12-07 | Adit's decisions A1/A2 recorded. D10's provider/key criterion split and the old wording marked superseded; B1 re-scoped (Nous is caller of record, OS keychain, confined model choice, fallback left open as Q1); K2 gains Jev-lane prefilter and calibration criteria; `H0-ACP` and status rows for B1/H0-ACP added; rejection conditions extended; H0 permission-prompt row scoped to the PTY path. No criterion was marked. Antigravity removal (`044d98d`) acknowledged; no document text referenced it. |
```

### DoD-20 — tidy items (no new text needed unless noted)
- Lines 69–76 and "Desktop shell proof ceiling — 2026-09-09" (97–116): dated narrative, PTY/Claude-only. Rename the heading to `### Desktop shell proof ceiling — 2026-09-09 (historical; the ACP desk is tracked under H0-ACP)`. Keep the body.
- Line 420 `### H0 / D1 Tauri host is done when`: add "(PTY path)" → `### H0 / D1 Tauri host is done when (PTY / Claude Code path)`.
- Counts: after the next migration lands, `<N> migrations` must be updated in all six doc surfaces simultaneously (guard `acceptance-harness-guard.test.ts:1030-1058`).

---

## 2. NOUS_LIVING_PRD.md (`docs/product/NOUS_LIVING_PRD.md`)

### PRD-1 — header (lines 4–5)
Reason: PRD version must move with R15 (DoD §11 step 6).
```old
**Version:** 2.1
**Updated:** 2026-09-09
```
```new
**Version:** 2.2
**Updated:** 2026-12-07
```

### PRD-2 — R15 intro, last sentence (line 247)
Reason: "Nous never owns or routes that model loop" stays true for harness work but not for the Jev lane under A1.
```old
Without an operator-supplied credential those lanes run only through a coding host that already holds its own subscription; Nous never owns or routes that model loop.
```
```new
Without an operator-supplied credential those lanes run only through a coding host that already holds its own subscription, or stay unavailable. Nous never owns or routes a *harness's* model loop. For its own Jev/System One lane (K2/K3) Nous is the caller of record: a Nous worker makes the one outbound call, holds the credential reference, and chooses the model under the bounds below.
```

### PRD-3 — R15 credential storage (line 249)
Reason: A1 — keychain, cross-platform, boolean-only UI, no plaintext file.
```old
Under BYOK the operator declares exactly one execution binding: one endpoint, one model identifier, and one credential *reference*. The secret value lives in the operator's own OS credential store or process environment. It is never written to PostgreSQL, Git, memory, logs, evidence, or any projection, and it is never echoed back through an API.
```
```new
Under BYOK the operator declares one execution binding: one endpoint and one credential *reference*; the model identifier is chosen per call by one confined module from operator-declared or checked-in ids. The secret value lives in the OS credential store — Windows Credential Manager, macOS Keychain, or Linux Secret Service — or in an explicitly named process-environment override. It is never written to a plaintext file, PostgreSQL, Git, memory, logs, evidence, or any projection, and it is never echoed back through an API or the UI: those expose only a `configured` boolean and a bounded validity state.
```

### PRD-4 — R15 invariant "Nous never chooses" (line 251)
Reason: this is the sentence A1 reverses. The gateway ban is kept; "never chooses" becomes "never discovers, ranks, or routes", and fallback is not decided here (Q1).
```old
One invariant separates BYOK from the provider/model gateway this repository deleted under P0 and still guards: **Nous never chooses.** It does not discover providers, enumerate or rank models, resolve aliases or lineups, route, load-balance, substitute, or fail over. A declared binding is used exactly as declared or the call is refused. There is no routing table, no compatibility wrapper, and no OpenAI-compatible surface — those stay outside core and deleted. BYOK supplies a credential and binds one execution target; it is not a gateway.
```
```new
One invariant separates BYOK from the provider/model gateway this repository deleted under P0 and still guards: **Nous is a caller, never a gateway.** It does not discover providers over the network, enumerate or rank models, resolve aliases or lineups, load-balance, or route by price or latency, and it serves no OpenAI-compatible surface to anyone. **Superseded 2.2:** "Nous never chooses" — Nous may now choose the model for its own lane, from operator-declared or checked-in ids, in one confined module, and records the choice in the per-call receipt. A call goes to one binding or is refused; **no silent failover** to a different endpoint, credential, or model. Whether an explicit, operator-visible, receipted switch is permitted at all is an open decision for Adit and is not settled by this document. There is no routing table and no compatibility wrapper; those stay outside core and deleted.
```

### PRD-5 — R15 open decision (line 257)
Reason: ratified.
```old
**Open decision, not settled by this document:** whether the outbound call is made by a Nous worker process or delegated to a host adapter that already owns process and credential custody. The first is simpler and makes Nous the caller of record; the second preserves the existing "host owns execution" boundary and reuses the adapter contract. This choice determines which DoD gates apply and must be ratified before implementation begins, not during it.
```
```new
**Decision (ratified 2026-12-07, Adit):** the outbound call is made by a Nous worker process; Nous is the caller of record. Host adapters keep owning harness processes and their own model loops. This choice fixes which DoD gates apply: B1 binds a Nous worker. Still open: cross-provider fallback (Q1), environment-override precedence (Q2), and headless-Linux credential custody (Q3).
```

### PRD-6 — checkpoint table, R15 row (line 285)
```old
Product direction accepted as the settled paid model and scoped as checkpoint two. No contract, no code, no schema, and no gate exists today. The caller-of-record decision (Nous worker vs. host adapter) remains a later implementation decision after integrated desktop acceptance |
```
```new
Product direction accepted as the settled paid model and scoped as checkpoint two. The caller-of-record decision is ratified (Nous worker, 2026-12-07). An env-only Jev adapter (`k2-jev-adapter.ts`) exists without keychain storage, receipts, calibration, or confinement guards; no B1 gate is met |
```

### PRD-7 — checkpoint order, BYOK row (line 297)
```old
| 2 | **BYOK (R15)** | Separate contract and caller-of-record decision before any inference call | Deferred until checkpoint 1c; no gateway scope reopened |
```
```new
| 2 | **BYOK (R15)** | Frozen binding contract, credential-store round trip, confinement guards, and calibration before any production inference call. Caller of record: Nous worker (ratified 2026-12-07) | Deferred until checkpoint 1c; no gateway scope reopened |
```

### PRD-8 — Host adapter row (line 137)
Reason: stale ("Claude CLI") and "credentials" forbidden unconditionally; adapter now also drives ACP harnesses and answers permissions (A2).
```old
| Tauri/Rust host adapter | Owns the installed Claude CLI child process and PTY, fixed launch semantics, bounded input/output frames, interrupt, and native-session mapping | A second model/tool loop, credentials, lifecycle authority, arbitrary shell API, or direct DB mutation |
```
```new
| Tauri/Rust host adapter | Owns the installed harness CLI child process (PTY for Claude Code, ACP client for Grok Build and Cursor Agent), fixed launch semantics, bounded input/output frames, interrupt, native-session mapping, and the permission decision for ACP requests (workspace auto-allow, outside deny) | A second model/tool loop, provider-key custody for the Jev lane (that is the Nous worker's credential module), lifecycle authority, arbitrary shell API, or direct DB mutation |
```

### PRD-9 — Outside core (line 357)
Reason: the list still bans gateways/discovery; "direct inference" and "vaults" need the A1 carve-out, otherwise R15 contradicts it.
```old
- Provider/account vaults, provider/model discovery, model aliases/lineups/selection/routing, direct inference, branded proxies, OpenAI-compatible gateways, and neutral compatibility wrappers preserving those semantics are outside Nous core and are removed rather than retained as advice. R15 (BYOK) does not reopen any of them: it accepts one operator-declared endpoint/model/credential-reference and uses it verbatim. The moment a candidate design needs to *pick* between two providers or models, it has left BYOK and re-entered the deleted gateway, and is refused on that ground alone.
```
```new
- General account/provider vaults, provider/model discovery, model aliases/lineups, price/latency routing, branded proxies, OpenAI-compatible gateways, and neutral compatibility wrappers preserving those semantics are outside Nous core and are removed rather than retained as advice. R15 (BYOK) does not reopen any of them. It permits exactly this: one operator-declared endpoint and credential reference per binding, the key held in the OS credential store (not a general vault), and model selection by one confined module among declared ids for Nous's own K2/Jev lane. The moment a design needs live discovery, ranking, load-balancing, or silent substitution between providers or models, it has left BYOK and re-entered the deleted gateway, and is refused on that ground alone. **Superseded 2.2:** the blanket exclusion of "direct inference" and "selection".
```

### PRD-10 — change log (insert at top of the table, before the 2.1 row at line 438)
```new
| 2.2 | 2026-12-07 | Adit's decisions A1/A2: R15 caller of record ratified (Nous worker), keys in OS credential store, Nous may choose the model for its own Jev lane (fallback left open), host-adapter row updated for ACP harnesses and host-side permission decisions, Outside-core list re-scoped. No capability status advanced. |
```

---

## 3. README.md

### README-1 — permissions boundary (line 174)
Reason: "Nous must not own … credentials, or permissions" is wrong for credentials after A1; permissions are host-side, not "nobody's".
```old
Neither side may cross the line: the harness must not own Nous persistence or lifecycle policy, and Nous must not own a model/tool loop, credentials, or permissions.
```
```new
Neither side may cross the line: the harness must not own Nous persistence or lifecycle policy, and Nous core must not own a harness's model/tool loop or decide permissions. The Tauri/Rust host adapter, acting as the ACP client, decides permission requests (auto-allow inside the workspace folder, deny outside); the MCP surface and TypeScript services never do. Nous holds credentials only for its own Jev lane, in the OS credential store.
```

### README-2 — Tauri host row (line 222)
```old
| Tauri/Rust host (target) | Owned CLI process/PTY, native control transport, local UI IPC | Model/tool loop, permission bypass, credential vault, or lifecycle-policy rewrite |
```
```new
| Tauri/Rust host | Owned CLI process/PTY, ACP client for Grok Build and Cursor Agent, native control transport, local UI IPC, host-side permission policy (workspace auto-allow, outside deny) | Model/tool loop, permission bypass, general credential vault, or lifecycle-policy rewrite |
```

### README-3 — Out of scope (line 375)
Reason: the "credential vault" exclusion was the sentence Adit flagged; keep "general vault / gateway" out, allow the keychain-backed binding.
```old
Nous does not become an OS, terminal emulator, model provider, account manager, credential vault, model-routing gateway, or universal autonomous agent. Provider and model gateway scope was deliberately removed rather than retained.
```
```new
Nous does not become an OS, terminal emulator, model provider, account manager, general credential vault, model-routing gateway, or universal autonomous agent. Provider and model gateway scope was deliberately removed rather than retained. The one exception is narrow: for its own Jev/System One lane Nous stores the operator's provider key in the OS credential store (Windows Credential Manager, macOS Keychain, Linux Secret Service), never in a file, and the UI shows only whether a key is configured.
```

### README-4 — K2 env table, token row (line 100)
Reason: README documents the env path only; once keychain lands the precedence must be stated (placeholder until Q2 is answered).
```old
| `NOUS_K2_JEV_TOKEN` | bearer token | Optional. Sent only as a header, never stored. |
```
```new
| `NOUS_K2_JEV_TOKEN` | bearer token | Optional override. Sent only as a header, never stored. Precedence against the OS credential store: see Q2 (draft default: the credential store wins; the variable is for headless/CI use). |
```

---

## 4. AGENTS.md

### AGENTS-1 — rule 7 (line 28)
Reason: add the keychain and permission-fact boundaries to the data-safety rule.
```old
7. **DB and raw-data safety.** No raw prompts, transcripts, stdout, stderr, source bodies, or secrets in durable lifecycle state, memory, or Git.
```
```new
7. **DB and raw-data safety.** No raw prompts, transcripts, stdout, stderr, source bodies, or secrets in durable lifecycle state, memory, or Git. Provider keys live only in the OS credential store (or the named env override) behind one credential module; never in a file, row, log, or API response. Permission decisions reach `nous_events` only as bounded facts (decision, closed reason code, closed tool kind), never as paths, commands, titles, or raw requests.
```

### AGENTS-2 — host ownership (line 33)
```old
   - Host (Claude Code): owns agent loop, models, native tools, permissions, cancellation semantics, worktrees, and private session state.
```
```new
   - Host (Claude Code, Grok Build, Cursor Agent): owns its agent loop, models, native tools, cancellation semantics, worktrees, and private session state. Permission decisions belong to the host side: the native prompt for a PTY harness, or the Tauri/Rust ACP client for ACP harnesses (workspace auto-allow, outside deny). Nous core, MCP, and TypeScript services never decide permissions.
   - Nous-called lanes: for its own K2/K3 Jev lane a Nous worker is the caller of record (DoD B1): it may choose the model through one confined module and uses a key from the OS credential store. This is not a harness model loop and not a gateway.
```

### AGENTS-3 — Tauri host adapter (line 34, tail fragment)
Reason: "bypassing its permissions is not [permitted]" is fine for PTY; for ACP the adapter *is* the decider, and Antigravity is gone.
```old
Owning that process is permitted; recreating the host's agent/model/tool loop or bypassing its permissions is not.
```
```new
Owning that process is permitted; recreating the host's agent/model/tool loop is not. For the PTY path, bypassing the CLI's native permission prompts is not permitted. For the ACP desk (`grok-build`, `cursor-agent`; Antigravity removed at `044d98d`) this adapter is the ACP client and answers `session/request_permission` itself: allow only targets that canonicalize inside the workspace root, deny the rest, in one module, never from the renderer.
```

---

## 5. docs/plans/contracts/NOUS_TAURI_HOST_ADAPTER_V1.md

### TAURI-1 — lines 40–41
Reason: "provider API calls, credential discovery, permission bypass" — the host still makes no provider calls and discovers no credentials; but the ACP client now decides permissions, so "permission bypass" needs scoping, and ACP is absent from the contract.
```old
Owning the CLI process does not authorize a second Agent/Workflow loop, provider
API calls, credential discovery, permission bypass, or automatic acceptance.
```
```new
Owning the CLI process does not authorize a second Agent/Workflow loop, provider
API calls, credential discovery, permission bypass, or automatic acceptance. This
contract's PTY path never answers permission prompts for the user. The separate
ACP desk is the one place the host decides permissions, under the fixed policy in
§7b (workspace auto-allow, outside deny, in one module); that is a bounded policy,
not a bypass. Provider keys for the Jev lane are held by the Nous worker's
credential module, not by this host.
```

### TAURI-2 — `input` operation row (line 196)
```old
| `input` | `{ text: string }` | Write bounded UTF-8 input to the exact live owned PTY, preserving bytes. No implicit newline or auto-answering permission prompts. Input while busy follows CLI behavior and may queue; do not claim immediate model consumption. |
```
```new
| `input` | `{ text: string }` | Write bounded UTF-8 input to the exact live owned PTY, preserving bytes. No implicit newline or auto-answering permission prompts (PTY path; ACP permission policy is §7b). Input while busy follows CLI behavior and may queue; do not claim immediate model consumption. |
```

### TAURI-3 — insert new §7b after §7a (before `## 8. Acceptance and activation`, line 402)
```new
## 7b. ACP desk permission policy

Applies only to the ACP client (`grok-build`, `cursor-agent`); `claude-code` is refused by that desk. The Rust host decides every `session/request_permission` in one module and the renderer cannot influence the result.

| Input | Decision |
|---|---|
| Target resolves, after canonicalization, inside the workspace root | allow |
| Target outside the root, a `..` escape, a symlink/junction that leaves the root, a UNC/other-drive path, or a Windows short-name alias that resolves outside | deny |
| Target cannot be resolved to a path (for example an opaque command) | not auto-allowed (draft default: deny; Q5) |
| Harness runs with a flag that suppresses permission requests | policy is not in force for that session; do not claim containment (Q6) |

Durable output is a bounded fact only: harness, closed tool kind, `decision`, closed `reasonCode` (`inside_workspace`, `outside_workspace`, `path_escape`, `unresolved_target`), and an observation id, carried by the existing `acp_activity/v1` mapper. Paths, commands, tool titles, `rawInput`, option ids, and message text stay in the window and are never sent to PostgreSQL.
```

---

## 6. Guard tests to change in the same commit

Paths are relative to `architecture/src/` unless stated. "Current" is what exists at `45a751a`; "New" is the assertion to add or change. Sketches are node:test + `readFileSync`, matching the existing guards' style.

**Do not change (still valid; cite so they are not weakened by accident):**
- `__tests__/guards/host-control-registration.test.ts:22-95` (forbidden-field loop at `:76-92`) and `:242-266` — the host-control seam and `ClaudeStartIntent` carry no model/provider/credential/permission/approval field. A1/A2 do not touch this seam (the Jev lane does not ride host control).
- `__tests__/guards/native-admission-registration.test.ts:28` — no endpoint/port/apiKey/credential/password/Bearer at the native admission seam.
- `__tests__/guards/legacy-product-intelligence-removed.test.ts:123-132,186-200` — gateway/vault residue stays deleted (`.env.example` must not match `provider/account vaults`; frontend must not reference `AccountGateway`, `ModelDiscovery`, `NineRouter`).
- `lib/knowledge/__tests__/k2-adapter-config.test.ts:17-21` — unknown kinds (e.g. `openai`) bind nothing; keep (no OpenAI-compatible adapter). If a native Grok-API adapter is added, it is a *new named kind* in the same file and still passes through the one outbound module.
- `lib/knowledge/__tests__/k2-transport.test.ts:182` (`FORBIDDEN_KEY_RE` on capsule/result), `semantic-capsule.test.ts:109,188`, `result-validation.test.ts:268`, `reconciliation-worker.test.ts:151` — capsule/candidate payloads still carry no model/provider/token. The model id and Authorization header travel *outside* the capsule (`k2-jev-adapter.ts:59-64`); keep it that way.

### G1 — `lib/knowledge/__tests__/k2-adapter-config.test.ts:39-68` (jev test)
Current: adapter built with a plain `token: 'secret-token'` and an injected `post`; asserts model/capsuleId in body and `'prompt' in body === false`.
New (change in same commit as the credential module): the token is not a constructor field; it comes from an injected credential reader. Add: the serialized request contains no `token`/`apiKey` key; a thrown credential-read error maps to `binding_unconfigured`; the reader is called once per dispatch.
```ts
test('jev gets its key from the credential reader, never from the body', async () => {
  let seen: { body: string; auth: string | undefined } | undefined;
  const adapter = createJevK2Adapter(
    { endpoint: 'https://jev.example/classify', modelSelector: () => 'system-one' },
    { read: async () => 'sk-test-SENTINEL' },
    async (_e, body, auth) => { seen = { body, auth }; return { proposals: [] }; },
  );
  await adapter.dispatch(request);
  assert.equal(seen?.auth, 'sk-test-SENTINEL');
  assert.doesNotMatch(seen!.body, /sk-test-SENTINEL|apiKey|token|authorization/i);
  await assert.rejects(
    () => createJevK2Adapter({ endpoint: 'https://j.example', modelSelector: () => 'm' },
      { read: async () => { throw new Error('store_unavailable'); } }).dispatch(request),
    /binding_unconfigured/);
});
```

### G2 — NEW `__tests__/guards/provider-egress-confined.test.ts`
Current: nothing. The only non-test `fetch(` in `architecture/src` are the three listed under "Facts" above; D10's "absent" claim is unenforced.
New: whole-tree allowlist, plus a knowledge-dir rule that exactly one file may do network I/O.
```ts
const SRC = new URL('../../', import.meta.url);
const ALLOWED_FETCH = new Set([
  'routes/control-room-routes.ts',   // n8n health, existing
  'lib/browser/engine.ts',            // loopback CDP, existing
  'lib/knowledge/k2-jev-adapter.ts',  // the one provider egress (B1)
]);
test('only the allowlisted files perform network egress', () => {
  const offenders = walk(SRC, { skip: /__tests__|\.test\.ts$/ })
    .filter((f) => /\bfetch\(|node:https?|\bXMLHttpRequest\b|undici/.test(read(f)))
    .map((f) => rel(f)).filter((f) => !ALLOWED_FETCH.has(f));
  assert.deepEqual(offenders, []);
});
test('under lib/knowledge only the Jev adapter does network I/O, and no source embeds a provider URL', () => {
  for (const f of walk(new URL('lib/knowledge/', SRC), { skip: /__tests__/ })) {
    const s = read(f);
    if (!f.endsWith('k2-jev-adapter.ts')) assert.doesNotMatch(s, /\bfetch\(|node:https?/, f);
    assert.doesNotMatch(s, /https?:\/\/(?!(?:127\.0\.0\.1|localhost|example\.))/, `${f}: provider URL constant`);
  }
});
```

### G3 — NEW `__tests__/guards/credential-confinement.test.ts`
Current: no keychain code exists anywhere (`rg keyring|keychain` → only vendored `.t3code-ref/`); `NOUS_K2_JEV_TOKEN` read at `k2-adapter-config.ts:29`; `.env.example` only guarded by `legacy-product-intelligence-removed.test.ts:128`.
New: one credential module; no plaintext key file anywhere; env key names read in one place.
```ts
const CRED = 'lib/security/credential-store.ts'; // placeholder name
test('keychain library is imported only by the credential module', () => {
  for (const f of walk(SRC, { skip: /__tests__/ }))
    if (rel(f) !== CRED) assert.doesNotMatch(read(f), /@napi-rs\/keyring|keytar|from 'keyring'/, rel(f));
});
test('no source reads or writes a plaintext key file', () => {
  const BAD = /providers?\.secrets?|secrets?\.json|credentials?\.json|api[-_]?keys?\.(?:json|txt|env)/i;
  for (const f of [...walk(SRC, { skip: /__tests__/ }), ...walkRust('../../../../src-tauri/src')])
    assert.doesNotMatch(read(f), BAD, f);
  assert.doesNotMatch(read('../../../.env.example'), /(?:API_KEY|TOKEN|SECRET)\s*=\s*\S+/); // keep keys out of the template
});
test('credential env names are read only by the config and credential modules', () => {
  for (const f of walk(SRC, { skip: /__tests__/ }))
    if (![CRED, 'lib/knowledge/k2-adapter-config.ts'].includes(rel(f)))
      assert.doesNotMatch(read(f), /NOUS_K2_JEV_TOKEN|XAI_API_KEY|CURSOR_API_KEY/, rel(f));
});
```
Rust twin in `src-tauri/src/`: a `#[test]` that greps `include_str!` of each `.rs` for the same `BAD` pattern, and that `keyring` is referenced only from the credential module.

### G4 — NEW `routes/__tests__/credential-redaction.test.ts`
Current: nothing returns a key; no route exists.
New: the settings read path returns a `configured` boolean and nothing from the secret; sentinel never appears in any response, error, or captured log.
```ts
test('settings read exposes only a configured boolean', async () => {
  const store = memoryStore({ 'k2.jev': 'sk-test-SENTINEL' });
  const body = JSON.stringify(await readBindingStatus(store));
  assert.match(body, /"configured":true/);
  assert.doesNotMatch(body, /SENTINEL|"(?:token|apiKey|secret|value|length|prefix|hash)"/);
});
test('a failing call never echoes the key', async () => {
  const logs = captureLogs();
  const err = await dispatchWith(memoryStore({ 'k2.jev': 'sk-test-SENTINEL' }), failingPost).catch((e) => e);
  assert.doesNotMatch(String(err) + logs.join('\n'), /SENTINEL/);
  assert.equal(containsBareSecret(String(err)), false); // lib/security/redaction.js
});
```
Add `SENTINEL` to the existing forbidden-sink scan in `__tests__/guards/acceptance-harness-guard.test.ts` (it already scans prompts/transcripts; extend the sink list, same pattern) so a leak into PostgreSQL/evidence fails the guarded acceptance run.

### G5 — NEW `__tests__/guards/permission-policy-host-only.test.ts` + Rust tests
Current: `acp.rs:1282-1333` holds the policy (lexical); nothing stops TS code from growing one; no test for symlink.
New (TS): permission-answering vocabulary exists nowhere under `architecture/src` except the activity mapper's closed fact fields.
```ts
test('no TypeScript service decides permissions', () => {
  const POLICY = /session\/request_permission|workspace_safe|auto[-_]?allow|allowedOutcome|selectedOption|optionId/;
  for (const f of walk(SRC, { skip: /__tests__/ }))
    if (rel(f) !== 'lib/integrations/acp-activity.ts') assert.doesNotMatch(read(f), POLICY, rel(f));
});
test('the Rust policy lives in exactly one module', () => {
  const rs = walkRust('../../../../src-tauri/src').filter((f) => /fn permission_result|fn path_in_workspace/.test(read(f)));
  assert.deepEqual(rs.map(base), ['permissions.rs']); // or ['acp.rs'] if it stays inline
});
```
New (Rust, in the policy module's `mod tests`, using `tempfile`): replaces `path_in_workspace` lexical checks.
```rust
#[test] fn denies_dotdot_symlink_and_unresolved() {
    let ws = tempdir(); let out = tempdir();
    std::os::unix::fs::symlink(out.path(), ws.path().join("link")).unwrap(); // #[cfg(windows)]: junction
    assert!(allows(&ws, "src/a.rs"));                          // inside, relative
    assert!(allows(&ws, &ws.path().join("src/a.rs").to_string_lossy())); // inside, absolute (incl. C:\ on Windows)
    assert!(!allows(&ws, "../x"));                             // traversal
    assert!(!allows(&ws, &out.path().join("x").to_string_lossy()));
    assert!(!allows(&ws, "link/secret"));                      // symlink escape (needs canonicalize)
    assert!(!allows_target(&ws, None));                        // unresolved target is not auto-allowed
}
```
Note it fixes two current defects: `acp.rs:1325` rejects any absolute `X:` path even inside the workspace; `:1321-1333` never canonicalizes.

### G6 — `lib/integrations/__tests__/acp-activity.test.ts` (add) + `lib/integrations/acp-activity.ts:20-28`
Current: `ACP_ACTIVITIES` has no permission kind; closed `KEYS` (`:36-39`) and fail-closed unknown-key refusal (`:88-89`) are exercised for transcript-ish keys.
New: add `permission_decided` → event type `host:permission:decided`, plus fields `decision`, `reasonCode`, `toolKind` in `KEYS`; assert raw material is refused and only closed values pass.
```ts
test('a permission decision is a bounded fact; raw request material is refused', () => {
  const ok = mapAcpActivity({ ...base, activity: 'permission_decided', decision: 'denied', reasonCode: 'outside_workspace', toolKind: 'edit' }, scope);
  assert.equal(ok.ok, true);
  if (ok.ok) assert.deepEqual(Object.keys(ok.envelope.payload).sort().filter((k) => /path|command|title|raw|option|text/i.test(k)), []);
  for (const extra of [{ path: 'src/a.rs' }, { command: 'rm -rf' }, { title: 'x' }, { rawInput: {} }, { optionId: 'allow_once' }, { toolCall: {} }])
    assert.equal(mapAcpActivity({ ...base, activity: 'permission_decided', decision: 'allowed', reasonCode: 'inside_workspace', toolKind: 'read', ...extra }, scope).ok, false);
  assert.equal(mapAcpActivity({ ...base, activity: 'permission_decided', decision: 'maybe', reasonCode: 'inside_workspace', toolKind: 'read' }, scope).ok, false);
});
```
Rust: in `acp.rs` `record()` (`:1188`) the permission call site builds the body from the closed fields only (a unit test asserts the serialized body has exactly those keys).

### G7 — NEW `__tests__/guards/model-selection-confined.test.ts`
Current: `NOUS_CURSOR_MODEL` (README:96) selects a Cursor model on the desk; `NOUS_K2_MODEL` read at `k2-adapter-config.ts:17,28`. Nothing pins where model ids may be chosen.
New: one module chooses the K2 model; the outbound adapter receives a selector, never a literal; no model-id literal in other knowledge files.
```ts
test('K2 model choice lives in one module', () => {
  const SEL = 'lib/knowledge/k2-model-selection.ts'; // placeholder name
  for (const f of walk(new URL('lib/knowledge/', SRC), { skip: /__tests__/ })) {
    if (`lib/knowledge/${base(f)}` === SEL) continue;
    assert.doesNotMatch(read(f), /NOUS_K2_MODEL|\bgrok-[0-9][\w.-]*|\bgpt-[0-9][\w.-]*|\bclaude-[\w.-]+/i, f);
  }
  assert.doesNotMatch(read(SEL), /\bfetch\(|discover|listModels|\/v1\/models/i); // selection never touches the network
});
test('a K2 receipt records the chosen model and a reason code, no payload', () => { /* receipt shape: bindingId, capsuleDigest, modelId, reasonCode, usage?, outcome */ });
```

### G8 — `__tests__/guards/acceptance-harness-guard.test.ts:1030-1058` (doc-content guard)
Current: asserts six doc surfaces (AGENTS, README, MASTER_PLAN, DoD, PRD, LIVING_ARCHITECTURE) all carry `synthetic semantic fixtures`, `<migrationCount> migrations`, the `7a99e0fd…` receipt and the `P0=4 / P2=0 / 0/20` strings.
New: no change to the guard — but every doc edit above must leave those strings intact, and if the docs WP lands with a new migration (WP-07/08 receipts), all six surfaces update `<N> migrations` in the same commit. Optional new doc guard (small): DoD must not contain the phrase `provider URLs/API keys … are absent` outside a line marked `Superseded 2.3`, and B1 must contain `credential store`, `configured` and `No silent failover`.

### G9 — `.env.example` / `legacy-product-intelligence-removed.test.ts:128`
Current: `.env.example` must not match `external-worker|nous-llm|FLOWISE…|provider/account vaults`.
New: unchanged regex; add the key-value assertion shown in G3. Document `NOUS_K2_JEV_TOKEN` only as commented-out and empty.

---

## 7. Open questions for Adit (not decided here)

1. **Fallback across providers/models.** Draft text says *no silent failover* and, until Adit decides, *no explicit switch either*. Options: (a) none ever; (b) explicit, operator-visible, receipted switch to a declared secondary binding; (c) automatic fallback within a declared ordered list. (b)/(c) need DoD-11/-13 and PRD-4 reworded; the draft marks exactly where.
2. **Env override precedence.** `NOUS_K2_JEV_TOKEN` exists today (`k2-adapter-config.ts:29`). Credential store first (safer: env leaks to child processes, `/proc`, crash dumps) or env first (CI/headless friendly)? Draft default: store wins; env is the headless/CI path and must be named explicitly.
3. **Linux headless (this box).** Secret Service needs a D-Bus session and an unlocked keyring; the box probably has neither. Options: lane stays unavailable (fail closed), env-only mode explicitly opted in, or an unlocked `gnome-keyring`/`libsecret` setup. Draft rules out a plaintext file fallback — confirm.
4. **Who touches the keychain.** The outbound call runs in a Node worker (`k2-jev-adapter.ts`), a one-shot CLI that is not a child of Tauri; Rust cannot hand it a key. Options: Node module (`@napi-rs/keyring`) reads and Rust writes via the same service/account naming, or both use one binding. Also confirm the service name constant (`nous`, rebrand-aware).
5. **Pathless/opaque requests (shell commands).** "Auto-allow inside, deny outside" has no answer for an `execute` request with no resolvable path. Draft default: not auto-allowed (deny). Today `permission_result` defaults to allow. Also: are outside-workspace *reads* (system libs, `~/.gitconfig`) always denied?
6. **`--always-approve` for Grok (`acp.rs:70`).** While it stays, A2 is not in force for Grok sessions. Drop the flag (Grok then asks and the host decides), or accept that Grok is unmanaged and say so in the docs?
7. **Model choice scope.** Static checked-in list vs operator-declared ids only; may Nous change the model automatically per job, or only the operator in settings? Draft: no network discovery either way.
8. **Harness keys.** PLAN.md:295 lists `XAI_API_KEY`/`CURSOR_API_KEY` too. Should those also live in the keychain and be injected into the harness child's environment? That is Nous handing a secret to a host process, separate from the Jev lane.
9. **Doc scope.** OK to add the DoD `H0-ACP` section and status rows (B1, H0-ACP), and to reorder the DoD change log (2.2 currently sits above 0.1)?

---

## 8. Verification

All `old` blocks in this file were extracted and checked as exact substrings of the stated file at `45a751a`, with the line number matching (script run at generation time; result appended below).

Result (script, 33 `old` blocks across DoD/PRD/README/AGENTS/TAURI): **33/33 exact matches, each unique in its file, starting at the stated line** (DoD-1 4–5, DoD-2 124, DoD-3 131, DoD-4 181, DoD-5 224, DoD-6 268, DoD-7 88, DoD-10 371, DoD-11 373, DoD-12 374, DoD-13 376, DoD-14 377, DoD-15 378 and 382, DoD-16 424, PRD-1 4–5, PRD-2 247, PRD-3 249, PRD-4 251, PRD-5 257, PRD-6 285, PRD-7 297, PRD-8 137, PRD-9 357, README-1 174, README-2 222, README-3 375, README-4 100, AGENTS-1 28, AGENTS-2 33, AGENTS-3 34, TAURI-1 40–41, TAURI-2 196). Insertion anchors checked: DoD 95 (K5 row), 312, 380, 429, 468, 516/517 (change-log header/2.2 row); PRD 438; TAURI 402. A grep for `antigravity|agy` in the five docs returns nothing, so PR #17 needs no text removal there.

Not run: no tests, no builds, nothing written outside `/workspace/nous-live/randomx/`. The guard sketches are untested pseudo-TypeScript/Rust (helpers `walk`, `read`, `rel`, `base`, `walkRust`, `memoryStore` are placeholders to be written in the WP).
