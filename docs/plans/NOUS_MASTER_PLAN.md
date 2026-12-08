# Nous — Active Product Plan

## Current direction — approved 2026-09-09 (reconciled 2026-12-07)

**Repository:** `https://github.com/ikhwan-Ap/Nous.git`; product, package `name`, and active project slug read `nous`. Local `hermes` is only a historical checkout basename, never project identity. This tracked document remains the single active execution plan; completed 2026 checkpoint/slice logs, D0 slice history, K5 correction checklists, and earlier sprint receipts are archived in [`archive/NOUS_MASTER_PLAN_HISTORY_2026.md`](archive/NOUS_MASTER_PLAN_HISTORY_2026.md).

The active product direction is:

1. Keep README, AGENTS, SUBAGENTS, PRD, DoD, architecture, and contracts reconciled against live code and Git ancestry.
2. Deliver local host runtime controls directly in **Tauri/Rust** (`src-tauri/`, implementing the ACP desk host runtime and PTY baseline in [NOUS_TAURI_HOST_ADAPTER_V1.md](contracts/NOUS_TAURI_HOST_ADAPTER_V1.md)). The TypeScript lifecycle/context services and PostgreSQL remain sole lifecycle authority; Rust owns process/ACP transport, OS credential-store custody, and ACP permission gating, never a second lifecycle or model/tool loop.
3. Keep the React UI as the desktop operator surface (with standalone web/dev as a UI/contract preview, not a second host runtime).
4. Close remaining authority, K4/K5 representative-corpus, recovery, security, and release gates through reviewed stacked PRs (`PR-A`..`PR-D`) targeting `main` under explicit owner approval.

### Current implementation ceilings

- Task-scoped mandatory authority, cache v2, and `compiled_context_janitor` are production-wired at `a27275f`.
- K4/K5 parent acceptance remains open: indexed repositories do not establish representative semantic quality, expansion still needs its caller, and PTY V2 context delivery remains separate from the ACP first-prompt K5 bridge.
- Evidence promotion has a non-test helper caller in `accepted-checkpoint-producer.ts`, but no wired live runtime entrypoint; upstream reachability, automatic achievement, E5 aggregate/version-invalidation, and full W cross-lane publication remain open.
- Use Definition of Done criteria and live source, never task labels, to close any parent.

### US-09 Golden-Path Proof & `OQ-1`–`OQ-7` Reconciliation (2026-12-07)

- **Schema & worker baseline:** The current tree carries **49 migrations** (applied idempotently by the US-06 one-command supervisor `scripts/nous-desktop.ts` via the `nous_schema_migrations` ledger) and **16** deterministic `lifecycle-worker` lanes (`architecture/src/cli/lifecycle-worker.ts`, including `knowledge_publication`).
- **Golden-Path scripted proof (mock-ACP, PG 17 `127.0.0.1:55433/nous_acceptance`):** `scripts/acceptance/golden-path-usability-smoke.ts` + `src-tauri/tests/desktop_acp_e2e.rs` verify throwaway PG 17 bootstrap + 49 migrations (`nous_schema_migrations` count = `49`, idempotent rerun = `0`), `scripts/nous-desktop.ts --smoke` (`GET /api/health` = `200`, unauth `GET /api/project` = `401`, `host-endpoint.json` mode `0600`), Session 1 (`cursor-agent` mock: K5 attached on first prompt, read + edit + pathless permission approval + `acp_record_git_sha`, automatic `/api/lifecycle/recent-work` reflection, `0` raw leaks in `nous_events`), Close & Reap (`AcpRuntime::shutdown` + `xvfb-run nous-host` `SIGTERM` leaving `0` surviving PIDs, `acp-thread-index.json` `cwdDigest` with `0` raw path bytes), Session 2 cold-restart same-harness resume (`host:session:resumed` + second `host:turn:completed` with `0` replay-duplicated events), Session 3 cross-harness continuation to `agy` mock (`claude-*` badged `"third-party via agy"` and never defaulted, `[Nous K5 Task Context v1]` + `[Nous Continuity Handoff v1]` `<= 2 KiB`), and Playwright Dark & Light rendering of built `dist/` via `/usr/bin/google-chrome` (`0` console errors, `0` skips).
- **Final `OQ-1`–`OQ-7` status & honesty ceilings:**
  - `OQ-1`: ACP desk `autoFallbackEnabled` defaults `true` (visible + recorded; K2 fails closed without calibration receipt).
  - `OQ-2`: `agy` shows `claude-*` badged `"third-party via agy"`, never default or fallback target (`hideThirdPartyAgyModels = false`).
  - `OQ-3`: In-workspace sensitive files (including `US-05p` `.git/hooks`, `.git/config`, `.npmrc`, `.pypirc`, `.netrc`, SSH keys, keystores) use interactive `AskUser` (`60s` timeout -> `cancelled`); outside-workspace files stay `Denied`.
  - `OQ-4`: Every cross-harness desk replay of prompt + context requires fresh per-replay confirmation (`fallback_replay_pending` -> `acp_respond_fallback_replay`; no per-project standing consent toggle).
  - `OQ-5`: `useOsKeychain = true` and `authMode = cli_login` remain marked `"default, owner skipped"`. Native OS keychains (Windows Credential Manager, macOS Keychain, and unprovisioned Linux Secret Service) remain explicitly **`UNPROVEN`**.
  - `OQ-6`: PR #18 merged at Gate A (`22f6445`); owner ratified 4 stacked PRs (`PR-A`..`PR-D`) targeting `main` (owner merge approval required).
  - `OQ-7` — **waived by Adit on 2026-12-08 (mock-only proof accepted; live grok smoke deferred).** `WP-05` (`grok-build`) is accepted on the mock ACP proof, so `US-09` counts as PASS; `grok-build` keeps its honesty label **`mock-proven only`** (live `grok` CLI **`UNPROVEN`**). Written trace: [`docs/carbon-plan/inputs/adit-oq7-waiver.md`](../carbon-plan/inputs/adit-oq7-waiver.md) (2026-12-08 05:10 WIB, answer "Waive, mock cukup"). This supersedes the HOLD in [`adit-oq-answers.md`](../carbon-plan/inputs/adit-oq-answers.md); [`adit-grok-deferral.md`](../carbon-plan/inputs/adit-grok-deferral.md) remains the earlier deferral record.

### Historical K4/K5 pilot & provenance receipts

- **Scoped synthetic pilot (42 migrations at recorded checkpoint):** K4's default-ON consumers (`c067f8ba50edc93090526339c70602083d870e7b`) and exact descriptive P2 task composition were exercised enabled with synthetic semantic fixtures through real production persistence/callers against throwaway PostgreSQL (`127.0.0.1:55433/nous_acceptance`): 42 migrations applied, overview 6/6 and mandatory-context authority 13/13 passed with zero skips, descriptive exact knowledge entered P2 alongside four P0 witnesses, governed normative knowledge degraded, foreign-project knowledge was excluded, and reads stayed deterministic and read-only.
- **Exact-HEAD Hermes pointer-metadata pilot (`7a99e0fd05a2ad30243153d2e92ac867cfe86c02`):** Evaluated 20 historical eligible pointers: 0/20 overlapped Git HEAD, all 20 degraded because the baseline namespace is runtime/untracked, real composition produced P0=4 and P2=0, K4 ran without projecting an overview, and `activationEligible=false` (1,060-byte digest `b87ddf37d01b242b6d1435e90eb801a30871427359f2d58bf01b539eeb3130b7`; cost unmeasured). Both runs prove mechanics and honest absence, not learned Hermes semantics.
- **Current tree schema baseline:** The pilot's 42-migration receipt remains true at its recorded checkpoint, while the current tree carries **49 migrations** including task-scoped mandatory context, compiled context cache v2, the `lifecycle_events` alias view, and knowledge candidate calibration.
- **Next representative measurement target:** Genuine production flow over the authorized read-only `my-monorepo`, `routersmartpos`, and `fraud-report-system` corpus (quality, provenance, recall, capsule size, fallback, latency, and cost).

---

## 1. Product promise & canonical truth model

Nous builds an evolving, inspectable understanding of a project from verified evidence so future agents receive the smallest current context needed for their task rather than re-reading the repository or guessing domain truth. Stale, conflicting, unimplemented, unavailable, and unresolved claims remain explicit outcomes.

| Question | Canonical authority |
|---|---|
| What does the business require? | Current accepted requirement/PRD evidence and its published knowledge records |
| What architecture or policy was formally chosen? | Active ratified decision authority |
| What domain concepts, workflows, ownership, and constraints are current? | Current published project-knowledge records |
| What does the implementation actually do now? | Live repository, runtime, and current tests |
| Where is the current source structure? | Live repository, with current Graphify publication as a bounded structural index |
| What work should the next agent resume? | Memory/checkpoint continuity, followed by re-resolution of referenced authority |
| Has an obligation passed? | Current acceptance evidence; never memory, confidence, Graphify, or an old PASS label |

### Retrieval precedence & final-answer rule

Precedence is claim-sensitive (`formal choice -> active decision`, `current code -> live repo/runtime/test`, `project meaning -> published knowledge + governing evidence/decision`, `source structure -> live repo, then Graphify`, `continuity -> memory/checkpoint then re-resolve`, `acceptance -> current acceptance evidence only`). On contradiction, higher authority does not erase lower-layer evidence; the resolver reports canonical target, live state, authority versions, freshness/drift status (`current | stale | superseded | unknown | drift`), and required reconciliation.

---

## 2. Two entry modes, one canonical lifecycle

Both existing-project ingestion and greenfield discovery converge on accepted durable evidence and the shared candidate-to-knowledge lifecycle:

- **Existing-project ingestion:** verify and register eligible evidence (project binding + pointer + digest + class + version) -> metadata-only verified-evidence event -> deterministic eligibility & stable job identity -> bounded capsule dispatched through a coding-CLI adapter -> typed candidates.
- **Greenfield discovery:** guided host discovery -> bounded structured checkpoint (`stated | assumed | inferred | unknown | proposed_decision`) -> deterministic validation -> user accepts/corrects delta -> accepted checkpoint becomes canonical evidence. Raw conversation is never durable evidence.
- **Fresh start & checkpoint resume (equal entry modes):** starting fresh or resuming a validated checkpoint (same-harness `acp_resume` or cross-harness `acp_continue_thread` with bounded `[Nous Continuity Handoff v1]`) both revalidate current plan/task, decisions, blockers, evidence, and repository state before acting.
- **Shared candidate-to-knowledge lifecycle:** typed candidates -> deterministic validation/classification (schema, bounds, redaction, provenance, dependencies) -> authority review (`accept | correct | reject | defer`) -> versioned canonical published knowledge (`current | superseded | stale | rejected`) -> bounded orientation, task capsule, and dependency invalidation loop.
- **Strict project isolation:** every plan, task, event, decision, evidence pointer, graph publication, memory record, checkpoint, resume, and job is bound to a stable `projectId`. Cross-project reads, merged memory, inferred project identity, and global "latest" state are forbidden.

---

## 3. Authority boundaries

- **PostgreSQL:** sole lifecycle, decision, and project-knowledge authority.
- **Evidence:** proves source identity, pointer, digest, class, containment, availability, and freshness ([`NOUS_EVIDENCE_SPEC.md`](../architecture/NOUS_EVIDENCE_SPEC.md)).
- **Published knowledge & decisions:** canonical project meaning while current; decisions own formal ratification, supersession, and invalidation ([`NOUS_KNOWLEDGE_AND_DECISIONS_SPEC.md`](../architecture/NOUS_KNOWLEDGE_AND_DECISIONS_SPEC.md)).
- **Live repo/runtime/tests:** final authority for current implementation claims; Graphify is structure-only and never PASS proof.
- **Memory:** bounded continuity and authority pointers; never a second knowledge store or PASS proof.
- **Host adapters & runtime ownership:** selected harnesses (`claude-code`, `cursor-agent`, `agy`, held `grok-build`) own their agent loop, advertised models, native tools, worktrees, and private session state. Tauri/Rust owns the local child process/PTY, ACP client, OS credential-store custody, and ACP permission policy (`src-tauri/src/acp/permissions.rs`). Nous core/MCP/TS never enforce host permissions or recreate a host agent loop. Agent SDK is rejected because it moves the agent loop into Nous's process.
- **`authorize_action` is advisory; the host enforces.** `AUTHORIZE_ACTION_ADVISORY` is frozen (`authoritative: false`, enforcement `host_permission_system`, approval `pm`) and never blocks a host tool call.
- **Mutating-mode MCP policy is immutable at runtime:** `MODE_EFFECTS`, derived allowed-mode arrays, and `NEUTRAL_APPROVABLE_OPERATIONS` are runtime-frozen (`0306c42`); mutating modes fail closed unless granted via `NOUS_MCP_NEUTRAL_APPROVED_OPERATIONS`.
- **Hooks & workers:** hooks are bounded observation/delivery only (no LLMs, folder creation, broad scans, or orchestration). Workers are deterministic one-shot projections (`16` lanes in `lifecycle-worker.ts`), never PM authority.
- **Retired experiment (historical exclusion):** the retired Omni runtime and its dedicated executable contract are **deleted** and guarded (`64bcdc5`). Historical evidence remains untracked runtime history; the deprecated inbound `omni-rewind://` token remains solely so old ephemeral pointers parse and fail closed as non-durable (`durable: false`). Excluded from the target architecture and native context economy. O1's tracked-tree evidence-labelling and reactivation scans are closed by `legacy-experiment-evidence-and-reactivation.test.ts`; machine-global and untracked local settings remain outside repository authority.

---

## 4. Documentation decomposition and canonical index

One requirement has one authoritative home; other documents link to it rather than restating divergent copies.

| Document | Owns | Must not own | Status |
|---|---|---|---|
| **Product PRD** ([`NOUS_LIVING_PRD.md`](../product/NOUS_LIVING_PRD.md)) | User problem, product promise, personas, capabilities, non-goals, truthful status | Runtime schemas or implementation recipes | Living product compass (`2.2`) |
| **Definition of Done** ([`NOUS_DEFINITION_OF_DONE.md`](../product/NOUS_DEFINITION_OF_DONE.md)) | Acceptance criteria, evidence ladder, capability status, global invariants | Runtime code or speculative features | Living acceptance contract (`2.3`) |
| **Living Architecture** ([`NOUS_LIVING_ARCHITECTURE.md`](../architecture/NOUS_LIVING_ARCHITECTURE.md)) | Current runtime architecture, data flow, component ownership | Historical ledgers or deleted runtimes | Living reference |
| **Multi-Project Continuity** ([`NOUS_MULTI_PROJECT_CONTINUITY.md`](../architecture/NOUS_MULTI_PROJECT_CONTINUITY.md)) | Project discovery/binding, workspace storage, PG outage recovery, workers, continuity | Cross-project inheritance or global state | Ratified specification |
| **Evidence & Acceptance Spec** ([`NOUS_EVIDENCE_SPEC.md`](../architecture/NOUS_EVIDENCE_SPEC.md)) | Artifact identity/dedup, claim anchors/drift, authority/promotion, confidentiality, E5 graph | Raw artifact bodies in PG, self-PASS | Ratified specification |
| **Knowledge & Decisions Spec** ([`NOUS_KNOWLEDGE_AND_DECISIONS_SPEC.md`](../architecture/NOUS_KNOWLEDGE_AND_DECISIONS_SPEC.md)) | Mission interpretation, typed knowledge identity/freshness, decision authority | Global domain regexes, vector authority, LLM self-ratification | Ratified specification |
| **Context & Cache Spec** ([`NOUS_CONTEXT_AND_CACHE_SPEC.md`](../architecture/NOUS_CONTEXT_AND_CACHE_SPEC.md)) | Deterministic context compiler (`orientation`/`task`/`expansion`), L1/L2 cache, Graphify hints | Compile-time LLM summarizer, Redis/filesystem payload caches | Ratified specification |
| **MCP Control Plane** ([`MCP_LAYER_FOLDERS.md`](../mcp/MCP_LAYER_FOLDERS.md) & `architecture/src/mcp/facades/catalog.ts`) | 13 audited neutral contracts, audiences, trust, binding, bounded errors | Compatibility aliases, defensive/hypothetical tools | 13-contract audit baseline |
| **Contracts** ([`docs/plans/contracts/`](contracts/)) | Lifecycle v1, Tauri host adapter v1, Claude Code host adapter v1, artifact pointer v1 | Retired runtime contracts or speculation | Frozen v1 specifications |
| **2026 Execution Archive** ([`archive/NOUS_MASTER_PLAN_HISTORY_2026.md`](archive/NOUS_MASTER_PLAN_HISTORY_2026.md)) | Archived 2026 checkpoint/slice logs, D0 history, K5 correction receipts, R13-F0/K0 sprint records | Active authority or executable instructions | Read-only historical archive |

### 4.1 Native context economy; retired experiment removed from target architecture

The intended context-economy path is a Nous-owned deterministic subsystem ([`NOUS_CONTEXT_AND_CACHE_SPEC.md`](../architecture/NOUS_CONTEXT_AND_CACHE_SPEC.md)): project-scoped retrieval limits, stable digests, unchanged-state deduplication, bounded resume/capsule compilation, and explicit token/byte budgets. The retired Omni experiment is deleted and permanently excluded from hooks, MCP contracts, workers, and context economy; only the deprecated inbound `omni-rewind://` fail-closed parser survives for historical pointer safety. No new work may integrate or reactivate the retired runtime.

---

## 5. Current program order and lane status

Status vocabulary: **`[x]`** accepted/integrated within declared ceiling, **`[~]`** integrated partial slice with open parent criteria, **`[o]`** operator-gated, **`[ ]`** open. Detailed per-criterion status lives in [`NOUS_DEFINITION_OF_DONE.md`](../product/NOUS_DEFINITION_OF_DONE.md); detailed historical execution receipts live in [`archive/NOUS_MASTER_PLAN_HISTORY_2026.md`](archive/NOUS_MASTER_PLAN_HISTORY_2026.md).

| Order | Lane | State | Summary & Remaining Ceiling |
|---:|---|---|---|
| 0 | **S0 / A0 / L0** | **`[x]` ACHIEVED / RATIFIED** | Stable baseline (`89dc450`), source trace, and L0 canonical truth/publication contract ratified. |
| 1 | **P0/P0.5 — Gateway deletion** | **`[x]` INTEGRATED** | Live provider gateway and dead compatibility residue deleted and guarded (`provider-egress-confined.test.ts`). |
| 2 | **G1.5 / F0 / K0 / G2** | **`[x]` INTEGRATED** | Honest PG acceptance harness (`127.0.0.1:55433/nous_acceptance`), frozen v1 contracts, verified-source foundation, live PG submission & lease fencing. |
| 3 | **F1 — Reference-harness proof** | **`[x]` CEILING ACCEPTED (`2aea76c`)** | Scoped dispatch/result v2, durable host-attested capsule/dependency identity, exact-equality fencing, genuine Claude Code start-intent proof. |
| 4 | **W / E1–E4 — Workspace & evidence** | **`[~]` PARTIAL; PARENT OPEN** | Minimal lazy bootstrap (`README.md`/`INDEX.md`), raw-byte SHA-256 identity, correction lineage, retention closure, crash-safe publication/recovery lanes (`c74412e`). Open: live production promoter entrypoint (`promoteVerifiedArtifact` / `publishEvidenceBatch`), full aggregate E1/E3/E4 acceptance. |
| 5 | **E5 — Dependency graph & invalidation** | **`[~]` PARTIAL; PARENT OPEN** | Bounded traversal, poison quarantine, xid8 settled watermarks, resumable `invalidation_pending` (`9299bbc`), pure dependency aggregate core (`f129da9`). Open: aggregate wiring, dead-letter retention, tool-defect invalidation. |
| 6 | **O0 / D8 — Orientation & Graphify** | **`[~]` PARTIAL; PARENT OPEN** | One-shot `orientation_projection` worker, SessionStart delivery, `@sentropic/graphify@0.17.1` structural index & breadcrumbs. Open: capsule hint consumption and integrated acceptance. |
| 7 | **D — Decision authority** | **`[~]` LOGIC ONLY; PARENT OPEN** | Eligibility, transition planning, and premise-change invalidation logic integrated. Open: durable Tier A/B/C lineage, atomic tx, E5 invalidation-root wiring. |
| 8 | **K1 / K2 / K3 — Knowledge lifecycle** | **`[~]` INTEGRATED CEILINGS; PARENT OPEN** | K1 `knowledge` lane & durable jobs (`bd224a0`), K2 MCP `knowledge_dispatch` claim/submit (`c067f8b`) + Jev prefilter/calibration/ACP adapter (`WP-10`/`WP-11`), K3 canonical identity/publication/lineage/aliases/freshness (`4260cfd`) & rebuild equivalence (`1d11c76`). Open: live upstream producer, genuine current-session receipt, E5 aggregate & version-invalidation closure. |
| 9 | **K4 / K5 / CACHE — Context compiler & cache** | **`[~]` DEFAULT-ON TRIAL; PARENT OPEN** | Default-ON overview, mission advisory, and P0+P2 mandatory task composition (`c067f8b`); pure orientation/task/expansion compilers; authority-first L1/L2 v2 cache & `compiled_context_janitor` (`a27275f`). Open: expansion wiring, representative multi-project corpus measurement (`my-monorepo`, `routersmartpos`, `fraud-report-system`), PTY V2 delivery. |
| 10 | **H0 / D1 — Tauri/Rust desktop & ACP host** | **`[~]` GOLDEN-PATH PROVEN (`US-09`); OPEN ITEMS** | Packaged Tauri shell, `AcpRuntime` (`CursorDriver`, `AgyDriver`, held `GrokDriver`), K5 first-prompt bridge, hardened `permissions.rs` & `git_inspector.rs`, `2 MiB` bounded stdout reader, cold-restart resume, cross-harness `acp_continue_thread`, one-command `scripts/nous-desktop.ts`, unified `WorkPage` UI, and PG 17 `:55433` golden-path proof. Open: PTY V2 live context transport, native OS keychain live verification (`UNPROVEN`), live `grok` CLI (`UNPROVEN`, `mock-proven only`). |
| 11 | **B1 — Operator-supplied BYOK (`jev`)** | **`[~]` CONFINED; LIVE KEYCHAIN UNPROVEN** | Rust OS credential-store custody (`keychain.rs`, non-empty env wins, zero file fallback), confined `k2-model-selection.ts`, calibration-gated fallback (`OQ-1`/`OQ-4`/`OQ-5`). Open: live Windows/macOS/Linux Secret Service verification. |
| 12 | **O1 — Retired experiment cleanup / rebrand** | **`[x]` TRACKED-TREE DISPOSITION CLOSED** | The dormant Omni runtime — adapter, shadow evaluation, CLI entrypoint, dedicated record validator/contract, and tests — is deleted and guarded by `legacy-experiment-runtime-removed.test.ts`; the signal extractor was renamed to domain-neutral `lib/tools/signal-lines.ts`. `legacy-experiment-evidence-and-reactivation.test.ts` closes the final two tracked-tree criteria: historical evidence remains untracked runtime history, and whole-tree scanning prevents settings/hooks/config/package/routes/migrations/build surfaces or compatibility emitters from reactivating the runtime or treating old verdicts as authority/PASS. Product, package name, and active project slug are `nous`; the Git remote is `https://github.com/ikhwan-Ap/Nous.git`. Deliberately retained: historical evidence, deprecated inbound `omni-rewind://` solely for fail-closed parsing, and the local checkout's historical `hermes` directory basename. Machine-global and untracked local settings remain outside repository authority. |
| 13 | **PR-A..PR-D — Stacked `main` landing (`US-10`..`US-13`)** | **`[~]` IN PROGRESS (OWNER GATE)** | Wave 4 open-source repo diet (`US-10` backend/legacy/DDL/doc diet and `US-11` frontend/deps diet are on `main` as PR #26 and PR #24; `US-12a`/`US-12b` TS & Rust modularization are in progress on local branches `gemini/us-12a-ts-split` and `gemini/us-12b-rust-split`, not yet on `origin`), followed by `US-13` (dependabot updates and repository description) and owner-approved stacked PRs to `main`. |

---

## 6. Ratified L0 contract & non-negotiable constraints

### 6.1 Publication, review, and semantic v1 law

- **No automatic semantic publication:** coding-CLI output is never authority; mechanical source metadata may record automatically, while domain meaning, architecture consequences, risk, and acceptance obligations require explicit authority review (`accept | correct | reject | defer`).
- **Frozen v1 semantic fields:** `schemaVersion: 1`; separate validated `projectId` and registered `projectSlug`; stable identity, assertion class, domain kind, bounded statement (`<= 1,000` UTF-8 bytes), source digest, dependencies (`<= 32` per delta), governing decision refs, state, and predecessor/successor lineage; `<= 64` deltas and `<= 64 KiB` per discovery checkpoint.
- **Forbidden durable fields:** raw prompt, transcript, source body/quote, raw CLI request/response, provider/account/API-key/model routing metadata, stdout, stderr, secrets/tokens, broad machine paths, or current-PASS claims.
- **F0 evidence & approval gates:** registry row alone is not existence (requires registered project, contained pointer, bytes, matching digest/size, claim-appropriate freshness); mutations never derive authority from caller JSON, injected page instructions, or untrusted repo content.

### 6.2 Safety, database, and delivery constraints

- Never mutate a developer or production database; run acceptance migrations only against the throwaway local PostgreSQL cluster (`127.0.0.1:55433/nous_acceptance`) with blank developer/worker database variables.
- Keep `NOUS_EVENTS_SCHEMA_SQL` in strict column/index parity with `architecture/db/migrations/*.sql` (guarded by `events-ddl-migration-parity.test.ts`).
- Coding-CLI output, memory, Graphify, retired-experiment verdicts, confidence, and old PASS labels cannot close acceptance.
- No GitHub Actions or Docker acceptance path; local-only acceptance (typecheck, test, build, diff check, security audit, independent review).
- Retired experiment hygiene: never run `omni init` and never reactivate deleted experiment code, triggers, or adapters.
- `.claude/settings*.json` is user-owned; never auto-activate hooks or install `node_modules` inside isolated worktrees.
- Stage commits by reviewed file/hunk only (never `git add -A`); no merge to `main`, force-push, deploy, or persistent service without explicit owner authorization.
- **Checkpoint-wave execution:** verify exact pushed 40-char base SHA from Git; declare disjoint owned paths per parallel lane; serially fan in reviewed slices; verify carry-forward non-interference or fall back to full convergence gates.

---

## 7. Reading authority

On conflict:

```text
latest explicit user decision
  > canonical truth model and fixed ownership boundaries in this plan
  > current live code and fresh evidence
  > current lane order
  > achieved-history prose (including archive/NOUS_MASTER_PLAN_HISTORY_2026.md)
```

Do not execute old imperative-looking paragraphs from achieved history or historical worktree copies. Surface contradictions against this plan and update it before implementation.
