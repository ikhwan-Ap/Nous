# Hermes Decision Candidate Lifecycle Plan

Date: 2026-07-01
Status: ACHIEVED — implemented as Phase 6 decision-candidate lifecycle
Completed: 2026-07-03
Related achievement: `docs/plans/achieved/HERMES_TOPIC_9_TO_16_ACHIEVEMENTS.md`

## Why This Exists

The old framing, `approved rules persistence`, is too narrow.

The real need is not “save a rule when PM says approve”. The real need is:

1. PM and Hermes discuss project/governance behavior.
2. Hermes notices a repeatable conclusion, correction, preference, or decision.
3. Hermes proposes it as a candidate.
4. Hermes compares it against previous approved rules, decisions, memory, and artifacts.
5. Hermes tells PM whether this is new, updates an old item, conflicts with old knowledge, or supersedes it.
6. PM approves/rejects/edits.
7. If approved, Hermes persists it with lineage so future sessions know where it came from.

This should prevent future “bongkar pasang” caused by an MVP that only stores loose rules without lifecycle, source, freshness, or conflict handling.

## Current State

### Existing Pieces

- `feedback_rules` MCP exists.
- `feedback-loop.ts` can track repeated critic patterns.
- `feedback-loop.ts` can create pending proposals after repeated critic findings.
- `feedback-loop.ts` can approve/reject proposals into `config/rules/`.
- Artifact lifecycle exists:
  - generated
  - promoted
  - expired
  - promotable check
- Artifact registry/events exist for executor/advisor artifacts.
- Knowledge promotion exists from artifact to assistant knowledge.

### Missing Pieces

- PM discussion is not detected as a candidate source.
- Candidate extraction is too narrow; currently critic-pattern based only.
- No comparison against old rules/decisions/artifacts.
- No status model for new/update/supersede/conflict/stale.
- No PM approve/reject/edit UX for candidate lifecycle.
- No lineage from chat discussion to candidate to approved item.
- No durable record of candidate health over time.
- No clear rule that newest approved item wins while older context is still surfaced.

## Principle

Newest approved item wins.

But Hermes must still surface prior context:

- previous approved rule/decision
- related artifact
- source chat / source evidence
- why the new item supersedes or updates the old one

The old item should not silently disappear. It should become superseded/retired with lineage.

## Scope

This plan is project-agnostic.

It must work for:

- Hermes framework rules
- SmartPOS product rules
- future projects
- workspace-level governance
- global assistant behavior

No rule should hardcode one project as special unless the candidate scope is explicitly `project:<slug>`.

## Candidate Sources

Hermes should propose candidates from multiple sources, not only critic feedback.

### 1. PM Discussion

Examples:

- PM corrects Hermes behavior.
- PM says “harusnya begini”.
- PM explains why an earlier assumption is wrong.
- PM sets workflow preference.
- PM says previous rule is too rigid/generic.
- PM clarifies priority logic.

### 2. Artifacts

Examples:

- an advisor/executor artifact is promoted
- a plan is marked achieved
- a technical finding is promoted to evidence
- an old artifact expires or becomes contradicted

### 3. Feedback/Critic Patterns

Examples:

- repeated raw-snippet leakage
- repeated evidence weakness
- repeated scope routing error
- repeated validation/reporting issue

### 4. Explicit PM Decision

Examples:

- “approve this direction”
- “defer this”
- “this is now the source of truth”
- “this replaces the old one”

## Candidate Types

A candidate is not always a rule.

Types:

- `rule` — behavior that should be applied in future runs
- `decision_note` — PM decision/context, not directly auto-applied
- `workflow_preference` — how Hermes should plan/execute work
- `evidence_note` — promoted factual finding tied to artifact/source
- `supersession` — old item should be replaced/retired

## Candidate Fields

Minimum fields:

```ts
type DecisionCandidate = {
  id: string;
  type: 'rule' | 'decision_note' | 'workflow_preference' | 'evidence_note' | 'supersession';
  scope: 'global' | 'workspace' | `project:${string}`;
  title: string;
  summary: string;
  proposedAction: string;
  sourceRefs: SourceRef[];
  relatedArtifactIds: string[];
  relatedRuleIds: string[];
  relatedDecisionIds: string[];
  status: CandidateStatus;
  resolution: CandidateResolution;
  confidence: number;
  createdAt: string;
  updatedAt: string;
};
```

Source refs:

```ts
type SourceRef = {
  kind: 'chat' | 'artifact' | 'memory' | 'decision' | 'file';
  id?: string;
  path?: string;
  quote?: string;
  createdAt?: string;
};
```

## Candidate Status

Candidate lifecycle:

- `draft` — detected, not yet shown to PM
- `pending_pm` — shown to PM, waiting approval/reject/edit
- `approved` — PM approved and persisted
- `rejected` — PM rejected
- `deferred` — PM postponed
- `superseded` — replaced by newer approved candidate

Approved item health:

- `active` — current and applicable
- `stale` — old, needs review
- `contradicted` — conflicts with newer evidence/discussion
- `superseded` — replaced by newer approved item
- `retired` — intentionally disabled

Compare result:

- `new` — no strong prior match
- `duplicate` — already captured
- `update` — modifies an existing item
- `conflict` — contradicts existing item
- `supersede` — should replace existing item
- `obsolete` — old item should be retired

## Detection Logic

Hermes should not require PM to say exact magic words like “jadikan rule”.

Instead, Hermes should detect candidate signals and ask PM.

Strong candidate signals:

- “harusnya …”
- “yang benar …”
- “jangan … karena …”
- “ini bukan generic …”
- “kalau X, harus Y”
- “sebelumnya salah/kurang/terlalu rigid”
- PM explains a repeatable principle, not a one-off task
- PM corrects a previous persisted/assumed rule

Weak signals:

- brainstorming only
- jokes/small talk
- one-off preference
- temporary workaround
- unclear scope

Detection output should be proposal, not automatic persistence.

Hermes should say something like:

> Ini kelihatan seperti kandidat rule/workflow preference. Mau saya simpan sebagai candidate untuk PM approval? Ini juga tampaknya mengubah rule lama X.

## Compare / Resolver Logic

When a candidate is detected, Hermes must compare it against existing state.

Inputs:

- candidate text
- approved rules
- pending proposals
- decision notes
- promoted artifacts
- assistant knowledge
- achieved plans
- active plan docs

Matching dimensions:

- scope
- type
- topic/domain
- normalized text
- semantic fingerprint
- source recency
- artifact lifecycle state
- current enabled/disabled state

Resolver output:

```ts
type CandidateResolution = {
  kind: 'new' | 'duplicate' | 'update' | 'conflict' | 'supersede' | 'obsolete';
  targetIds: string[];
  previousSummary?: string;
  why: string;
  newestApprovedWins: boolean;
  shouldSurfacePriorContext: boolean;
};
```

Rule:

- newest approved item wins
- prior item is surfaced, then marked superseded/retired if PM approves
- Hermes must not silently overwrite old context

## Artifact Integration

Artifacts are part of the lifecycle.

Candidate can reference artifacts when:

- an artifact is newly generated
- an artifact is promoted
- an artifact becomes stale/expired
- a candidate is derived from artifact content
- a candidate updates a previous artifact-derived item

Artifact eligibility check:

- artifact exists
- lifecycle state is promotable or already promoted
- not expired
- digest/path available if file-backed
- source scope matches candidate scope
- not contradicted by newer approved candidate

If artifact is old but relevant, Hermes should surface:

- artifact id
- artifact state
- created/promoted/expired date
- why it is still relevant or stale

## PM Approval UX

When candidate is ready, Hermes should present:

- candidate summary
- scope
- type
- source quotes/artifacts
- compare result
- previous related item if any
- recommended action

PM actions:

- approve as new
- approve as update
- approve as supersede
- reject
- edit then approve
- defer
- retire old item

Example prompt:

```txt
Candidate detected: Workflow preference
Scope: workspace
Resolution: update_existing
Previous: rule_abc — “Prefer low-risk split before refactor”
New: “Refactor order is risk/context dependent; high-critical work can go first when blocking.”
Why: PM corrected rigid low-risk-first logic.
Source: chat:2026-07-01#turn-xx

Approve?
1. approve update
2. approve supersede
3. edit
4. reject
5. defer
```

## Persistence Model

Approved candidate should persist as durable item with lineage.

Minimum persisted fields:

- id
- type
- scope
- title
- content
- status
- health
- source refs
- related artifacts
- supersedes ids
- superseded by id
- approved by
- approved at
- created at
- updated at

Persistence target can be JSON first, DB later.

Suggested initial files:

- `data/decision-candidates.json`
- `config/rules/*.md` only for approved `rule` type
- `data/decision-lineage.json` for links if not using DB yet

DB can replace this later, but JSON must preserve schema compatibility.

## Why Not Just MVP Rules

A simple MVP that only says “approve rule → save file” creates bottlenecks:

- PM has to remember when to persist
- generic rules break multi-project behavior
- old rules are not updated cleanly
- artifacts are ignored
- contradictions become invisible
- future sessions cannot know why a rule exists
- high-critical changes can be blocked by wrong low-risk-first assumptions

The lifecycle must be designed before implementation to avoid repeated teardown.

## Non-Goals

Not in first implementation:

- automatic apply without PM approval
- semantic embedding service dependency
- hidden overwrite of approved rules
- global rules that override project scope without explicit priority
- autonomous execution based on candidate approval

## Implementation Phases

### Phase A — Schema + Storage

- Add candidate schema.
- Add JSON storage.
- Add status/health/resolution fields.
- Add tests for load/save/migration defaults.

### Phase B — Candidate Detector

- Detect PM discussion candidate signals.
- Detect source kind: chat/artifact/critic.
- Produce draft candidates only.
- No auto-persist.

### Phase C — Resolver

- Compare candidate against approved rules/proposals/artifacts.
- Return new/update/conflict/supersede/duplicate.
- Enforce newest-approved-wins rule.
- Surface prior context.

### Phase D — PM UX / MCP

Extend `feedback_rules` or create new tool `decision_candidates`.

Actions:

- `detect`
- `list`
- `detail`
- `approve_new`
- `approve_update`
- `approve_supersede`
- `edit`
- `reject`
- `defer`
- `retire`

### Phase E — Artifact Linkage

- Link candidates to artifacts.
- Check artifact freshness/eligibility.
- Mark old artifact-derived items stale/superseded when new approved candidate replaces them.

### Phase F — Apply Rules Read-Only

- Approved rules can influence routing/answer framing.
- Must show source/lineage when rule affects answer.
- No autonomous execution.

## Acceptance Criteria

1. PM correction can become a pending candidate without magic trigger phrase.
2. Candidate shows whether it is new/update/conflict/supersede.
3. Candidate surfaces previous related rule/decision/artifact.
4. Newest approved candidate wins.
5. Older item is marked superseded/retired, not deleted.
6. Artifact state affects eligibility.
7. PM can approve/reject/edit/defer.
8. Approved candidate stores lineage.
9. Multi-project scope is respected.
10. No generic global rule silently overrides project-specific rule.

## Open PM Decisions

1. Should this be a new MCP tool `decision_candidates`, or extend `feedback_rules`?
2. Should initial persistence be JSON first, DB later?
3. What counts as PM source identity in CLI/chat context?
4. Should artifact-derived candidates require promoted artifact only, or generated artifact is enough for proposal?
5. Should stale approved items be auto-surfaced during relevant answers, or only in candidate review?

## Current Recommendation

Do not implement a narrow `rules persistence` toggle.

Implement decision-candidate lifecycle first:

- candidate detection
- resolver/compare
- PM approve/edit/reject
- lineage persistence
- artifact linkage

Then rules persistence becomes one output of that lifecycle, not the whole system.
