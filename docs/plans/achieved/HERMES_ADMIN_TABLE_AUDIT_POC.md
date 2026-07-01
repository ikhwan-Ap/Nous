# Hermes Admin Table Audit — POC Result & Target Architecture

> **Status**: POC PASS, normalizer/consolidator/patch planner implemented; executor-ready only through PM-gated task pack.
> **Date**: 2026-06-30
> **Scope**: `my-monorepo` admin tables — consistency & missed bugs
>
> **2026-07-01 NOTE**: Sections 1–16 are historical POC notes and may say "belum"/"needs". Current implementation status lives in sections 17–19 plus latest update notes. Do not treat early "belum" statements as current unless repeated in sections 17–19.

---

## 1. Status POC

Audit runner sudah **berhasil jalan** sebagai proof of concept.

Dari hasil run terakhir:

- Scope: `all admin tables`
- Groups scanned: `iam`, `tenancy`, `finance`, `billing`, `inventory`, `operations`, `platform`, `plans`, `restaurant`, `settings`, `add-ons`, `shared-table`
- Total raw findings: `212`
- Elapsed: `1,224,439ms` atau sekitar `20 menit 24 detik`
- Output berisi:
  - `findings[]`
  - `finalJudges{}`
  - per-group verdict
  - worker role output
  - judge summary

Namun, hasil ini masih **raw forensic output**, belum clean audit report. Angka `212` tidak boleh langsung dianggap sebagai 212 bug valid, karena isinya masih campuran antara finding valid, potongan markdown, severity fragment, heading, file path fragment, unverified issue, dan pipeline failure.

---

## 2. Kesimpulan Singkat

POC ini **berhasil membuktikan bahwa Hermes bisa menjalankan audit multi-role / multi-model**.

Tapi pipeline berikutnya harus ditambah:

1. **Normalizer**
2. **Deduplicator**
3. **Evidence validator**
4. **False-positive classifier**
5. **Global consolidation judge**
6. **Final markdown/JSON report generator**

Tanpa layer itu, output masih terlalu mentah untuk langsung diserahkan ke executor.

---

## 3. Arsitektur Saat Ini

Saat ini bentuknya kira-kira seperti ini:

```mermaid
flowchart TD
    A[User / PM asks audit question] --> B[Audit Runner Script]
    B --> C[Group Loop]
    C --> D1[iam]
    C --> D2[tenancy]
    C --> D3[finance]
    C --> D4[billing]
    C --> D5[inventory]
    C --> D6[operations]
    C --> D7[platform]
    C --> D8[plans]
    C --> D9[restaurant]
    C --> D10[settings]
    C --> D11[add-ons]
    C --> D12[shared-table]
    D1 --> E[runProjectForensicsScan]
    D2 --> E
    D3 --> E
    D4 --> E
    D5 --> E
    D6 --> E
    D7 --> E
    D8 --> E
    D9 --> E
    D10 --> E
    D11 --> E
    D12 --> E
    E --> F1[Reviewer Role]
    E --> F2[Audit Role]
    E --> F3[QA Role]
    F1 --> G[Per-group Judge]
    F2 --> G
    F3 --> G
    G --> H[Raw Findings]
    H --> I[Console JSON Summary]
```

Masalahnya: output terakhir berhenti di **Console JSON Summary**.

Belum ada layer resmi untuk membersihkan dan menyatukan hasil.

---

## 4. Masalah Utama dari Output Sekarang

### 4.1 Raw findings belum bersih

Contoh problem:

```json
{
  "severity": "medium",
  "summary": "Severity: Medium"
}
```

Ini bukan finding valid. Ini hanya fragment parsing.

Contoh lain:

```json
{
  "severity": "info",
  "summary": "**Severity: HIGH**"
}
```

Ini juga bukan finding utuh. Severity-nya bahkan konflik: field `severity` berisi `info`, tapi summary bilang `HIGH`.

Artinya, parser sekarang masih mengambil potongan markdown worker sebagai object finding.

---

### 4.2 Pipeline failure tercampur dengan product finding

Contoh penting: group `iam`.

Di hasil judge, `iam` dinyatakan `failed`, tapi itu bukan berarti fitur IAM pasti rusak. Itu berarti **worker output gagal / no content / evidence truncated / pipeline tidak valid**.

Jadi ini harus masuk kategori:

```txt
pipelineFailures
```

bukan:

```txt
confirmedFindings
```

---

### 4.3 Banyak finding masih unverified

Beberapa hasil menyebut:

- `file terpotong`
- `tidak cukup informasi`
- `possible false positive`
- `cek hook/API layer`
- `tergantung backend enforce scope atau tidak`
- `false positive jika route guard sudah cover`

Ini tidak boleh langsung masuk patch list. Harus dikategorikan sebagai:

```txt
unverifiedFindings
```

---

### 4.4 Banyak issue sebenarnya pola berulang

Dari raw result, problem yang sering muncul:

1. Missing error state
2. Empty state tidak konsisten
3. Loading skeleton tidak konsisten
4. Pagination berbeda-beda
5. Sorting/filtering tidak standar
6. Permission guard tidak konsisten
7. Tenant/branch scoping tidak jelas
8. Destructive action belum selalu pakai confirm
9. Icon-only button tanpa `aria-label`
10. Raw `<tr>/<td>` vs shared table component
11. Hardcoded route vs `ROUTES` constant
12. Format helper duplikat
13. Badge/status style hardcoded
14. Skeleton `colSpan` mismatch
15. Stale page setelah delete/filter/page transition

Ini harus dinaikkan menjadi **standardization targets**, bukan 212 bug kecil yang dieksekusi satu-satu.

---

## 5. Target Architecture yang Lebih Bagus

```mermaid
flowchart TD
    A[Audit Request] --> B[Scope Resolver]
    B --> C[Group Scanner]
    C --> D1[Reviewer Worker]
    C --> D2[Audit Worker]
    C --> D3[QA Worker]
    D1 --> E[Per-group Judge]
    D2 --> E
    D3 --> E
    E --> F[Raw Findings Store]
    F --> G[Normalizer]
    G --> H[Deduplicator]
    H --> I[Evidence Validator]
    I --> J[False Positive Classifier]
    J --> K1[Confirmed Findings]
    J --> K2[Unverified Findings]
    J --> K3[False Positives]
    J --> K4[Pipeline Failures]
    K1 --> L[Global Consolidation Judge]
    K2 --> L
    K3 --> L
    K4 --> L
    L --> M[Patch Priority Planner]
    M --> N[Final Audit Report]
    N --> O1[Markdown Report]
    N --> O2[JSON Artifact]
    N --> O3[Composer Decision Log]
```

---

## 6. Bentuk Data yang Seharusnya

Output final jangan lagi bebas markdown. Paksa semua worker dan judge mengembalikan JSON ketat.

### 6.1 Raw worker output schema

```json
{
  "findings": [
    {
      "id": "string",
      "status": "confirmed | unverified | false_positive",
      "severity": "critical | high | medium | low | info",
      "file": "string",
      "lines": "string | null",
      "title": "string",
      "evidence": "string",
      "risk": "string",
      "recommendedFix": "string",
      "standardizationPattern": "string | null",
      "confidence": 0
    }
  ],
  "pipelineNotes": [
    {
      "type": "truncated_file | no_content | low_evidence | role_failed",
      "message": "string"
    }
  ]
}
```

---

### 6.2 Normalized final output schema

```json
{
  "run": {
    "scope": "all admin tables",
    "startedAt": "ISO_DATE",
    "elapsedMs": 0,
    "groups": []
  },
  "summary": {
    "rawFindings": 0,
    "confirmedFindings": 0,
    "unverifiedFindings": 0,
    "falsePositives": 0,
    "pipelineFailures": 0
  },
  "confirmedFindings": [],
  "unverifiedFindings": [],
  "falsePositives": [],
  "pipelineFailures": [],
  "standardizationTargets": [],
  "recommendedPatchOrder": []
}
```

---

## 7. Classification Rules

### 7.1 Confirmed finding

Masuk `confirmedFindings` kalau:

- Ada file path jelas
- Ada bukti spesifik
- Ada risiko jelas
- Ada recommended fix
- Tidak bergantung pada asumsi eksternal
- Tidak ditandai sebagai truncated / possible false positive

Contoh:

```txt
PlansTable.tsx punya pagination state, tapi tidak ada UI pagination controls.
```

---

### 7.2 Unverified finding

Masuk `unverifiedFindings` kalau:

- File terpotong
- Worker bilang "tidak cukup informasi"
- Perlu cek hook/API/backend
- Perlu cek route guard/middleware
- Perlu cek parent component

Contoh:

```txt
Tenant scope tidak terlihat di AddOnsTable, tapi bisa jadi dihandle di addOns.hooks.ts atau API layer.
```

---

### 7.3 False positive

Masuk `falsePositives` kalau:

- Issue sudah ditangani di layer lain
- Worker salah baca file
- Finding hanya beda style tapi bukan bug
- Requirement tidak mewajibkan fitur tersebut

Contoh:

```txt
Permission guard tidak ada di table component, tapi sudah enforced di route layout.
```

---

### 7.4 Pipeline failure

Masuk `pipelineFailures` kalau:

- Worker no content
- Judge gagal
- Evidence truncated parah
- Role gagal semua
- LLM timeout
- JSON parse failed

Contoh:

```txt
iam group failed because reviewer, audit, and QA produced no content.
```

---

## 8. Mermaid: Lifecycle Finding

```mermaid
stateDiagram-v2
    [*] --> RawFinding
    RawFinding --> InvalidFragment: only severity/header/file fragment
    RawFinding --> PipelineFailure: worker failed / no content / truncated
    RawFinding --> Unverified: insufficient evidence
    RawFinding --> FalsePositive: covered elsewhere
    RawFinding --> Confirmed: evidence complete
    InvalidFragment --> Dropped
    PipelineFailure --> RerunRequired
    Unverified --> NeedsEvidence
    FalsePositive --> Archived
    Confirmed --> PatchCandidate
    PatchCandidate --> PatchPlan
    PatchPlan --> Executor
    Executor --> Reviewer
    Reviewer --> Done
```

---

## 9. Recommended Final Report Format

Final markdown report sebaiknya begini:

```md
# Admin Table Audit Report

## Executive Summary

## Confirmed Findings

### HIGH — Missing error state in multiple tables
- Files:
  - `PlatformBannersTable.tsx`
  - `SubscriptionsTable.tsx`
  - `PlansTable.tsx`
- Evidence:
- Risk:
- Recommended fix:
- Standardization target:

## Unverified Findings

## False Positives

## Pipeline Failures

## Standardization Targets

## Recommended Patch Order

## Next Audit Run
```

---

## 10. Recommended Patch Order

Jangan patch semua finding satu-satu. Lebih bagus patch berdasarkan pattern.

### Phase 1 — Shared table standard

Bikin atau rapikan shared primitive:

```txt
DataTableShell
DataTablePagination
TableSkeleton
TableEmptyState
TableErrorState
ConfirmDestructiveDialog
RowActions
PermissionGuard
```

Tujuan phase ini: semua table punya bahasa UI dan state yang sama.

---

### Phase 2 — Error/loading/empty state

Standarkan semua table:

```txt
loading → skeleton
error → explicit error state + retry
empty → EmptyState
success → table rows
```

Ini pattern paling banyak muncul di hasil audit.

---

### Phase 3 — Pagination/filter/sort

Standarkan:

```txt
page
limit
total
totalPages
q/search
sortBy
sortOrder
isFetching vs isLoading
reset page saat filter berubah
guard page > totalPages
```

---

### Phase 4 — Permission and destructive action

Standarkan:

```txt
canCreate
canUpdate
canDelete
canView
canApprove
canReject
```

Semua destructive action wajib:

```txt
confirm dialog
pending disabled
success/error toast
invalidate query
```

---

### Phase 5 — Tenant/branch scoping

Semua table yang tenant/branch-aware harus punya aturan:

```txt
no tenant/branch scope → query disabled
scope available → query enabled
backend still enforces scope
frontend only prevents accidental leak
```

---

### Phase 6 — Accessibility baseline

Minimum:

```txt
aria-label for icon-only buttons
aria-busy for loading region
aria-live for error/empty updates
keyboard accessible row click
scope="col" for table headers
```

---

## 11. Mermaid: Patch Strategy

```mermaid
flowchart TD
    A[Raw Audit Findings] --> B[Group by Pattern]
    B --> C1[State Handling]
    B --> C2[Pagination/Sort/Filter]
    B --> C3[Permissions]
    B --> C4[Tenant Scope]
    B --> C5[Destructive Actions]
    B --> C6[Accessibility]
    B --> C7[Styling/Constants/Helpers]
    C1 --> D[Shared Table Standard]
    C2 --> D
    C3 --> D
    C4 --> D
    C5 --> D
    C6 --> D
    C7 --> D
    D --> E[Patch High-risk Modules First]
    E --> F[Run Typecheck]
    F --> G[Run UI Smoke]
    G --> H[Re-run Audit]
    H --> I[Compare Before/After]
```

---

## 12. Suggested Hermes Modes

Untuk audit, model mahal tidak perlu jadi executor.

```mermaid
flowchart LR
    A[Cheap/Medium Worker] --> B[Find Evidence]
    B --> C[Medium Reviewer]
    C --> D[Expensive Judge]
    D --> E[Final Verdict]
```

### Mode yang disarankan

```txt
fast:
  - 1 model
  - untuk tanya kecil

review:
  - 1 worker + 1 reviewer
  - untuk bug ringan

audit:
  - reviewer + audit + qa
  - per group/module
  - judge 1x

fusion:
  - 2-3 worker + 1 judge
  - untuk konflik hasil

war:
  - Opus/GPT/GLM/Llama
  - cuma untuk arsitektur besar/security/migration
```

---

## 13. Important Rule

Raw audit result tidak boleh langsung masuk executor.

Harus lewat:

```txt
Raw finding → normalize → dedupe → classify → global judge → patch plan → executor
```

Executor hanya boleh menerima:

```txt
confirmed findings + file path + expected fix + acceptance criteria + regression check
```

---

## 14. Best Next Step

Karena ini masih uji coba, next step terbaik bukan langsung fix 212 item.

Next step terbaik:

1. Tambah `audit-normalizer.ts`
2. Tambah `audit-consolidator.ts`
3. Tambah final report `.md`
4. Tambah final artifact `.json`
5. Re-run audit dengan JSON-only prompt
6. Ambil top 10 confirmed findings
7. Baru executor jalan patch kecil

---

## 15. Target Final Pipeline

```mermaid
flowchart TD
    A[Run Admin Table Audit] --> B[Raw JSON Artifact]
    B --> C[Normalize Findings]
    C --> D[Drop Invalid Fragments]
    D --> E[Dedupe Similar Issues]
    E --> F[Classify Status]
    F --> G1[Confirmed]
    F --> G2[Unverified]
    F --> G3[False Positive]
    F --> G4[Pipeline Failure]
    G1 --> H[Global Judge]
    G2 --> H
    G3 --> H
    G4 --> H
    H --> I[Patch Priority]
    I --> J[Markdown Report]
    I --> K[Machine JSON]
    I --> L[Executor Task Pack]
    L --> M[Patch]
    M --> N[Verify]
    N --> O[Re-audit]
```

---

## 16. Final Assessment

Ini sudah bagus sebagai POC.

Yang sudah berhasil:

```txt
Hermes bisa scan banyak module.
Hermes bisa memanggil banyak role.
Hermes bisa pakai judge.
Hermes bisa menghasilkan evidence-style findings.
Hermes bisa mendeteksi pipeline failure.
```

Yang belum matang:

```txt
Raw output masih noisy.
Finding parser masih terlalu longgar.
Severity bisa konflik.
Pipeline failure masih tercampur dengan bug produk.
False positive belum dipisah.
```

Jadi posisi sekarang:

```txt
POC: PASS
Audit output quality: NEEDS NORMALIZER
Ready for executor: LIMITED — only via normalized report → patch plan → executor task pack → PM gate
Ready for architecture refinement: YES
```

---

## 17. Code Reality vs Plan Gap Analysis

> Ditambah setelah review forensic code (`project-forensics.ts`, `composer-judge-pool.ts`) + log audit actual.

### 17.1 Yang SUDAH ADA di code tapi plan belum sebut

| Capability | Lokasi Code | Status |
|---|---|---|
| Consensus judge pool (3 judge, vote counting, consensus detection) | `composer-judge-pool.ts` | ✅ implemented |
| Heuristic precheck (score sebelum LLM judge) | `judgeBatch()` line 109 | ✅ implemented |
| Per-batch + final aggregation dengan vote merge | `finalJudge` line 265 | ✅ implemented |
| Token-aware context trimming | `trimContextByTokens()` | ✅ implemented |
| Real file evidence baca disk langsung | `buildFileBlock()` line 91 | ✅ implemented |
| Role-specific agnostic prompt (no framework assumption) | `defaultRolePrompt()` line 100 | ✅ implemented |
| Per-role error status tracking | `status: 'ok'\|'error'\|'no_content'` | ✅ implemented |
| Reusable judge pool (dipakai orchestrator + forensic) | `composer-judge-pool.ts` | ✅ implemented |
| Multi-project path resolver (sibling/projects fallback) | `tool-handlers.ts` resolveProjectCwd | ✅ implemented |
| Config-driven judge roles (dari `hermes-llm.json`) | `readJudgeRoles()` | ✅ implemented |
| `degraded` flag saat heuristic fallback | `judgeBatch` + `composerJudgeBatch` | ✅ implemented |

**Kesimpulan**: Plan section 16 bilang "Hermes bisa pakai judge" — ini undervalued. Actual: Hermes pakai **3-judge consensus pool dengan vote counting**, bukan single judge.

### 17.2 Yang BENER belum ada (plan benar)

| Missing | Penyebab di Code | Fix Plan |
|---|---|---|
| Normalizer | `extractFindings()` line 174 — line-by-line dumb parse, ambil severity dari regex per-line, bukan finding utuh | Structured finding parser: parse markdown block → finding object |
| Deduplicator | none — finding duplikat kalau 2 role sebut file sama | Hash by `file + title + severity` |
| Classification (confirmed/unverified/false_positive/pipeline_failure) | none — semua masuk `findings[]` flat | Classifier dengan rules di section 7 |
| JSON-only worker prompt | `defaultRolePrompt()` minta "include severity" tapi free-form markdown | Enforce JSON schema return di prompt |
| Final report .md/.json | `console.log(JSON.stringify)` only | Report writer module |
| Global cross-group consolidation | per-group judge only, no cross-group merge | Global merge + second-pass judge |
| Standardization pattern grouping | each finding individual, no pattern detection | Group by `standardizationPattern` field |
| Patch priority planner | none | Priority queue dari confirmed findings |
| Executor task pack generator | none | Convert confirmed → bounded patch list |

### 17.3 Yang plan KURANG TEPAT

#### 17.3.1 Section 3 diagram

Plan gambar "Per-group Judge" sebagai 1 node.

Actual: 3-judge consensus pool:
```
Reviewer → ┐
Audit    → ├→ [Judge Primary] ┐
QA       → ┘ [Judge Secondary] ├→ Vote Count → Consensus? → Final Verdict
               [Judge Tertiary] ┘
```

#### 17.3.2 Section 4.2 — `iam failed` interpretation

Plan bilang: `iam failed` = pipeline failure, bukan product bug.

Actual lebih nuanced:
- Code SUDAH punya `status: 'ok'|'error'|'no_content'` per role
- Judge pool SUDAH bedain "worker gagal" vs "code gagal" via heuristic precheck
- Tapi `finalJudge.verdict='failed'` bisa trigger karena:
  - `failures > results.length / 2` (heuristic line 117) — worker no_content dihitung failed
  - ATAU judge pool vote majority `failed`
- Jadi `failed` belum tentu pipeline failure. Bisa mix.

Fix: classifier harus cek `results[].status` dulu sebelum klasifikasi verdict.

#### 17.3.3 Section 16 — "Hermes bisa pakai judge"

Undervalued. Actual capability:
- 3 judge independent (provider-diverse: Judge-Primary + ocg/glm-5 + groq/llama-3.3-70b)
- Vote counting: pass / needs_review / failed
- Consensus detection: majority wins, tie → needs_review
- Confidence averaging across judges
- Per-judge summary preserved untuk audit trail
- Degraded fallback ke heuristic kalau semua judge gagal

#### 17.3.4 Section 6.1 — Worker output schema

Plan minta worker return JSON ketat.

Code sekarang: `defaultRolePrompt()` minta "include severity and recommended fix" tapi return free-form markdown. `extractFindings()` parse line-by-line.

Gap: prompt belum minta JSON. Ini fix paling impactful — ubah prompt + parser.

### 17.4 Updated Architecture (actual → target)

```mermaid
flowchart TD
    A[Audit Request] --> B[Scope Resolver]
    B --> C[Group Scanner]
    C --> D1[Reviewer Worker]
    C --> D2[Audit Worker]
    C --> D3[QA Worker]

    D1 --> E1[Heuristic Precheck]
    D2 --> E1
    D3 --> E1
    E1 --> E2[Consensus Judge Pool — 3 judges, vote, consensus]
    E2 --> F[Raw Findings Store]

    F --> G[Normalizer — PARSE MARKDOWN TO STRUCTURED]
    G --> H[Deduplicator — HASH BY FILE+TITLE+SEVERITY]
    H --> I[Classifier — confirmed/unverified/false_positive/pipeline_failure]
    I --> J1[Confirmed Findings]
    I --> J2[Unverified Findings]
    I --> J3[False Positives]
    I --> J4[Pipeline Failures]

    J1 --> K[Global Consolidation Judge — CROSS-GROUP MERGE]
    J2 --> K
    J3 --> K
    J4 --> K

    K --> L[Standardization Pattern Grouper]
    L --> M[Patch Priority Planner]
    M --> N[Final Audit Report]
    N --> O1[Markdown Report]
    N --> O2[JSON Artifact]
    N --> O3[Executor Task Pack]
```

Box yang **sudah ada** (solid): Scope Resolver, Group Scanner, Workers, Heuristic Precheck, Consensus Judge Pool, Raw Findings Store.

Box yang **belum ada** (dashed): Global Consolidation Judge, Standardization Grouper, Patch Priority Planner, Executor Task Pack.

Update 2026-07-01: Normalizer, Deduplicator, Classifier, Report Generator, Standardization Grouper, Global Consolidation Judge, Patch Priority Planner, Executor Task Pack, and ArtifactRegistry persistence (audit_report + executor_pack artifacts) are implemented.

### 17.5 Priority Implementation Order

Berdasarkan impact vs effort:

| Priority | Module | Impact | Effort | Reason |
|---|---|---|---|---|
| P0 | JSON-only worker prompt | HIGH | LOW | DONE 2026-07-01 project-forensics.ts JSON_INSTRUCTION + JSON parser fallback |
| P1 | Normalizer (structured parser) | HIGH | MED | DONE audit-normalizer.ts + extractFindings() rewrite JSON-first |
| P2 | Classifier | HIGH | MED | DONE normalizeAuditReport() -> confirmed/unverified/false_positive/pipeline_failure |
| P3 | Deduplicator | MED | LOW | DONE hash dedup in normalizer |
| P4 | Report generator (.md + .json) | MED | LOW | DONE renderAuditMarkdown() + normalizedReport field |
| P5 | Standardization grouper | MED | MED | DONE 2026-07-01 groupStandardizations() pattern grouping |
| P6 | Global consolidation judge | MED | HIGH | DONE consolidateReports() + judgeConsolidatedAudit() 3-judge pool |
| P7 | Patch priority planner | LOW | MED | DONE 2026-07-01 buildPatchPlan(): P0/P1/P2/P3/P4 ordering, skip unsafe findings |
| P8 | Executor task pack | LOW | MED | DONE 2026-07-01 buildExecutorTaskPack(): file-boundary grouping + large standardization split |

### 17.6 Revised Final Assessment

```txt
POC: PASS
Consensus judge pool: IMPLEMENTED (3-judge, vote, consensus)
Heuristic precheck: IMPLEMENTED
Per-batch aggregation: IMPLEMENTED
Token-aware trimming: IMPLEMENTED
Real file evidence: IMPLEMENTED

Audit output quality: NORMALIZER + JSON PROMPT IMPLEMENTED (needs rerun validation)
Finding parser: DONE (JSON-first parser + naive fallback)
Classification: DONE (confirmed/unverified/false_positive/pipeline_failure)
Deduplication: DONE (hash-based)
Report generator: DONE (markdown + normalizedReport embedded)
Standardization grouping: DONE (deterministic pattern grouper)
Global consolidation: DONE (deterministic merge + LLM judge pool second-pass)
Patch priority: DONE (P0/P1/P2/P3/P4 deterministic planner)
Executor task pack: DONE (task instructions + acceptance criteria; per-file split >3 files; no direct patch until old/new strings exist)

Ready for executor: LIMITED — only via normalized report → patch plan → executor task pack → PM gate
Ready for normalizer implementation: DONE (P0-P8 deterministic path)
Ready for rerun validation: DONE tiny-scope validation 2026-07-01; full all-table rerun still optional/expensive

Additional fixes 2026-07-01 (pass 2):
- renderConsolidatedMarkdown now includes Executive Summary, False Positives, Pipeline Failures, Recommended Patch Order, Next Audit Run sections (matches section 9 target format)
- extractPipelineNotes() parses worker JSON `pipelineNotes[]` into `ProjectScanResult.pipelineNotes`; normalizer merges them into `normalizedReport.pipelineFailures`
- Raw `forensics` artifact role (artifactKind=forensics_scan) registered on persistArtifact=true before audit_report + executor_pack (matches section 18.4 Phase A target)
- `normalizeAuditArtifact()` added so normalized report can be reconstructed from persisted registry artifact payload (direct normalized artifact or raw forensics artifact)
- MCP persistArtifact validation produced case `R004`; promote_to_evidence succeeded and inserted 2 memory records. Note: MCP server needs restart to use newest 3-artifact code path because R004 was created by old loaded server code.
- Doc rows E0/E1 corrected: fix was registering 3 models in opencode config, NOT editing hermes-llm.json or external-worker.ts (both reverted to original)

Tiny rerun result:
- Scope: `apps/admin/src/modules/tenancy`, pattern `TenantDomainsTable`, roles reviewer+audit, heuristic judge, prepareExecutorPack=true
- Files matched: 1
- Raw findings: 1
- First run exposed quality bug: 1/2 roles failed but medium finding was marked confirmed and produced executor task
- Fix applied: JSON parser preserves source status/confidence; normalizer downgrades non-critical findings to `unverified` when batch has partial role failure
- Second run result: confirmed=0, unverified=1, patchItems=0, executorTasks=0
- Focused tests: audit planner 4/4 PASS; external worker 11/11 PASS; typecheck clean
Ready for architecture refinement: YES
```

---

## 18. Artifact Alignment: Composer vs Forensics

### 18.1 Current Composer Artifact Shape

Composer chain memakai `ArtifactRegistry` dengan dua object utama:

```ts
type CaseManifest = {
  caseId: string;
  question: string;
  projectSlug: string;
  status: 'draft' | 'in_progress' | 'awaiting_pm' | 'complete' | 'promoted';
  currentRole: ArtifactRole | null;
  artifacts: RoleOutput[];
  createdAt: string;
  updatedAt: string;
  promotedAt?: string;
  evidencePath?: string;
}
```

```ts
type RoleOutput = {
  role: ArtifactRole;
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
  question: string;
}
```

Persist path sekarang:

```txt
<project>/Hermes/.registry/<caseId>/manifest.json
<project>/Hermes/.registry/<caseId>/01_<role>.json
<project>/Hermes/.registry/<caseId>/01_<role>.md
<project>/Hermes/.registry/<caseId>/evidence/* setelah promote
```

Composer artifact punya lifecycle:

```txt
draft → in_progress → awaiting_pm → complete → promoted
```

Dan punya bridge ke memory lewat `promoteToEvidence()`.

---

### 18.2 Current Forensics Artifact Shape

Forensics sekarang return langsung `ProjectScanResult`:

```ts
type ProjectScanResult = {
  projectSlug: string;
  cwd: string;
  scope: { includePaths: string[]; excludePaths: string[]; patterns: string[]; extensions: string[] };
  roles: ProjectScanRole[];
  filesMatched: number;
  totalFilesInScope: number;
  batches: Array<{
    index: number;
    files: string[];
    results: Array<{ role: ProjectScanRole; status: string; model?: string; elapsedMs?: number; summary: string }>;
    judge: {
      verdict: 'pass' | 'needs_review' | 'failed';
      score: number;
      confidence?: number;
      votes?: Record<string, number>;
      consensus?: boolean;
      judges?: ComposerJudgeVote[];
      reasons: string[];
      mode?: string;
      llmSummary?: string;
      degraded?: boolean;
    };
  }>;
  findings: ProjectScanFinding[];
  severityCounts: Record<string, number>;
  finalJudge: { verdict; score; confidence; votes; consensus; judges; reasons; mode; degraded };
}
```

Persist path POC runner sekarang cuma:

```txt
tmp-audit-all-tables.log
tmp-audit-all-tables.err.log
```

Tidak masuk `ArtifactRegistry`, tidak punya `caseId`, tidak punya lifecycle, tidak bisa `promote_to_evidence`, dan tidak konsisten dengan composer artifact.

---

### 18.3 Problem Maintenance

Sekarang ada dua model artifact:

| Concern | Composer | Forensics |
|---|---|---|
| Case id | ✅ `caseId` | ❌ none |
| Registry manifest | ✅ `CaseManifest` | ❌ none |
| Per-role output | ✅ `RoleOutput` | ✅ `batches[].results[]`, beda shape |
| Judge output | implicit/aggregator + composer pool | ✅ `batches[].judge` + `finalJudge` |
| Evidence links | ✅ `evidenceLinks` | ✅ `files`, tapi bukan registry evidenceLinks |
| Trust label | ✅ `trustLabel` | ❌ none |
| Lifecycle | ✅ complete/promoted | ❌ tmp/log only |
| Markdown artifact | ✅ auto `.md` | ❌ none |
| JSON artifact | ✅ role `.json` | ✅ raw JSON, tapi tmp/log only |
| Promote to evidence | ✅ yes | ❌ no |
| Memory bridge | ✅ yes | ❌ no |

Ini bikin maintenance pusing karena dua-duanya sebenarnya **analysis artifact**, cuma beda entrypoint.

---

### 18.4 Target: One Artifact Envelope

Solusi: jangan bikin artifact system baru untuk forensics. Masukkan forensics ke `ArtifactRegistry` sebagai role/artifact type baru.

Tambahkan role:

```ts
type ArtifactRole = ContextPackRole | 'judge' | 'forensics' | 'forensics_judge' | 'audit_report';
```

Lalu bungkus `ProjectScanResult` ke `RoleOutput`:

```ts
const output: RoleOutput = {
  role: 'forensics',
  status: finalJudge.verdict === 'failed' ? 'incomplete' : 'complete',
  needsNextRole: true,
  nextRole: 'audit',
  requiresPmApproval: finalJudge.verdict !== 'pass',
  pmApprovalReason: finalJudge.verdict !== 'pass' ? 'Forensics found issues or needs review.' : undefined,
  artifactPath: '',
  artifactJson: JSON.stringify(projectScanResult),
  summary: renderForensicsSummary(projectScanResult),
  evidenceLinks: uniqueFilesFromBatches(projectScanResult),
  trustLabel: 'candidate',
  createdAt: new Date().toISOString(),
  caseId,
  question,
};
```

Persist output:

```txt
<project>/Hermes/.registry/<caseId>/01_forensics.json
<project>/Hermes/.registry/<caseId>/01_forensics.md
<project>/Hermes/.registry/<caseId>/manifest.json
```

Jadi forensics ikut lifecycle composer:

```txt
forensics raw → normalized report → PM review → promote_to_evidence
```

---

### 18.5 Target Unified Artifact Schema

Jangan ubah `RoleOutput` besar-besaran. Tambah `artifactKind` + structured payload optional lebih aman.

```ts
type RoleOutput = {
  role: ArtifactRole;
  status: 'complete' | 'incomplete' | 'blocked' | 'timeout';
  artifactKind?: 'composer_role' | 'parallel_aggregate' | 'forensics_scan' | 'normalized_audit_report' | 'executor_pack';
  structured?: unknown;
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
  question: string;
}
```

Backward compatible:
- existing composer artifact tetap valid
- `artifactJson` masih string JSON
- new code bisa baca `structured`
- markdown renderer bisa switch by `artifactKind`

---

### 18.6 Target Flow Unified

```mermaid
flowchart TD
    A[composer_chain / parallel_composer_chain / project_forensics_scan] --> B[ArtifactEnvelope Builder]
    B --> C[ArtifactRegistry.registerArtifact]
    C --> D[CaseManifest]
    D --> E1[Role JSON]
    D --> E2[Role Markdown]
    D --> F[Promote To Evidence]
    F --> G[Memory Bridge]
```

Forensics harus jadi **producer** ke registry, bukan parallel artifact system.

---

### 18.7 Implementation Plan

#### Phase A — Minimal alignment

1. Tambah `artifactKind?: string` dan `structured?: unknown` ke `RoleOutput`.
2. Tambah `forensics` / `audit_report` ke `ArtifactRole`.
3. Tambah helper:

```ts
registerForensicsArtifact(registry, caseId, question, result)
```

4. `project_forensics_scan` MCP optional args:

```ts
caseId?: string
persistArtifact?: boolean
```

5. Kalau `persistArtifact=true`, hasil scan masuk registry.

#### Phase B — Normalized audit artifact

1. `audit-normalizer.ts` produce `NormalizedAuditReport`.
2. Register output sebagai:

```txt
role: audit_report
artifactKind: normalized_audit_report
trustLabel: candidate
```

3. Markdown renderer khusus audit report.

#### Phase C — Executor handoff artifact

1. `patch-priority-planner.ts` produce executor task pack.
2. Register output sebagai:

```txt
role: executor
artifactKind: executor_pack
trustLabel: draft
requiresPmApproval: true
```

Executor hanya baca `executor_pack`, bukan raw findings.

Update 2026-07-01: `registerForensicsArtifact()` helper implemented in artifact-registry.ts; persistArtifact=true registers both `audit_report` (artifactKind=normalized_audit_report) and `executor` (artifactKind=executor_pack, requiresPmApproval=true) artifacts into the same canonical registry.

---

### 18.8 Important Maintenance Rule

Tidak boleh ada dua artifact registry.

```txt
Composer artifact registry = canonical artifact registry.
Forensics output = artifact payload inside composer registry.
Executor output = artifact payload inside same registry.
```

Temporary logs boleh untuk debug, tapi bukan source of truth.

Source of truth harus:

```txt
<project>/Hermes/.registry/<caseId>/manifest.json
```

---

### 18.9 Revised Next Step

Sebelum lanjut normalizer, lakukan alignment ini dulu:

1. Extend `RoleOutput` with `artifactKind` + `structured`.
2. Add `forensics` and `audit_report` artifact roles.
3. Add `registerForensicsArtifact()` helper.
4. Make `project_forensics_scan` optionally persist into `ArtifactRegistry`.
5. Update report plan so normalizer reads from registry case artifact, not tmp log.

Update 2026-07-01: Items 1-4 DONE; item 5 is design note (normalizer currently runs in-process from scan result, not from persisted artifact; can be wired later if multi-stage decoupled pipeline needed).

Baru setelah itu:

```txt
Raw Forensics Artifact → Normalizer → Normalized Audit Report Artifact → Patch Planner → Executor Pack
```

---

## 19. Executor Pool Failure Analysis

### 19.1 Apa yang terjadi

`executor_dispatch` job `ej_mr0xiokw_8efc8b32` finished dengan verdict `needs_pm_review`. 4 worker dipatch, 0 patch applied, 0 command run.

Artifacts tersimpan di:

```txt
my-monorepo/Hermes/evidence/my-monorepo/advisor-runs/pool_1782841033595/
  00_executor_pool_ui_executor-1.json
  01_executor_pool_ui_executor-2.json
  02_executor_pool_ui_executor-3.json
  03_executor_pool_ui_executor-4.json
```

### 19.2 Root cause per worker

| Worker | Model | exitCode | durationMs | Sebab |
|---|---|---|---|---|
| `ui_executor-1` | `9router/Executor` | null | 300050 | Timeout 5 menit. Opencode jalan: detect_signal → repo_status → Explorer Agent baca 26 file. Task terlalu luas, agent belum selesai output JSON. stdout empty → json_not_found. |
| `ui_executor-2` | `cmc/deepseek-v4-flash` | 1 | 1961 | Model not found. Prefix `cmc/` tidak terdaftar di opencode/9router. |
| `ui_executor-3` | `oc/mimo-v2.5-free` | 1 | 1825 | Model not found. Prefix `oc/` salah. Saran opencode: ollama-cloud, evroc, zeldoc. |
| `ui_executor-4` | `ocg/kimi-k2.7-code` | 1 | 1959 | Model not found. Prefix `ocg/` tidak dikenal. Saran: kimi-for-coding. |

### 19.3 Tiga layer problem

#### Layer 1 — Config model alias rusak

`config/hermes-llm.json` `parallel.roles.executor`:

```json
"executor": [
  "cmc/deepseek-v4-flash",
  "oc/mimo-v2.5-free",
  "ocg/kimi-k2.7-code",
  "groq/llama-3.3-70b-versatile",
  "oc/minimax-m3-free",
  "openrouter/cohere/north-mini-code:free",
  "oc/deepseek-v4-flash-free",
  "Executor",
  "Op/oc/deepseek-v4-flash-free",
  "Op/oc/mimo-v2.5-free",
  "ollama/minimax-m2.5"
]
```

`planExternalWorkerBatches()` ambil `roleModelLineup(config, 'executor')` = `[config.models.executor, ...config.parallel.roles.executor]` = `['9router/Executor', 'cmc/deepseek-v4-flash', 'oc/mimo-v2.5-free', 'ocg/kimi-k2.7-code', ...]`. Slice 4 worker pertama → 3 dari 4 alias invalid.

Prefix yang tidak dikenal opencode CLI:
- `cmc/` → tidak ada
- `oc/` → tidak ada (mungkin maksudnya `ollama-cloud/`)
- `ocg/` → tidak ada (mungkin maksudnya `opencode-go/` atau provider lain)

**Fix**: cleanup `parallel.roles.executor` (dan role lain) → hanya model alias yang valid di 9router/opencode. Atau tambahkan validasi model saat `planExternalWorkerBatches()` dan skip alias invalid.

#### Layer 2 — Task bukan mechanical

Task yang dikirim:

```txt
Fix admin table components to handle query error states consistently
across allowed *Table.tsx files in my-monorepo.
```

Ini bukan mechanical transform. Ini analysis + codegen terbuka:
- Baca 27 file
- Pahami pattern masing-masing
- Tentukan fix
- Edit
- Output JSON contract

Rule 16 jelas: executor_pool = batch mechanical. Kalau ada analysis component → SIGNAL_HEAVY (composer) dulu, lalu executor_pool separately.

**Fix**: jangan kirim task naratif luas ke external worker. Pipeline yang benar:

```txt
Forensics audit → Normalizer → Patch Planner (hasil: explicit patch list)
→ executor_pool(patches=[...], externalWorkers=false)
```

Atau kalau pakai externalWorkers, task per worker harus sempit (1-2 file, fix sudah ditentukan).

#### Layer 3 — Worker prompt + parse mismatch

`parseWorkerContract()` baca **stdout** untuk JSON. `WORKER_JSON_CONTRACT_PROMPT` minta output JSON valid saja.

Opencode `run` mode = agentic: bisa pakai tools (Read, Edit, Bash), output final ke stdout. Tapi:
- Kalau timeout (default 300s di `workerSpawnOptions`), stdout kosong → `json_not_found`
- Kalau model invalid, exit 1, stdout kosong → `json_not_found`
- Opencode mungkin print progress ke stderr, final answer ke stdout. Tapi agent yang belum selesai tidak produce stdout.

**Fix options**:
1. Untuk task sempit + model valid: opencode `run` should work, tinggal sempitkan scope.
2. Untuk direct patches: skip externalWorkers, kirim `patches=[...]` langsung ke `executor_pool`. Deterministic apply + Worker Judge. Tidak perlu LLM worker.
3. Validasi model sebelum dispatch: cek alias resolve di 9router, skip kalau invalid.
4. Tambah `--output json` flag kalau opencode support, untuk paksa output format.

### 19.4 Why patches applied = 0

Flow `runExecutorPool`:

```txt
externalWorkers=true
→ planExternalWorkerBatches (4 batch, 3 model invalid)
→ runExternalWorkerBatch per batch
→ parseWorkerContract(stdout)
→ 4/4 parsed.ok = false (json_not_found)
→ badWorkers = 4
→ effectivePatches = [] (collectedPatches dari patches input = [])
→ badWorkers > 0 && effectivePatches.length === 0
→ return needs_pm_review "External workers did not produce safe applicable patches."
```

Patch input memang kosong (`patches: []`). Harapannya worker generate patch. Tapi worker gagal semua. Jadi tidak ada patch untuk apply.

### 19.5 Fix priority

| Priority | Fix | Impact | Effort |
|---|---|---|---|
| E0 | Daftarkan model 9router internal yang belum dikenal opencode | HIGH | LOW | DONE 2026-07-01 ditambahkan 3 model ke `~/.config/opencode/opencode.json` provider `9router`: `cmc/deepseek-v4-flash`, `oc/minimax-m3-free`, `ocg/kimi-k2.7-code`; smoke test PASS; `config/hermes-llm.json` dan `external-worker.ts` TIDAK diubah (sudah benar) |
| E1 | Validasi model sebelum dispatch, skip invalid | HIGH | LOW | DONE (existing) `resolveOpenCodeModel()` fallback `9router/Executor` sudah benar; tidak ada hardcode mapping baru; `external-worker.ts` tetap original |
| E2 | Jangan kirim task naratif luas ke externalWorkers | HIGH | PROCESS | DONE buildExternalWorkerPrompt: scope discipline instruction; executor pack per-file split >3 files |
| E3 | Pipeline: normalizer -> patch planner -> executor direct patches | HIGH | MED | DONE P0-P8 + executor_pack artifact registered requiresPmApproval=true |
| E4 | Kalau externalWorkers, sempitkan 1-2 file per worker | MED | LOW | DONE via scope discipline prompt + executor pack file-boundary grouping |
| E5 | Tambah `--output json` flag kalau support | LOW | LOW | DONE opencode supports `--format json`; gated by env HERMES_OPENCODE_FORMAT_JSON=true (default off; parser expects worker JSON contract, not raw JSON events) |

### 19.6 Executor tidak useless

Executor pool mekanisme deterministic-nya (PM gate, allowedFiles bound, Worker Judge, patch apply) tetap valid. Yang gagal adalah **external worker dispatch** karena:

1. Config model alias rusak → bukan bug executor pool
2. Task terlalu luas → bukan bug executor pool, tapi pipeline sebelumnya belum ada

Jadi executor pool siap dipakai setelah:
- Config model dibersihkan
- Pipeline normalizer + patch planner sudah produce explicit patch list
- Task ke external worker sempit dan model valid
