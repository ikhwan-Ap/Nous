# MD Mapping Analysis & Mitigation — my-monorepo

## Scope

Analisis ini membaca ulang `my-monorepo/md_mapping` setelah mapping dikembangkan menjadi 17 file.

```txt
Source: D:/App/laragon/www/JS-Project/my-monorepo/md_mapping
Mode: read-only terhadap my-monorepo
Output: Hermes trial workspace
```

## Current Mapping Inventory

`md_mapping/INDEX.md` sekarang menyatakan:

```txt
Mapping status: FINAL
Mapping files: 17
Project MD files: 1089
Backend modules: 87
Admin pages: 167
Mapping total size: ~138 KB
```

Exact scan saat ini:

```txt
TOTAL_MD=1106
```

Breakdown:

| Directory | Count |
|---|---:|
| final_agent | 675 |
| agent | 208 |
| root | 57 |
| resume_pm | 54 |
| final_decision | 39 |
| docs | 38 |
| md_mapping | 17 |
| agent-audit | 10 |
| apps | 5 |
| tasks | 3 |

Interpretasi:

```txt
1089 project MD + 17 md_mapping files = 1106 current MD
```

Jadi count mapping sudah konsisten jika `md_mapping/` tidak dihitung sebagai corpus asli.

## Files Reviewed

| File | Role | Status |
|---|---|---|
| `INDEX.md` | Master index final | Strong |
| `HERMES_CONTEXT.md` | Context loading strategy | Strong |
| `ACTION_ITEMS.md` | Work queue/action backlog | Strong but needs authority separation |
| `INTEGRATION.md` | How Hermes should use mapping | Strong |
| `CROSS_REFERENCE.md` | Parent-child doc relations | Strong |
| `VERIFICATION.md` | PM verification status | Strong |
| `MODULE_DEPENDENCY.md` | Module dependency graph | Strong |
| `PHASE_0_VERIFICATION.md` | Code vs documentation reality check | Very strong |
| `BUG_STATUS_UPDATE.md` | Fixed bugs still documented as open | Very useful |
| `UNDOCUMENTED_MODULES.md` | 57 undocumented modules | Very useful |
| `SUMMARY.md` | PM summary | Strong |
| `REMINDER.md` | Reminder/tracker | Useful |
| `UNMAPPED.md` | Gap analysis | Strong |
| `ACTIVE.md` | Active docs list | Useful but broad |
| `ARCHIVED.md` | Archive/dead-code analysis | Strong |
| `TIMELINE.md` | Evolution model | Strong |
| `WHY.md` | Cause-effect history | Strong |

## Overall Verdict

```txt
MAPPING_STRONG_FOR_HERMES_PHASE_0
RAG_NOT_READY_WITHOUT_RETRIEVAL_GUARDS
POSTGRES_NOT_READY_AS_CANONICAL_STATE
```

Mapping sekarang sangat layak untuk:

```txt
- Hermes Phase 0 reasoning
- PM review
- task/risk planning
- context loading
- action prioritization
- code-vs-doc verification planning
```

Belum layak untuk:

```txt
- raw RAG over all MD
- automatic canonical state
- Postgre as source of truth
- autonomous action/CNS decisions
```

## Strengths

### 1. Mapping is no longer just an index

Mapping sudah berubah dari daftar dokumen menjadi operating memory:

```txt
INDEX → where to start
HERMES_CONTEXT → what to load
INTEGRATION → how Hermes should use it
ACTION_ITEMS → what to do
VERIFICATION → what PM verified
PHASE_0_VERIFICATION → code reality
REMINDER → recurring tracking
```

### 2. Code-vs-doc verification is valuable

`PHASE_0_VERIFICATION.md` sangat penting karena menemukan bahwa:

```txt
- documentation coverage only ~35%
- code is better than docs in several areas
- 8 bugs marked OPEN in docs are already FIXED in code
- 57 backend modules were undocumented
- test coverage is low
```

This is exactly the kind of signal Hermes needs.

### 3. Authority candidates are visible

Locked/final/high-authority files are clearly mentioned:

```txt
PONDASI_UTAMA.md
TENANT_CONCEPT.md
Final.MD
ARCHITECTURE_LOCKED.md
final_decision/* contracts
final_agent/project/state/STATE.md
```

### 4. Integration guide is practical

`INTEGRATION.md` has concrete load paths per task type, which is better than letting RAG guess.

### 5. Reminder system helps human/agent memory

`REMINDER.md` converts forgotten work into tracked categories:

```txt
documentation updates
code fixes
smoke tests
PM decisions
test coverage
security
deployment
```

## Critical Gaps

### Gap 1 — Active docs are too broad

`ACTIVE.md` includes true authority docs, context docs, reference docs, agent states, redesign-paused docs, backlog specs, and legacy references.

Risk:

```txt
Hermes may treat all active docs as equal authority.
```

Mitigation:

```txt
Split active into authority tiers:
- active_authority
- active_operational
- active_reference
- active_backlog
- active_context_only
```

### Gap 2 — No machine-readable registry yet

Mapping is human-readable but not machine-readable.

Risk:

```txt
RAG/Postgre cannot safely filter by lifecycle, authority, sensitivity, or retrieval permission.
```

Mitigation:

Create:

```txt
MD_REGISTRY.yaml
```

Minimum fields:

```yaml
path:
title:
category:
lifecycle:
authority_level:
verification_status:
sensitivity:
retrieval_policy:
source_file:
reason:
```

### Gap 3 — RAG allowlist not formalized

`HERMES_CONTEXT.md` has Level 1-3, but there is no dedicated retrieval allowlist.

Risk:

```txt
RAG may retrieve archived/dead-code/sensitive-topic docs.
```

Mitigation:

Create:

```txt
RETRIEVAL_ALLOWLIST.md
RETRIEVAL_BLOCKLIST.md
```

Initial rule:

```txt
default retrieval = only HERMES_CONTEXT Level 1-3 + explicit task-specific docs
```

### Gap 4 — Conflict matrix missing

There are known conflicts:

```txt
bugs documented OPEN but code FIXED
Session scope doc stale
Laundry flow doc wrong
Decimal precision doc mismatch
Refresh token TTL mismatch
Inventory dual-write still active
```

Risk:

```txt
Agent may follow stale docs or overwrite valid code behavior.
```

Mitigation:

Create:

```txt
CONFLICT_MATRIX.md
```

Columns:

```txt
conflict_id
doc_claim
code_reality
authority
recommended_resolution
status
owner
```

### Gap 5 — Action items mix PM decisions, code fixes, docs updates, tests

`ACTION_ITEMS.md` is useful, but it mixes several kinds of work.

Risk:

```txt
Agent may treat PM decision blockers as executable tasks.
```

Mitigation:

Split or tag each item:

```txt
decision_required
code_fix
doc_update
test_required
security_hardening
deployment_blocker
```

### Gap 6 — Safety scan still blocks raw RAG

Earlier Hermes safety scan found sensitive-topic matches:

```txt
secret_keywords: 260 files
private_key_blocks: 0 files
customer_or_personal_data: 43 files
production_sensitive: 136 files
payment_sensitive: 113 files
```

Risk:

```txt
Even if not real secrets, these docs discuss sensitive areas and should not be default context.
```

Mitigation:

Add sensitivity metadata and retrieval policy:

```txt
public
internal
sensitive_topic
task_specific_only
retrieval_blocked
```

## Recommended Mitigation Plan

### P0 — Before RAG/Postgre

| ID | Action | Why | Output |
|---|---|---|---|
| M-001 | Create authority tiering | Avoid equal-weight active docs | `AUTHORITY_ORDER.md` or update existing Hermes authority |
| M-002 | Create retrieval allowlist | Prevent raw 1106 MD retrieval | `RETRIEVAL_ALLOWLIST.md` |
| M-003 | Create conflict matrix | Resolve stale doc vs code | `CONFLICT_MATRIX.md` |
| M-004 | Tag action item types | Separate PM decision vs executable task | `ACTION_ITEM_CLASSIFICATION.md` |
| M-005 | Create machine-readable registry draft | Prepare RAG/Postgre safely | `MD_REGISTRY.yaml` |

### P1 — Before Project Work

| ID | Action | Why | Output |
|---|---|---|---|
| M-006 | Convert 8 fixed bugs into doc update tasks | Docs stale | update target docs |
| M-007 | Formalize PM decision queue | Avoid blocker ambiguity | `PM_DECISION_QUEUE.md` |
| M-008 | Mark 57 undocumented modules as coverage backlog | Documentation coverage gap | `MODULE_DOC_BACKLOG.md` |
| M-009 | Define test coverage baseline target | Test coverage low | `TEST_COVERAGE_PLAN.md` |

### P2 — Before Production/RAG Expansion

| ID | Action | Why | Output |
|---|---|---|---|
| M-010 | Sensitive-topic review | Safety scan restrictions | `SENSITIVITY_REVIEW.md` |
| M-011 | Per-file metadata for retrieval | RAG safety | completed registry |
| M-012 | Postgre event/canonical schema design | Phase 2 prep | event/canonical schema |

## Hermes Phase Interpretation

This mapping belongs to:

```txt
Hermes Phase 0.6 — Mapping Hardening
```

Not Phase 1 Telegram yet.

Phase 0.6 goal:

```txt
Make mapping safe, tiered, auditable, and retrieval-ready.
```

## Suggested Authority Tiers

```txt
Tier 0 — PM latest explicit decision
Tier 1 — locked final decisions/contracts
Tier 2 — live project state
Tier 3 — verified active docs
Tier 4 — code reality / verification reports
Tier 5 — active reference docs
Tier 6 — backlog/future docs
Tier 7 — historical/archive docs
Tier 8 — unverified agent output
```

Important nuance:

```txt
Code reality can override stale docs for factual behavior,
but PM/final decision overrides code if code violates approved direction.
```

## RAG Strategy Recommendation

Do not create broad RAG yet.

Start with **allowlist retrieval**:

```txt
Level 1 docs from HERMES_CONTEXT
+ INTEGRATION.md
+ ACTION_ITEMS.md
+ VERIFICATION.md
+ PHASE_0_VERIFICATION.md
+ task-specific docs only
```

Block by default:

```txt
ARCHIVED docs
legacy snapshots
agent/reviewer/experiment
completed task specs
sensitive-topic docs unless task-specific
```

## Postgre Strategy Recommendation

Do not insert all docs into Postgre as canonical state.

If Postgre is tested, insert only metadata events:

```txt
DOCUMENT_MAPPED
DOCUMENT_VERIFIED
DOCUMENT_ARCHIVED
CONFLICT_DETECTED
PM_DECISION_REQUIRED
ACTION_ITEM_CREATED
SAFETY_FLAG_DETECTED
```

Not raw content yet.

## Current Hermes Trial Verdict

```txt
PHASE_0_MAPPING_HARDENING_READY
RAG_BLOCKED_PENDING_ALLOWLIST_AND_REGISTRY
POSTGRES_ALLOWED_FOR_METADATA_ONLY_IF_APPROVED
```

## Next Best Action

Recommended next action:

```txt
Create RETRIEVAL_ALLOWLIST.md + CONFLICT_MATRIX.md + MD_REGISTRY.yaml draft.
```

Do this before:

```txt
- RAG indexing
- Postgre canonicalization
- Telegram command integration
- CNS/action automation
```
