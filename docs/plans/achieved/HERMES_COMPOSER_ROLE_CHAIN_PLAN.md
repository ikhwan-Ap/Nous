# Plan — Composer Role Chain + Artifact Registry

Status: ACHIEVED FOR MVP — composer chain, artifacts, next-role hints, and promotion exist

## Executive Summary

## Reconciliation 2026-06-25

Achieved evidence:

- `lib/composer-chain.ts` implements `runComposerChain()` with `suggestedNext`, `evidenceGaps`, and `pmNote`.
- `lib/artifact-registry.ts` implements case/artifact registry and next-role metadata.
- MCP `composer_chain`, `parallel_composer_chain`, and `promote_to_evidence` are implemented.
- durable parallel artifact tests exist.

Remaining follow-ups:

- formal PostgreSQL composer schema remains future work.
- richer PM UI for role-chain progression remains future work.

---

Hermes v2 sekarang memiliki composer yang jalan di tiga titik: compose_context, synthesize_with_role, dan advisor-loop. Tapi tiap role berjalan **isolated**, tidak ada handoff. Yang diperlukan: **Composer Role Chain Protocol** — tiap role output mengandung sinyal "next role" dan "butuh PM gate".

Hasil akhir yang diharapkan:

```txt
User: "bikin plan route migration 3-layer"
→ Hermes detect intent
→ compose_context(role=architect)
→ architect analyze
→ architect output: "need planner" (no PM gate needed)
→ auto handoff ke compose_context(role=planner)
→ planner draft phase plan
→ planner output: "need reviewer" (no PM gate needed)
→ auto handoff ke compose_context(role=reviewer)
→ reviewer validate
→ reviewer output: "complete, can be evidence"
→ PM konfirmasi: promote to evidence
→ evidence tersimpan di controlled path
→ Hermes scan evidence → future queries bisa pakai
```

## Scope

```txt
TYPE: architecture design + implementation
FILES: ~8 files
ETC: 4-6 hours
RISK: medium (touches orchestrator, context-pack, search, memory, MCP)
```

## Flow Diagram

```txt
[Nous] User input
  │
  ▼
[compose_context] → detect intent, build ContextPack
  │
  ▼
[routeTask] → decide role sequence
  │
  ▼
[synthesize_with_role role=architect]
  │
  ▼
[Output: architect_result]
  ├─ status: complete
  ├─ needsNextRole: true
  ├─ nextRole: planner
  ├─ requiresPmApproval: false
  ├─ artifactPath: projects/my-monorepo/Hermes/R001/01_architect.md
  ├─ artifactJson: R001/01_architect.json
  └─ summary: "perlu planner karena multi-layer boundary"
  │
  ▼
[if requiresPmApproval]
  ├─ YES → ask PM, PM click "yes" → continue
  └─ NO → auto continue
  │
  ▼
[compose_context role=planner, artifact=R001/01_architect.*]
  │
  ▼
[synthesize_with_role role=planner]
  │
  ▼
[Output: planner_result]
  ├─ status: complete
  ├─ needsNextRole: true
  ├─ nextRole: reviewer
  ├─ requiresPmApproval: false
  ├─ artifactPath: projects/my-monorepo/Hermes/R001/02_planner.md
  └─ summary: "phase plan drafted, need reviewer"
  │
  ▼
[synthesize_with_role role=reviewer]
  │
  ▼
[Output: reviewer_result]
  ├─ status: complete
  ├─ needsNextRole: false
  ├─ verdict: approved
  ├─ requiresPmApproval: true
  ├─ artifactPath: projects/my-monorepo/Hermes/R001/03_reviewer.md
  └─ summary: "approved, but PM promotion needed"
  │
  ▼
[PM konfirmasi "promote ke evidence"]
  │
  ▼
[ArtifactStore promote to evidence]
  ├─ copy ke projects/my-monorepo/Hermes/evidence/
  ├─ update metadata
  └─ rebuild search index
  │
  ▼
[Future compose_context] bisa baca evidence
```

## Arsitektur Perubahan

### 1. Role Output Protocol (New)

```typescript
interface RoleOutput {
  role: ContextPackRole;
  status: 'complete' | 'incomplete' | 'blocked' | 'timeout';
  needsNextRole: boolean;
  nextRole?: ContextPackRole;
  requiresPmApproval: boolean;
  pmApprovalReason?: string;
  artifactPath: string;
  artifactJson: string;
  summary: string;
  evidenceLinks: string[];
  trustLabel: 'draft' | 'candidate' | 'curated' | 'canonical';
  createdAt: string;
  caseId: string;
}
```

### 2. Artifact Registry (New File: `lib/artifact-registry.ts`)

```typescript
interface ArtifactRegistry {
  register(caseId: string, output: RoleOutput): void;
  getCase(caseId: string): RoleOutput[];
  getNextRole(caseId: string): ContextPackRole | null;
  needsPmApproval(caseId: string): boolean;
  promoteToEvidence(caseId: string): boolean;
  getArtifactPath(caseId: string, role: ContextPackRole): string;
}

// Stored as: {monorepoRoot}/Hermes/.artifact-registry/cases.json
// Also: {monorepoRoot}/Hermes/{caseId}/manifest.json
```

### 3. Controlled Evidence Path (New)

```txt
projects/my-monorepo/Hermes/
  .artifact-registry/
    cases.json
    index.json
  {caseId}/
    manifest.json
    01_architect.md
    01_architect.json
    02_planner.md
    02_planner.json
    03_reviewer.md
    03_reviewer.json
    evidence/
      (promoted from outputs)
    decisions/
      (PM decision logs)
```

### 4. Search Source Update (Modify)

```typescript
// In lib/search.ts:defaultSearchSources
{ label: 'project_hermes_evidence', 
  trust: 'governance', 
  root: join(opts.monorepoRoot, 'Hermes', 'evidence'), 
  extensions: ['.md'], 
  maxDepth: 2, 
  snippetChars: 2200, 
  priority: 140, 
  domain: 'project' }

{ label: 'project_hermes_artifacts', 
  trust: 'reference', 
  root: join(opts.monorepoRoot, 'Hermes'), 
  extensions: ['.md', '.json'], 
  maxDepth: 2, 
  snippetChars: 1800, 
  priority: 90, 
  domain: 'project' }
```

### 5. Composer Chain Handler (New File: `lib/composer-chain.ts`)

```typescript
interface ComposerChainDeps {
  llm: LlmClient;
  artifactRegistry: ArtifactRegistry;
  searchOptions: SearchOptions;
}

async function runComposerChain(
  deps: ComposerChainDeps,
  question: string,
  startingRole: ContextPackRole = 'architect',
  maxHops: number = 5,
): Promise<ComposerChainResult> {
  // Loop until no more nextRole or maxHops reached
  // Each iteration: compose_context → synthesize_with_role
  // Check role output for nextRole
  // If requiresPmApproval: pause and return "needs_pm_gate"
  // If complete: return all artifacts
}
```

### 6. Dashboard Extension (Modify)

Tab baru: "Composer Chain"
- Show active cases
- Show role progression: architect → planner → reviewer → audit
- PM approval button for each gate
- Artifact viewer

### 7. MCP Server Extension (Modify)

New tool: `composer_chain`
- Input: question, maxHops
- Output: caseId, currentRole, status, nextRole, artifacts[]

Modified tool: `synthesize_with_role`
- Output extended: include `role_output` (nextRole, requiresPmApproval, caseId)

New tool: `pm_approve_next_role`
- Input: caseId
- Action: set approval flag, allow chain to continue

New tool: `promote_to_evidence`
- Input: caseId
- Action: copy artifacts to evidence folder, rebuild index

## Implementation Order

| # | Task | File | Priority | Dep |
|---|------|------|----------|-----|
| 1 | Create ArtifactRegistry | `lib/artifact-registry.ts` | HIGH | - |
| 2 | Create ComposerChain | `lib/composer-chain.ts` | HIGH | #1 |
| 3 | Extend synthesize_with_role output | `hermes-mcp-server.ts` | HIGH | - |
| 4 | Add search source for Hermes evidence | `lib/search.ts` | HIGH | - |
| 5 | Add MCP tool `composer_chain` | `hermes-mcp-server.ts` | HIGH | #2 |
| 6 | Add MCP tool `pm_approve_next_role` | `hermes-mcp-server.ts` | MEDIUM | #1 |
| 7 | Add MCP tool `promote_to_evidence` | `hermes-mcp-server.ts` | MEDIUM | #1 |
| 8 | Dashboard Composer Chain tab | `dashboard/dashboard.js` | LOW | all |
| 9 | Create controlled evidence folder | `Hermes/` | MEDIUM | #1 |

## Files to Modify

```txt
NEW:
  lib/artifact-registry.ts
  lib/composer-chain.ts

MODIFY:
  lib/search.ts (add search source)
  hermes-mcp-server.ts (extend tools, add chain logic)
  lib/mission-classifier.ts (add handoff posture)
  lib/context-pack.ts (include artifact metadata)
  dashboard/dashboard.js (new tab)
  dashboard/dashboard-memory-graph.js (add artifact link)

CONFIG:
  config/hermes-llm.json (add chain role settings)
  AGENTS.md (update flow instruction)
```

## Risk & Mitigation

| Risk | Likelihood | Impact | Mitigation |
|------|-----------|--------|------------|
| Circular role chain (A→P→A) | medium | high | maxHops=5, detect cycle |
| Artifact corruption | low | high | JSON schema validation, git backup |
| PM approval spam | low | medium | batch approvals, group by case |
| Search index stale | medium | medium | Auto-rebuild after promote |

## Success Criteria

```txt
AC1. synthesize_with_role output includes nextRole
AC2. composer_chain can run architect → planner → reviewer auto
AC3. PM gate pauses chain and requires explicit approval
AC4. Evidence folder searchable by compose_context
AC5. Artifacts stored in controlled path with metadata
AC6. Typecheck passes
AC7. Smoke test: route migration plan completes full chain
```

## Next Action Required

PM review arsitektur ini.
Kalau approved, saya mulai implementasi file #1 dan #2 dulu (ArtifactRegistry + ComposerChain).
