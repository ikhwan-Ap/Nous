# Nous — Evidence and Acceptance Specification

- **Status:** Ratified product/architecture specification with integrated E1–E5 slices. Pure bounded dependency-aggregate derivation is accepted at `f129da9f63d1f43e1c128b3dc347e64252de9689`; persistence/caller integration, resumable invalidation, dead-letter retention, and tool-defect disposition remain active work
- **Updated:** 2026-08-29
- **Owner:** Nous persistence, evidence verification, and acceptance evaluation
- **Depends on:** `NOUS_LIVING_PRD.md`, `NOUS_MULTI_PROJECT_CONTINUITY.md`, PostgreSQL lifecycle authority, project runtime filesystem
- **Inputs:** Bounded artifact streams, execution receipts, claim-binding proposals, verification requests, dependency state
- **Outputs:** Project-scoped immutable artifact metadata, verified claim bindings, dependency graph edges, verification receipts, acceptance evaluations, tombstones
- **Authority:** PostgreSQL lifecycle records and events; filesystem stores immutable content-addressed bytes only
- **Failure behavior:** Missing/corrupted/drifted bytes, uncontained paths, wrong project bindings, or unverified claims fail closed (marked `stale`, `conflict`, `unavailable`, or `revoked`); promotions roll back atomically with no partial authority
- **Acceptance:** Full DoD ladder validation for evidence identity against isolated PostgreSQL without raw payload leakage
- **Non-goals:** No raw artifact bodies in PostgreSQL; no LLM- or agent-agreement-based self-PASS; no cross-project evidence leakage; no uncontained file traversal; no speculative application encryption before concrete multi-tenant/regulated threat model requires it

---

## 1. Document-body storage boundary

Human-readable source and governance documents remain files in their canonical project locations. PostgreSQL does not store complete PRD, plan, architecture, source, report, or evidence document bodies merely to make retrieval convenient.

PostgreSQL may store only bounded project-scoped control data derived from a document:

- document identity/class and canonical pointer;
- project and registered-root identity;
- digest, byte size, schema/version, timestamps, freshness, and retention state;
- lifecycle status, authority references, supersession/correction lineage, dependencies, and review receipts;
- independently addressable typed project-knowledge records that were explicitly reviewed/ratified, each with provenance back to source pointers/digests;
- bounded summaries only where the relevant contract explicitly permits them; never a hidden copy of the document body.

```text
canonical document file
  → inspect pointer + containment + digest + size + freshness
  → PostgreSQL stores metadata/provenance/lifecycle state
  → bounded candidate knowledge is reviewed
  → PostgreSQL stores accepted typed knowledge records, not the source document
```

The file is the readable source artifact; PostgreSQL is authority for its registration, lifecycle, decisions, accepted structured knowledge, and whether claims remain current. A missing or digest-drifted file invalidates dependent records. Database metadata alone never proves that document bytes still exist or match.

## 2. Evidence deduplication and retention law

Evidence uses a hybrid representation without storing the body twice: immutable bounded artifact bytes remain in the project evidence area, while PostgreSQL stores the project-scoped artifact identity, canonical pointer, digest algorithm/version, digest, byte size, evidence/claim bindings, dependency fingerprint, verification receipts, references, lifecycle state, and retention state.

Artifact equality is determined from bytes, not filename, timestamp, label, summary, or model judgment:

```text
bounded artifact candidate
  → stream bytes once through the approved digest algorithm
  → compute digest + byte size
  → resolve project-scoped artifact identity from algorithm + digest + size
  → no matching identity: atomically publish one immutable canonical body
  → matching identity: re-inspect containment and existing bytes
       matching bytes/digest/size: reuse canonical body
       missing or mismatching bytes: conflict/quarantine; never silently replace
```

The baseline digest is lowercase SHA-256 over the exact raw artifact bytes, computed as a stream with Node.js `node:crypto`; no fuzzy matching, semantic similarity, or new dependency participates in artifact identity. The identity records `sha256` plus its algorithm version, digest, and byte size. A digest match is the normal deduplication key; byte size is an additional corruption guard. JSON whitespace/key-order differences therefore remain different artifacts in the MVP; schema-specific canonical JSON is deferred until measured duplication justifies it and must never apply to arbitrary files. The canonical artifact is immutable and content-addressed within the project boundary. Mutable source documents are not rewritten into place as evidence: each accepted changed byte sequence creates a new artifact identity/version and links to its predecessor. Cross-project bodies are not automatically reused or accepted even when their digests match; applicability and evidence authority remain local to each project.

Operation identity and content identity answer different questions:

- same operation/idempotency key plus the same validated input and digest is an exact retry and creates neither a second body nor a second receipt;
- the same operation/idempotency key with changed input or digest is `idempotency_conflict`, never an update;
- a distinct legitimate run producing the same digest reuses the body but may append one small run-specific verification receipt;
- a changed digest creates a new immutable body/evidence version and explicit correction or supersession lineage.

Nous does not continuously rewrite artifacts. Freshness is evaluated from current dependency identities/digests, authority, registered project root, and artifact availability. Unchanged dependencies keep referenced evidence current; relevant change marks it qualified, stale, conflicting, unavailable, or revoked according to the affected claim and requires revalidation where acceptance depends on it.

Retention is reference-safe rather than age-only:

```text
pending/rejected/intermediate and unreferenced
  → class-specific grace period
  → first reference and active-lease scan
  → mark cleanup candidate
  → second reference scan after the grace boundary
  → delete artifact payload atomically
  → retain bounded PostgreSQL tombstone and lineage

referenced/current/legal-or-audit hold
  → retain payload; age alone cannot delete it
```

The one-shot retention/payload-janitor worker processes bounded fair project batches. It must fail closed when PostgreSQL or reference authority is unavailable and must not delete while registration, promotion, verification, or a lease is active. Tombstones retain only bounded identity, digest/size, former canonical relative pointer identity, lifecycle dates, disposition reason, and supersession lineage—never the expired body, raw output, secret, or broad machine path. Website projections expose active, pending expiry, quarantined, cleanup-eligible, and tombstone storage totals so accumulation remains observable.

Initial retention values are implementation policy to freeze and test in the evidence lane rather than domain vocabulary; the product law requires bounded class-specific periods, reference safety, two scans, and fail-closed deletion, not permanent payload retention.

## 3. Claim anchor and granular drift law

Evidence supports one or more explicit project-local claims through deterministic artifact-class anchors. A whole artifact registration proves artifact identity and integrity only; it does not imply that every claim attributed to the document is supported. Each binding records the whole-artifact SHA-256 plus a bounded selector, selector version, selected-content digest, claim/criterion identity, and dependency/context identities. Line/column ranges are navigation hints only and never authority.

The selector and digest mechanism is class-specific and standards-first:

- Markdown is parsed according to a frozen CommonMark version. The selector is an unambiguous heading ancestry path plus occurrence identity (or an explicit project-authored stable section ID where the accepted document format supports one); the selected exact UTF-8 section byte range is SHA-256 hashed. Duplicate/ambiguous headings fail closed rather than using fuzzy matching.
- JSON uses RFC 6901 JSON Pointer after strict parse and schema validation. A selected semantic subtree may use RFC 8785 JCS bytes and SHA-256 only when it satisfies I-JSON/JCS constraints; otherwise it fails closed or falls back to whole-artifact raw-byte evidence. RFC 8785 canonicalization is for an explicitly selected JSON subtree, not baseline whole-artifact deduplication.
- OpenAPI uses validated document version plus RFC 6901 paths to operation/schema subtrees and the same bounded canonical-subtree rule.
- Source-code evidence uses current native LSP/syntax symbol identity where available plus exact live file/blob digest and bounded source-range digest. Graphify may help locate candidates but does not resolve or verify the anchor. Unsupported language/ambiguous symbol falls back to exact whole-file evidence or explicit review; no regex/fuzzy symbol guess becomes authority.
- Test reports use validated report schema and stable suite/test/case identity plus the bounded result-record digest. Binary/image evidence defaults to the entire raw artifact digest; regions are navigation metadata unless a separately versioned deterministic extractor is accepted.

No generic fuzzy hash, embedding similarity, LLM similarity score, or nearest-section search may establish identity, equivalence, freshness, or claim support. An LLM may propose a claim-to-anchor candidate for review, but deterministic resolution and local review/ratification establish the binding.

Drift evaluation is conservative:

```text
whole artifact digest unchanged + anchor resolves + selected/context digests unchanged
  → current
whole artifact changed + anchor uniquely resolves + selected and required context digests unchanged
  → qualified (unaffected content is usable only within its recorded claim scope)
selected/context digest changed
  → stale and re-review required
selector missing
  → unavailable
selector ambiguous, parser/schema version incompatible, or conflicting identity
  → conflict; never choose the nearest match
```

A `qualified` result never silently restores whole-document authority or PASS. Claim dependencies define the required context envelope: heading ancestry and governing decision/version at minimum, with neighboring sections included only when the reviewed claim binding declares them relevant. This avoids both global invalidation from unrelated edits and false continuity when surrounding context changes meaning. Every parser, selector, and canonicalizer version is persisted so an implementation upgrade causes explicit re-index/revalidation rather than changing old results invisibly.

Standards baseline: NIST FIPS 180-4 SHA-256 for integrity digests, CommonMark 0.31.2 for Markdown block/heading parsing, RFC 6901 for JSON selectors, and RFC 8785 only for validated I-JSON canonical subtrees. Implementations must use stdlib or an already-installed conformant parser before adding a dependency, and parity fixtures must freeze duplicate headings, moved lines, reordered JSON keys, changed surrounding context, missing anchors, and parser-version changes.

## 4. Evidence authority, promotion, correction, and revocation law

Evidence authority separates six responsibilities: producer, claim-binding proposer, deterministic inspector, semantic reviewer, promotion transaction, and acceptance evaluator. A component may combine deterministic mechanics only when doing so grants no semantic, approval, or acceptance authority. No producer statement, tool label, agent confidence, second-agent agreement, or raw `PASS` string verifies itself.

```text
producer creates bounded artifact
  → proposer submits typed artifact/anchor/claim binding
  → inspector verifies project, containment, bytes, digest, schema, anchor,
     producer/capsule/generation, dependencies, and forbidden-data bounds
  → semantic review when the claim class requires meaning or approval
  → promotion transaction revalidates and commits verified evidence
  → acceptance evaluator applies the complete frozen criterion set
```

Responsibilities and prohibitions are fixed:

- Producers include the host/subagent, approved native runner, browser adapter, deterministic worker, user-authored document, or authorized external system. They may produce an artifact and bounded claimed outcome; they cannot set authoritative `verified`, criterion PASS, or plan achievement.
- Claude Code/LLM may propose a typed artifact-to-anchor-to-claim binding and may provide bounded review assistance. It cannot ratify meaning, mint approval, promote evidence, lower risk, or close acceptance.
- The inspector proves only deterministic integrity and admissibility: trusted active project/binding, canonical pointer containment and symlink safety, availability, SHA-256/size, schema/parser/selector versions, unique anchor resolution, selected/context digests, producer/capsule/generation, dependency fingerprint, and forbidden durable-data checks. Technical validity does not prove semantic applicability.
- The reviewer decides semantic applicability only for the active project and recorded claim scope. Review can accept, correct, reject, or defer; it cannot bypass deterministic inspection or missing frozen acceptance obligations.
- Promotion is an atomic deterministic transaction boundary. It locks candidate identity, re-resolves project/generation and current claim/criterion, re-inspects artifact availability/digest/dependencies, verifies the required review/approval receipt, reuses or inserts artifact metadata, records verified evidence and claim bindings, and appends the lifecycle event. Failure rolls back and leaves the criterion open. The transaction cannot manufacture its own semantic receipt.
- The acceptance evaluator closes only the exact complete frozen criterion set using current admissible evidence and authority. Verified evidence is not criterion PASS; criterion PASS is not plan achievement.

User participation is optional for deterministic mechanical evidence and ordinary low-risk execution. A user may explicitly review, approve, reject, correct, or request promotion of an eligible candidate through the bounded host/control-room flow. A user promotion request is an authority receipt and intent—not a direct database mutation: the same deterministic inspector, project/generation checks, promotion transaction, and acceptance gates still run. User absence must not block Tier A evidence whose frozen contract permits automatic promotion; user presence must not override a failed integrity/security check or missing high-impact approval.

Evidence follows three initial authority tiers:

| Tier | Typical evidence | Required path |
|---|---|---|
| A — mechanical | approved typecheck/build/test/schema result, digest/containment receipt | independent deterministic inspector → atomic promoter → frozen acceptance evaluator; no user required |
| B — semantic project | PRD/taxonomy meaning, architecture consequence, UX observation, applicability | inspector → optional user or authorized local reviewer acceptance → promoter |
| C — high impact | security/RBAC, destructive migration, tenant isolation, production cutover, compliance/legal | inspector → independent specialist review → explicit authorized approval → promoter; auto mode cannot bypass |

“Independent” means the verification authority does not derive truth solely from the producer claim. It does not require a second LLM for every result. An approved native runner plus independently validated structured output is sufficient for a closed mechanical criterion; two agents agreeing remain non-authoritative proposals. Tier assignment is universal risk/lifecycle policy plus accepted project criterion metadata, never hardcoded project vocabulary or caller-selected trust.

Correction and revocation are append-only:

```text
correction
  → create a new evidence version and explicit corrects/supersedes edge
  → preserve the old record and re-evaluate dependents

revocation
  → append reason-coded revocation event
  → state becomes revoked without erasing verified history
  → invalidate dependent criteria, knowledge, checkpoints, and achievement
  → reopen affected acceptance until replacement proof exists
```

Revocation triggers include missing or changed bytes, dependency or decision drift, approval withdrawal, a defective/untrusted runner, parser/schema defect, wrong-project binding, and discovered corruption. Semantic revocation uses the applicable authority review; deterministic integrity failure can fail closed immediately. Durable reasons are bounded codes/metadata only—never raw secret, source body, transcript, or unrestricted output.

Cross-project evidence remains precedent-only. The active project must create a local proposal, re-inspect bytes/applicability/dependencies, obtain its required local review, and create its own evidence binding. Another project’s PASS cannot close local acceptance.

The website/control-room exposes each state separately—producer claim, integrity inspection, semantic binding review, promotion, criterion verification, and plan achievement—plus missing requirements and revocation impact. It must never collapse them into one green PASS badge.

Acceptance fixtures for this law must prove at minimum: producer self-PASS is ignored; Tier A promotes without a user when its frozen contract is satisfied; a user can request valid promotion but cannot bypass failed inspection; Tier B waits for an authorized local receipt; Tier C rejects auto mode; changed input on an idempotency identity conflicts; transaction failure commits no partial authority; verified evidence alone leaves an incomplete criterion open; correction preserves lineage; revocation reopens only affected dependencies; and cross-project evidence cannot close a local criterion.

## 5. Evidence confidentiality, body access, and disclosure law

Evidence storage uses four closed behavioral classes rather than an unrestricted public/private flag:

- `metadata_only`: no artifact file is required; PostgreSQL stores a bounded typed receipt such as digest verification, approval/revocation, approved runner exit/result summary, promotion outcome, or freshness transition;
- `durable_bounded`: immutable sanitized bytes are required for later re-inspection and remain under the contained project evidence area, with PostgreSQL storing only pointer/digest/size/class/lifecycle metadata;
- `ephemeral_input`: raw input may be read transiently to derive a bounded receipt or sanitized artifact, then is destroyed according to the operation contract and never becomes canonical evidence;
- `prohibited`: secrets/credentials/tokens, raw prompts/transcripts/model internals, raw stdout/stderr or command logs, unrestricted source/diffs/environment dumps, browser cookies/storage/arbitrary DOM or page text, and broad machine paths cannot persist in artifact storage, PostgreSQL, memory, lifecycle events, capsules, or Git.

Unknown storage classes fail closed. Prohibited material is rejected and destroyed as soon as safely possible; quarantine is only a bounded disposition while destruction/review occurs, never long-term storage of the prohibited value. Durable reason records use closed codes and scanner/sanitizer versions and never echo the detected value.

Metadata is the default disclosure surface. Website projections, resume, checkpoints, memory, notifications, workers, and evidence status may receive bounded artifact identity, class, digest/size, state, claim binding, freshness, and availability; they do not receive body content. A body is never automatically loaded by a status page, resume compiler, notification, or default capsule.

Body access is explicit and local:

```text
explicit artifact/anchor inspection request
  → trusted active project/session and allowed action
  → server resolves canonical pointer; caller supplies no arbitrary path
  → containment/symlink, availability, current digest, class, and size recheck
  → exact bounded anchor resolution when preview is requested
  → deterministic redaction and byte/token cap
  → transient local response; no second durable copy
```

Full local body access additionally requires an artifact class that permits it and a body within its configured bound. A digest drift, wrong project/session, unknown class, containment failure, unavailable bytes, oversize body, or failed redaction rejects disclosure. PostgreSQL unavailability fails closed for access requiring current authority. The control room exposes metadata and an explicit inspect action, not arbitrary file browsing.

Claude Code/LLM review receives only the exact permitted bounded, redacted, digest-bound section transiently through host permissions. The durable review output is a typed verdict/issue code plus artifact/anchor/selected digest and reviewer/contract version. Raw selected body, prompt, transcript, complete model response, chain of thought, and unrestricted source never become durable state. Nous remains a lifecycle boundary, not an unrestricted source proxy; Claude Code native reads remain subject to host and project permissions.

Secret/data inspection is bounded and honest. The inspector combines closed-schema allowlists, forbidden-key traversal, known credential-pattern checks, type/MIME and size validation, and optional entropy-based candidate warnings. It may report `no_known_prohibited_pattern_detected`; it never claims an arbitrary body is guaranteed secret-free. Entropy alone cannot promote, destroy, or ratify because hashes, UUIDs, and fixtures may be high entropy. Durable structured allowlists are preferred over attempting to sanitize arbitrary blobs.

Sanitization is deterministic derivation, never in-place mutation:

```text
raw ephemeral input digest
  → named/versioned deterministic sanitizer
  → sanitized bounded bytes with a new digest and artifact identity
  → safe derivation receipt: input digest, sanitizer identity/version, output digest
  → destroy raw input when its class forbids retention
```

The raw input body/pointer is not retained when prohibited; only a safe digest and bounded derivation receipt may remain. A sanitizer/redactor version change creates a new derived artifact and explicit revalidation rather than rewriting history.

Stable-MVP browser evidence remains digest-only: raw screenshot/page capture, DOM/text, cookies, and storage are ephemeral and destroyed after deriving a bounded observation/receipt. A future durable sensitive-browser artifact class requires a separately ratified real use case, explicit opt-in, server-owned disposable target/origin binding, redaction, short retention, and body-access gate; it is not built speculatively.

There is no artifact body export, automatic upload, public link, telemetry body, or external backup feature in the initial lifecycle. A future external disclosure requires a separately designed flow with exact artifact selection, current-digest recheck, disclosure policy, redacted preview, explicit user confirmation, and a bounded disclosure receipt. Sending content externally remains an outward-facing action and cannot be inferred from local promotion.

Initial local storage relies on contained ignored runtime paths, OS filesystem permissions, bounded local endpoints, class restrictions, and retention. Nous does not invent application-level encryption or key management before a concrete threat model (multi-user/shared/remote/regulated storage) requires it; any later encryption design must preserve revalidation, recovery, retention, and key-loss semantics.

Acceptance fixtures must prove at minimum: metadata-only evidence creates no body; body is absent from resume/checkpoint/memory/notification; caller paths cannot select a file; wrong-project/digest/containment/redaction failures deny access; bounded preview is transient; unknown class rejects; forbidden values are not echoed or retained; sanitization yields a new versioned identity; raw browser material is destroyed while digest-only receipt remains; PostgreSQL metadata contains no arbitrary body field; and no external export route exists.

## 6. Evidence dependency graph and blast-radius invalidation law

Evidence validity dependencies are explicit project-scoped PostgreSQL authority edges and are separate from Graphify source-structure edges. Graphify may propose structural candidates for deterministic validation; it cannot create authority edges. Each evidence/claim/knowledge/criterion/checkpoint/current-assurance record declares the exact bounded identities, versions, digests, contracts, and context on which its validity depends. Unknown or incomplete dependency coverage is recorded as partial and yields `qualified` or `review_required`, never invented full currency.

The initial closed edge vocabulary is `derived_from`, `supports`, `governed_by`, `verified_by`, `depends_on`, `supersedes`, `corrects`, `invalidates`, and `referenced_by`. Allowed source/target classes and validity direction are schema-validated. `referenced_by` is an inverse navigation/index relation and does not create an additional validity dependency. Project taxonomy terms never become global edge types.

Granular edges are authority; an aggregate digest is only a shortcut. The pure bounded canonical derivation is implemented at `f129da9f63d1f43e1c128b3dc347e64252de9689`: it includes only validity edges, excludes inverse `referenced_by`, snapshots hostile input, and stores nothing. Reconciliation persistence/caller integration remains separate:

```text
sorted canonical dependency identity + version + digest + edge type
+ parser/selector/runner/inspector/sanitizer/contract versions
  → SHA-256 dependencyAggregateDigest

aggregate unchanged
  → skip unnecessary deep reconciliation
aggregate changed
  → bounded edge-level reconciliation and exact impact calculation
missing/corrupt edge state
  → fail closed as conflict/unavailable; never infer current
```

Invalidation starts from committed lifecycle facts—artifact/anchor/dependency change, correction/supersession/revocation, decision or approval change, accepted source-scope change, or published runner/parser/inspector/sanitizer/contract defect. A one-shot invalidation worker processes bounded fair project batches, advances only after an atomic committed transition, and never holds a PostgreSQL transaction while reading artifact bodies. Hooks only emit bounded observations; they do not traverse the graph.

Transitive traversal is allowlisted and bounded by active project, edge type, maximum depth, maximum nodes per batch, visited identity set, cycle detection, stable cursor, and lease/generation. Reaching a bound records `invalidation_pending` and resumes in a later invocation; affected dependents cannot remain current merely because traversal is incomplete. Primary authority dependencies must form a DAG: self-edges and cycles are rejected atomically. Inverse/navigation edges do not count as validity cycles.

Reconciliation yields `current`, `qualified`, `stale`, `conflict`, `unavailable`, `revoked`, or `invalidation_pending`. `qualified` preserves only explicitly unaffected claim scope and never means PASS. `stale` and `revoked` preserve history. Shared artifact bytes may support several local anchors, but each claim has its own selected/context digest and impact. Cross-project authority edges and traversal are forbidden; another project remains precedent-only.

Source invalidation is as granular as accepted dependencies permit. A Git HEAD change is a broad warning, not automatic proof that all evidence is stale. Exact accepted file/blob/symbol/source-scope identities drive impact where available. If a legacy record depends only on repository HEAD, coarse invalidation is the honest fallback until a new reviewed version records finer dependencies; old history is not rewritten. Native repo/LSP verification remains current authority, while Graphify only helps locate candidate scope.

Tool and protocol versions are validity dependencies, not decorative metadata. A published defect in a parser, selector, canonicalizer, runner contract, inspector, sanitizer/redactor, browser adapter, or acceptance evaluator finds evidence produced under that version, marks it review-required/revoked according to the defect, and reopens only dependent authority.

Invalidation propagates only through allowed dependent edges:

```text
changed/revoked dependency
  → affected evidence/claim becomes qualified|stale|conflict|unavailable|revoked
  → affected criterion reopens or loses current verification
  → dependent knowledge/checkpoint becomes qualified or stale
  → milestone/plan keeps immutable historical achievement
     while current assurance becomes degraded
```

Historical achievement is never erased or presented as current PASS after its assurance degrades. A checkpoint is not rewritten; Resume resolves current authority and reports unaffected context, affected references, and the next safe revalidation/discussion action.

Before an explicit semantic/high-impact revocation, the control room may show a bounded direct/indirect/unaffected impact preview. Preview has no authority. Commit-time processing locks and re-resolves current dependencies so stale preview data cannot determine the result. Deterministic integrity/security failure may fail closed without waiting for confirmation; its impact remains observable.

This design deliberately accepts five costs: dependency-edge storage, versioned-contract bookkeeping, bounded worker backlog, occasional coarse invalidation for legacy/incomplete records, and user-visible `qualified`/`invalidation_pending` states. These costs prevent the worse failures of project-wide false staleness, hidden stale PASS, cross-project leakage, silent parser/runner defects, and checkpoints that continue from invalid evidence. Controls are YAGNI-bounded: no generic graph database, no distributed traversal service, no fuzzy edge discovery, and no background daemon; PostgreSQL relations, indexed adjacency queries, one-shot workers, and measured limits are sufficient until profiling proves otherwise.

Acceptance fixtures must prove at minimum: unrelated section/source changes do not stale an unaffected claim; selected/context changes do; decision and approval supersession reaches only dependents; aggregate digest mismatch triggers edge reconciliation; corrupt/missing edges fail closed; cycles/self-edges reject; worker bounds yield resumable `invalidation_pending`; cursor does not advance on failure; parser/runner defect invalidates evidence from the affected version; legacy HEAD dependency degrades coarsely and honestly; cross-project edge insertion/traversal rejects; revoked evidence reopens only dependent criteria/knowledge/checkpoints; and historical achievement remains visible while current assurance degrades.

## 7. Evidence identity, repeat-run, coexistence, and supersession law

Artifact identity, evidence-binding identity, operation identity, and run receipt identity are separate. This prevents both duplicate storage and accidental replacement of distinct proof:

```text
artifact identity
  = projectId + digest algorithm/version + raw-byte SHA-256 + byte size

evidence-binding identity
  = projectId + claim/criterion + proof role/class + anchor/selected digest
    + dependency fingerprint + inspector/runner/contract versions

operation identity
  = stable idempotency key + validated input digest

run receipt identity
  = trusted run/capsule/generation identity + binding identity
```

Admission classifies a candidate deterministically:

- the same operation identity, validated input, artifact digest, and binding is an exact retry: return the committed result and create no body, evidence, event, or receipt duplicate;
- a distinct legitimate run with the same artifact and binding reuses the one immutable artifact body and current evidence binding, and may append one bounded run-specific verification receipt;
- the same artifact supporting a different claim/criterion creates a distinct evidence binding without copying the body;
- a different proof role/class for the same criterion coexists when the frozen criterion requires complementary proof; it does not supersede another required role;
- the same claim and proof role with changed artifact, selected/context digest, dependencies, or contract version creates a new immutable evidence version and an explicit predecessor/successor edge;
- a wrong prior binding is corrected by a new version with `corrects`/`supersedes` lineage;
- proof discovered to be inadmissible is revoked and reopens dependents; revocation is not ordinary supersession.

Supersession is explicit, never inferred merely because two evidence records mention the same criterion. The promoter may supersede only an active predecessor in the same project, claim, proof role, and accepted lineage when the new version satisfies that role’s current contract. Complementary corroborating evidence remains concurrently current where the criterion requires it.

Artifact bodies and historical evidence records are immutable. Lifecycle events are append-only; current projection fields such as `current`, `qualified`, `stale`, `superseded`, `revoked`, and `payload_expired` may change only by applying committed events. No update overwrites the bytes, original binding, verification receipt, or authority that existed at an earlier time.

A superseded evidence payload remains while any active checkpoint, decision, knowledge provenance, criterion history, audit hold, correction/revocation investigation, or shared local artifact reference needs its body. Once all references are inactive, it enters the class-specific grace period and two-scan retention flow. Deletion is at the artifact-body reference level: a body shared by another current binding or receipt cannot be removed. After safe deletion, bounded PostgreSQL tombstones preserve identity, digest/size, state dates, disposition, and lineage without preserving the body.

The control room groups repeat runs under one binding and presents complementary roles and historical versions separately:

```text
Criterion
  → proof role
      → current evidence binding
          → repeat-run receipts
      → superseded/corrected/revoked versions (history)
```

It must not inflate evidence counts by presenting exact retries or same-binding repeat receipts as independent proof. Summary counts distinguish canonical bodies, active bindings, receipts, historical versions, and cleanup-eligible payloads.

Acceptance fixtures must prove at minimum: exact retry creates no duplicate row/event/body/receipt; a distinct identical run creates one receipt only; one body can support separate claim bindings; complementary proof roles coexist; changed proof for the same role creates a version and explicit supersession; unrelated evidence for the same criterion is not superseded; correction and revocation have distinct lineage/effects; a referenced predecessor payload survives cleanup; a shared body survives while any local reference remains; and projection rebuild reproduces the same current/history grouping from append-only events.
