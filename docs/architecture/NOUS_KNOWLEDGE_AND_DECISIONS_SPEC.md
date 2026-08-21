# Nous — Knowledge and Decisions Specification

- **Status:** Ratified product/architecture specification; implementation and integrated acceptance pending (post-stable decision/knowledge)
- **Updated:** 2026-08-20
- **Owner:** Nous knowledge lifecycle, taxonomy governance, decision authority, and interpretation
- **Depends on:** `NOUS_LIVING_PRD.md`, `NOUS_MULTI_PROJECT_CONTINUITY.md`, `NOUS_EVIDENCE_SPEC.md`, PostgreSQL lifecycle authority
- **Inputs:** Verified evidence, discovery checkpoints, host proposal batches, user/delegate reviews, decision alternatives, authority receipts
- **Outputs:** Project-scoped typed knowledge records, versioned taxonomy/aliases, decision authority records, supersession/lineage edges, freshness facets, implementation drift status
- **Authority:** PostgreSQL lifecycle and decision tables; live repository for current-code reality; user/authorized reviewer for semantic ratification
- **Failure behavior:** Ambiguous resolutions fail closed; conflicting decisions/records block affected publication; missing dependencies degrade to `qualified`, `stale`, or `unavailable`; invalid transactions rollback with no partial authority
- **Acceptance:** Full DoD ladder validation for decision/knowledge against isolated PostgreSQL without raw conversation or prompt leakage
- **Non-goals:** No global domain dictionary or regex keywords in core; no vector store/embeddings for authority; no LLM self-ratification or automated decision-making; no direct database mutation from UI; no cross-project knowledge/decision leakage

---

## 1. Multi-project mission interpretation law

Nous core retains only universal deterministic safety and lifecycle rules: project isolation, trust/audience boundaries, mutation and destructive-action floors, approval monotonicity, evidence/provenance requirements, secret/raw-data exclusion, freshness, and payload/context bounds.

Project/domain meaning must never be encoded as a growing global keyword list, static semantic project profile, role map, workflow regex, or source-code mission vocabulary. A new project or term is not unsupported merely because Nous has not seen its domain before.

The reference flow is:

```text
explicit active project binding
  → universal deterministic safety classification
  → bounded current project context
  → Claude Code project-aware interpretation
  → known: use current validated knowledge
     partial/unknown: bounded discovery with the user
     stale/conflict: revalidate or resolve authority
  → typed candidate project knowledge
  → user ratification or accepted authoritative evidence
  → current project-scoped knowledge
  → deterministic final safety/lifecycle gates
```

Project-aware interpretation may propose outcome, domain meaning, affected entity/workflow/capability, unknowns, and work shape. It may only narrow handling or raise risk. It cannot lower universal risk, broaden permission, select another project, grant approval, publish knowledge, ratify a decision, or prove acceptance.

Domain continuity grows through independently addressable, versioned, project-scoped knowledge—glossary, entities, workflows, capabilities, constraints, architecture drivers, risks, and open questions—with provenance, freshness, correction, supersession, and invalidation. It does not grow through raw conversation retention or edits to the global classifier.

The existing mission-classifier cluster must therefore converge toward three explicit responsibilities rather than a universal domain oracle:

1. **Universal action classifier:** deterministic safety/action floor.
2. **Project mission resolver:** bounded interpretation from current project knowledge, owned by the reference host procedure.
3. **Lifecycle work-shape resolver:** proposes discovery, PRD refinement, decision review, implementation, debugging, acceptance, or documentation; proposal only.

This law is ratified. Implementation design remains downstream of multi-project identity, binding, knowledge, and acceptance contracts.

## 2. Project-knowledge identity, semantic deduplication, and taxonomy growth

Published project knowledge uses stable immutable record identity independent of display labels. A rename, preferred-term change, or alias addition does not change `knowledgeId` or rewrite evidence, decisions, checkpoints, Graphify mappings, or historical references. Identity is always project-scoped and context-scoped; normalized labels are lookup aids, never authority.

A candidate identity includes at minimum the trusted `projectId`, accepted bounded-context/domain identity, knowledge kind, local key or stable external/schema identity when available, schema version, and provenance. `projectSlug` and display labels remain presentation/discovery fields. The same word in different domains/capabilities/workflows may identify different concepts; no global term dictionary or cross-project alias authority exists.

Knowledge admission classifies candidate relationships explicitly:

- `exact_duplicate`: the same trusted project/context/kind/stable identity and normalized lookup form; deterministic deduplication closes the duplicate candidate without changing canonical authority;
- `alias_candidate`: a different local term may denote the same concept; requires a scoped alias proposal and applicable local review;
- `related_distinct`: concepts overlap or participate in related workflows but remain separate records with a typed project relation;
- `conflict_or_ambiguous`: usage cannot be reconciled safely; records remain separate and discussion/review is required;
- `new_concept`: no accepted scoped identity applies; create a new candidate, not an implicit merge.

Deterministic normalization is deliberately narrow: trim/canonical whitespace, a frozen Unicode normalization form, and case-folded lookup where the knowledge-kind contract permits it. Original display text is retained. Edit distance, fuzzy hashes, embeddings, LLM confidence, similar table names, and similar descriptions cannot deduplicate, alias, merge, or establish authority. A stable schema/API/external identity may support deterministic matching only inside its validated project/context/kind contract.

Aliases are explicit versioned scoped records, not strings appended globally. Each alias records project, smallest correct domain/capability/workflow scope, term, target `knowledgeId`, provenance/evidence, review state, and lifecycle version. The same term may resolve differently in another scope or project. Ambiguous resolution returns conflict/discussion-required rather than choosing the nearest concept.

Claude Code/LLM is the normal bounded semantic proposer after project discussion. It may compare a candidate with a capped neighborhood of current project records and return only a typed proposal—`alias_candidate`, `related_distinct`, `conflict_or_ambiguous`, merge candidate, or new concept—with target IDs, bounded reason codes, evidence pointers, unknowns, and confidence metadata. Nous validates project binding, schema, bounds, provenance, current identities, conflicts, dependencies, and allowed transition. Confidence prioritizes review only; the LLM cannot self-ratify, publish, merge, change authority, or create a global taxonomy.

Semantic retrieval is candidate discovery, not merge authority:

```text
new typed candidate
  → exact scoped identity lookup
  → bounded taxonomy/relation/lexical neighborhood
  → optional LLM comparison during active host discussion
  → typed relation proposal
  → deterministic validation
  → local review/ratification when the relation changes meaning
  → atomic publication or explicit defer/reject
```

The baseline adds no vector store or embedding dependency. If measured large-project recall later proves inadequate, semantic similarity may shortlist bounded comparison candidates only; deterministic identities, provenance, and local review still decide publication. Similarity unavailability must degrade to scoped lexical/taxonomy lookup or unresolved review, never block the lifecycle or silently create duplicates.

Review is risk-graded. Exact retries and exact scoped duplicates may close automatically. Ordinary alias, relation, taxonomy placement, or semantic correction may be reviewed through the bounded Claude Code/control-room flow; user participation is optional unless the applicable authority class requires it. Any change to business rules, ownership, security meaning, acceptance obligations, architecture decisions, or externally governed terminology requires the corresponding explicit authorized review/decision. A low-authority inference cannot merge into or strengthen a higher-authority record merely because its wording is similar; it may be closed as `duplicate_of` while the canonical record and provenance remain unchanged.

Merge is append-only and reversible in lineage:

```text
source knowledge version(s)
  → reviewed merge/canonical-successor event
  → source state = merged|superseded
  → canonical successor remains current
  → dependents reconcile against current authority
```

A merge never deletes source records, rewrites old checkpoints, or automatically moves Graphify mappings. Evidence provenance stays attached to the historical statement it supported; current retrieval follows the canonical successor only after dependency/authority reconciliation. A wrong merge is corrected by new split/correction records and re-evaluation of affected aliases, decisions, evidence, knowledge, checkpoints, Graphify mappings, and context bundles—not by restoring overwritten rows.

Taxonomy growth is usefulness-gated. A noun/tag appearing in conversation does not become canonical knowledge. Publication requires trusted project binding, a closed typed kind, bounded context, an independently addressable useful statement/relation, provenance/evidence or explicit reviewed discovery origin, and relevance to requirements, workflow/entity/capability distinction, decisions, acceptance, retrieval, or continuity. Otherwise the term remains ephemeral discussion data and is not persisted. Universal lifecycle/safety facets remain separate from project domain taxonomy.

The initial canonical navigation remains:

```text
Project
  → Domain / bounded context
  → Capability
  → Workflow or entity
  → Knowledge record
  → Decision + evidence
  → Graphify structural references
  → live source
```

This is navigation and progressive disclosure, not a requirement that every record occupy every level. Domain/capability/workflow/entity meaning originates from bounded LLM-assisted discussion and local ratification, never hardcoded global profiles. Relations are typed and project-owned; aliases are not flat tags. The control room shows canonical label, aliases and their scopes/status, related distinct concepts, provenance/authority, open ambiguity, versions, and merge/split lineage.

Acceptance fixtures must prove at minimum: rename preserves stable identity; exact scoped duplicate dedupes; the same label in different contexts remains distinct; aliases do not leak across scopes/projects; semantic similarity alone cannot merge; an LLM proposal remains non-authoritative; ambiguous resolution fails closed; low-authority duplicate closure does not alter canonical provenance; complementary related concepts coexist; merge preserves source history and reconciles dependents; split/correction can reverse a wrong merge without rewriting history; ephemeral vocabulary does not inflate taxonomy; cross-project knowledge remains precedent-only; and retrieval remains usable without embeddings.

## 3. Project-knowledge granularity, composition, and decomposition

One canonical knowledge record represents one independently reviewable, usable, versionable, and invalidatable assertion or purpose. Atomicity follows authority and change boundaries, not sentence count or a fixed token size. Several bounded typed fields may remain together when they share subject, provenance, authority, dependencies, review disposition, risk, and lifecycle; statements split when any of those can change independently.

The initial universal knowledge kinds describe knowledge shape rather than project vocabulary: `glossary_term`, `entity`, `relation`, `workflow`, `workflow_rule`, `capability`, `constraint`, `requirement`, `acceptance_obligation`, `architecture_driver`, `risk`, `open_question`, and `assumption`. Their closed schemas share project/context identity, stable record/version identity, typed subject/relation fields, provenance, governing decisions, dependencies, assertion/review state, and bounded human-facing summary. Domain-specific predicates and values are accepted project knowledge, never global classifier keywords.

Concept and assertion are separate records. An entity/glossary record identifies what a concept is; workflow rules, constraints, requirements, and acceptance obligations state what applies to it. A concept record must not become a paragraph containing unrelated lifecycle, authorization, expiry, and behavioral rules. Composition uses typed relations and stable child IDs rather than copying child bodies:

```text
Capability
  → Workflow(s)
  → Entity/Relation identities
  → Rule/Constraint identities
  → Decision and Evidence identities
  → Acceptance obligation identities
```

A parent/domain/capability summary is a bounded projection over exact current child IDs and a composition dependency digest. It is for orientation and UI only: it cannot introduce a new rule, hide unknown/conflict state, replace child provenance/evidence, or prove PASS. A changed child marks the summary stale for regeneration/review without invalidating unaffected child records.

A candidate must split when provenance/source anchor, authority, dependency/freshness, review disposition, security/risk class, acceptance impact, or independent change cadence differs. Fields remain together when separating them would remove the meaning of one cohesive rule—for example one workflow rule may retain its trigger, preconditions, effects, and failure outcomes when those share authority. If a subfield has materially different authority or lifecycle, it becomes a separate assertion linked to the parent concept/workflow.

Compound Claude Code/LLM output is never published as an unstructured paragraph. The active host proposes a typed decomposition batch scoped to one discussion checkpoint or bounded document section:

```text
compound proposal
  → typed records + relations + unknowns + decision-required items
  → deterministic validation of kinds, IDs, references, bounds, provenance,
     duplicates, authority class, and forbidden durable data
  → grouped delta review
  → independently addressable publication or explicit reject/defer
```

The review surface groups the batch by capability/workflow/entity/rule/unknown rather than forcing review of disconnected fragments. LLM decomposition remains proposal-only; Nous validates contracts and the applicable user/authorized reviewer ratifies meaning where required.

Publication is referentially atomic, not one unbounded transaction for every semantic sibling. Independent accepted records may publish separately. A record and any required subject/target/parent relation publish together or not at all; no dangling edge may survive. A deferred optional rule does not block an independently valid entity, but a rule whose required subject failed cannot publish. Batch and record idempotency identities make exact retries inert and changed-input retries conflicts. Overflow is explicit continuation state, never silent truncation.

`unknown`, `assumption`, `proposed`, and `accepted fact/rule` are closed assertion states/classes. Uncertain discussion cannot be flattened into a current fact. Resolving an unknown/assumption requires accepted evidence or a ratified decision and creates a new linked knowledge version; the original uncertainty remains historical.

Trust-boundary limits cap fields, provenance/dependency references, records and relations per batch, summary size, and traversal. Exact values are frozen through fixtures and measured acceptance rather than treated as semantic truth. Reaching a cap returns a bounded continuation/truncation marker and preserves unprocessed candidates; it never drops records silently or publishes a partial dependent graph.

Context compilation begins from exact task/capsule/checkpoint identities and selects only relevant current records through direct typed dependencies, governing decisions, acceptance obligations, and a bounded one-hop context envelope, with Graphify/live repo hints only when required. A capability with hundreds of children never causes all children to enter context. Optional similarity may shortlist candidates later but cannot determine authority or silently broaden the subgraph.

Granular lifecycle impact follows the assertion boundary. Changing one expiry rule supersedes that rule and affects its dependents, not the entity identity or unrelated rules; a parent summary may become stale. Old records/checkpoints remain immutable history and current resolution follows accepted successor/version and dependency state.

The control room uses progressive disclosure and truthful counts:

```text
Domain / Capability
  → overview projection
  → workflows/entities
  → rules/constraints/requirements
  → unknowns/conflicts/decisions
  → evidence health and live-source verification
```

Default views show bounded grouped counts and attention states; detail loads only the selected record neighborhood. Flat tag clouds and full-project knowledge dumps are not product surfaces.

Acceptance fixtures must prove at minimum: cohesive workflow-rule fields remain together; mixed authority/provenance/risk assertions split; concept records do not absorb independent rules; composition stores references rather than copied child bodies; stale summaries do not invalidate current children or prove authority; compound proposals decompose into typed grouped deltas; independent accepted records may publish while deferred optional siblings do not; required-reference failure leaves no dangling record/edge; unknown/assumption never publishes as fact without resolution; caps expose continuation without silent loss; task compilation excludes unrelated children from a large capability; one rule change invalidates only its dependents; and projection rebuild preserves composition/version history.

## 4. Freshness, semantic drift, and intent/implementation law

Knowledge freshness is dependency- and authority-based, never a single age flag. Each current projection reports separate bounded facets for source provenance, governing authority, implementation alignment when applicable, and terminology resolution. The aggregate usability state cannot hide a non-current facet.

```text
source freshness       = registered artifact/anchor/context still resolves and matches
authority freshness    = governing decision/approval/version remains active
implementation alignment = current live implementation evidence aligns with the assertion
terminology freshness  = canonical concept/alias/scope remains unambiguous and current
```

Knowledge assertions are explicitly classed as `normative`, `descriptive`, `historical`, `proposed`, `unknown`, or `assumption`. Normative knowledge states accepted project intent/obligation; descriptive knowledge records verified current behavior; historical knowledge records prior applicability. A live implementation observation cannot overwrite normative intent, and old intent cannot prove current implementation. Contradiction creates a typed relation/status requiring reconciliation.

The usable lifecycle states are `current`, `qualified`, `stale`, `conflict`, `implementation_drift`, `unavailable`, `superseded`, `revoked`, `review_required`, and `reconciliation_pending`:

- `current`: all required source/authority/terminology dependencies match and no known applicable contradiction exists; implementation is aligned or explicitly not applicable;
- `qualified`: the assertion remains usable only in recorded scope despite a non-fatal change or unverified facet; never PASS;
- `stale`: a supporting dependency changed and re-review is required;
- `conflict`: simultaneously applicable authority/meaning cannot be reconciled deterministically;
- `implementation_drift`: normative intent remains current but verified implementation behavior differs;
- `unavailable`: a required dependency cannot be resolved;
- `superseded`/`revoked`: historical applicability ended through explicit lineage/authority;
- `review_required`/`reconciliation_pending`: semantic or bounded worker work remains incomplete and cannot be treated as current.

Implementation drift is additive truth, not an automatic intent mutation:

```text
accepted normative knowledge
+ separately verified descriptive implementation observation
+ incompatible typed comparison
  → intent remains current if its authority remains current
  → implementation facet = drift
  → affected acceptance stays open/degraded
  → discussion/correction task or intent-change proposal is the next safe action
```

Source code, Graphify, tests, or runtime observation cannot become business authority merely by being current. Conversely, a PRD/decision cannot establish that implementation currently conforms. An intent-change action creates a proposal/decision/review flow; it never edits normative knowledge to match a bug.

Freshness reconciliation is event-driven from committed artifact/anchor changes, decision/approval supersession or revocation, evidence correction/revocation, terminology/alias/merge/split change, accepted source-scope observation, parser/inspector/runner defect, knowledge correction, or explicit review request. Hooks only emit bounded observations. A one-shot project-scoped worker uses exact dependency edges and bounded batches; failure does not advance its cursor. Unfinished impact is `reconciliation_pending`, not current.

Changes are evaluated granularly. An unchanged selected/context digest may preserve exact claim scope as current/qualified despite unrelated whole-document changes. A changed supporting section, governing decision, or required evidence makes affected knowledge stale/conflicting. A wording-only candidate may be proposed as semantically unchanged, but deterministic anchor/delta checks and the applicable bounded review/authority receipt are required; embeddings/LLM confidence cannot ratify equivalence.

Meaning changes create immutable versions and lineage:

```text
old source/authority changes
  → old knowledge becomes stale or conflict
  → typed successor/correction candidate
  → deterministic provenance/dependency validation
  → applicable semantic/authority review
  → new current version
  → old version superseded; affected dependents reconcile
```

No in-place statement rewrite turns an old value into a new rule. Label-only rename with stable concept identity produces versioned terminology metadata and a historical alias without invalidating unaffected semantic assertions. Meaning expansion/narrowing, context change, or alias ambiguity requires concept version/new concept plus merge/split/correction review.

Multiple sources are not votes. Dependency roles and authority precedence decide usability: an active governing decision may outweigh several descriptive or obsolete sources; loss of one corroborating source may yield `qualified` when another sufficient governing authority remains, while superseding the governing authority makes dependents stale/conflicting. Every record declares required versus corroborating provenance roles.

Age alone neither stales nor validates knowledge. Unchanged dependencies and authority may keep old knowledge current. Class-specific review-due policy may yield `review_required`/`qualified` for volatile security, compliance, operational, or external assumptions, but due time does not mean false. A newly created record can become stale immediately when its authority changes.

Review is risk-graded: exact unchanged anchor/context, unrelated changes, exact retries, and stable label-only rename may reconcile deterministically; wording/alias/taxonomy/decomposition or intent/implementation mismatch may use bounded Claude-assisted local review; business rules, ownership, security/RBAC meaning, acceptance obligations, architecture decisions, and governed external terminology require their explicit authority. User participation remains optional for mechanical reconciliation and cannot be replaced by auto mode where ratification is required.

Context compilation and UI must disclose task-relevant non-current facets without dumping project-wide drift. For the active task they show the normative assertion, current descriptive observation when relevant, exact mismatch, affected criterion/blocker, and next safe action. They never flatten `qualified`, drift, or historical achievement into PASS. Unrelated records remain outside the capsule.

Acceptance fixtures must prove at minimum: implementation change cannot overwrite normative intent; current intent plus contradictory live behavior yields implementation drift and open/degraded acceptance; stale PRD is not blindly preferred over active decision; current code does not become business authority; unrelated source change leaves exact knowledge scope usable; selected/context or governing-decision change stales only dependents; label-only rename preserves identity; scope/meaning change versions or splits; multiple sources are evaluated by roles rather than count; age alone changes no truth; review-due remains distinct from false; LLM equivalence proposal cannot self-ratify; bounded reconciliation resumes after failure without cursor loss; and task capsules expose relevant drift while excluding unrelated project drift.

## 5. Decision authority, delegation, conflict, and supersession law

Proposal, ratified decision, implementation reality, and supporting evidence are separate records and authorities. A proposal offers options; a decision records a choice ratified by the correct authority; implementation describes current verified behavior; evidence supports premises, consequences, or compliance. No source-code state, benchmark winner, tool `PASS`, LLM recommendation, second-agent agreement, or majority of sources silently becomes a normative decision.

Decisions use three initial authority tiers:

- **Tier A — bounded mechanical/local execution choice:** may be chosen by the trusted host/implementer inside the frozen capsule, permissions, public contracts, risk, and acceptance bounds. It normally remains implementation/Git history rather than durable decision authority unless another record must depend on it.
- **Tier B — project product/design decision:** business meaning, workflow/data ownership, canonical terminology, architecture mechanism, acceptance behavior, or data-model semantics require the user or an explicitly delegated authorized local reviewer.
- **Tier C — high impact:** authorization/RBAC, tenant isolation, destructive migration/deletion, production cutover, secret handling, compliance/legal behavior, and other irreversible/high-risk choices require explicit authorized approval. Auto mode, subagents, ordinary reviewers, and inferred delegation cannot bypass it.

A stable `decisionId` identifies one project-scoped subject/scope lineage; immutable versions carry class/tier, question, alternatives actually considered, selected option/code, bounded rationale codes/summary, rejected-option reason codes where useful, evidence/knowledge/premise dependencies, authority receipt, effective scope, review-due/expiry policy when applicable, lifecycle state, and predecessor/successor identity. Raw discussion, transcripts, chain of thought, unrestricted output, and secrets are never stored.

Claude Code/LLM may frame trade-offs, retrieve bounded affected authority, propose options and a typed candidate, recommend one option, and identify possible conflicts. It cannot ratify, mint an authority/delegation receipt, lower tier/risk, broaden scope/permission, change project, supersede/revoke a decision, alter acceptance, or claim implementation compliance. Agent consensus remains advisory.

User participation is intentionally selective:

```text
Tier A → host choice within frozen bounds; usually no durable approval
Tier B → user or trusted scoped delegate ratifies
Tier C → explicit authorized approval required
```

Control-room/host actions such as Accept, Choose Alternative, Request Revision, Defer, Reject, Propose Replacement, and Revoke create bounded intent/authority receipts, not direct database writes. The transaction revalidates active project/binding generation, candidate/state digest, authority tier, trusted reviewer/delegation, current premises/dependencies, conflict state, and allowed transition. User intent cannot bypass integrity, project isolation, or Tier C policy.

Delegation is optional, trusted, project-scoped, authority-class scoped, and time/scope bounded. Caller arguments cannot claim a role. Initial local single-user MVP requires no generic multi-tenant RBAC framework: retain user authority, only real trusted local reviewer identities/delegations, and fixed explicit high-impact gates. Delegation excludes unlisted classes and cannot delegate more authority than its issuer holds.

Decision admission locks and queries active decisions by project plus typed subject/scope. Compatible decisions may coexist only when their responsibilities do not conflict. A replacement requires an explicit `supersedes` target. An incompatible candidate without valid supersession becomes `conflict`; timestamp or “latest file” never chooses a winner. Conflict blocks affected publication/acceptance and marks dependent knowledge/checkpoints discussion-required or qualified/stale.

Supersession is append-only and atomic. The transaction verifies same project, compatible lineage/subject/scope, sufficient authority, active predecessor, current candidate dependencies, and current impact root before activating the successor and marking the predecessor superseded. Dependent knowledge is not rewritten to match the new choice; it enters bounded reconciliation and receives a new accepted version only after its own authority/provenance checks.

Revocation removes current applicability without erasing history and may have no replacement. Valid triggers include authority withdrawal, invalid premise, wrong project/scope, changed external constraint, or discovered invalid decision process. Revocation appends a reason-coded event, marks dependents stale/conflicting or `reconciliation_pending`, reopens affected criteria, qualifies checkpoints, and degrades current assurance while preserving historical achievement.

Review due and expiry are distinct. Stable decisions remain active until superseded/revoked. Temporary/vendor/workaround/external-policy decisions may carry review due; due status becomes attention/qualified according to class and is not automatically false. A time-bound high-impact approval expires fail closed according to its explicit contract. Age alone never decides truth.

Premises are typed dependencies on current knowledge, evidence, decisions, environment/contract identities, or bounded premise codes. Premise invalidation causes the applicable `review_required`, `qualified`, `stale`, or conflict state and bounded blast-radius reconciliation. Free-form rationale cannot be the only dependency when a resolvable authority identity exists. Source count is not a vote.

Evidence may support premises, measure consequences, prove implementation alignment, or trigger review/revocation; it cannot ratify a normative selection. Knowledge references active decision IDs/versions rather than duplicating their full rationale. Checkpoints record bounded decision identities/digests; they are not rewritten when lineage advances. Resume resolves current successor/conflict and surfaces the next safe action.

Decision commit uses a short atomic PostgreSQL transaction:

```text
lock project + typed decision subject/scope
  → validate candidate/input digest and active binding generation
  → resolve trusted authority/delegation and tier
  → verify current required dependencies/premises
  → detect compatibility/conflict
  → validate supersession or revocation target
  → append immutable decision event and update active projection
  → enqueue/coalesce bounded invalidation root
  → commit
```

Invalidation may continue asynchronously; committed decision authority remains valid while affected dependents are explicitly `reconciliation_pending`. Failed transactions create no partial decision, receipt, supersession, or authority update.

The control room displays active version/authority/tier, selected option, bounded alternatives/rationale, premises, predecessor/successor, affected direct/indirect records, implementation alignment, current assurance, and available authorized actions. High-impact replacement/revocation may show a bounded non-authoritative impact preview, but commit-time state is recomputed under lock.

Acceptance fixtures must prove at minimum: Tier A stays within frozen bounds and need not create durable authority; Tier B rejects untrusted self-ratification; Tier C rejects auto mode and insufficient delegation; caller-supplied roles cannot grant authority; explicit user intent still passes transaction checks; two incompatible active decisions cannot coexist; timestamp cannot resolve conflict; supersession preserves immutable predecessor and requires explicit target; revocation without replacement reopens only dependents; review due differs from revoked/expired; invalid premise triggers bounded reconciliation; evidence/benchmark cannot self-ratify a choice; decision change does not rewrite knowledge/checkpoint history; failed transaction leaves no partial authority; and projection rebuild reproduces active/conflict/superseded/revoked lineage.
