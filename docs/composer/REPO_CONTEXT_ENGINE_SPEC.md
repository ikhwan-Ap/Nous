# A4 — Repo Context Engine Spec

**Artifact:** A4
**Status:** Spec (analysis-only). Runtime NOT_ENABLED.
**Purpose:** Cara Hermes membangun konteks repo (file tree + domain mapping + risk path) yang dipakai agent loop dan critic gate.

---

## 1. Pendekatan

Keyword + metadata dulu (terbukti jalan, sudah dipakai metadata-load.ts dan search.ts). Vector/semantic ditunda meskipun P-002 approved — implementasi vector index belum ada dan butuh effort + dependency baru.

## 2. Input

```txt
- user input (mission text)
- repo root (Hermes + my-monorepo + hermes-mapping)
- topic dari classifier (project / hermes_meta / general_tech)
- diff state dari A5 (recent changes)
- policy state (P-001..P-013)
```

## 3. Output: Context Pack

```json
{
  "version": "1.0",
  "mission": { "id": "M-...", "intent": "...", "risk_level": "low|medium|high|critical", "classification": "analysis|execution|hermes" },
  "repo_context": {
    "project": "my-monorepo",
    "selected_paths": { "primary": [...], "supporting": [...], "authority_docs": [...] },
    "high_risk_zones": ["src/payment/", "src/stock/", "src/tenant/", "schema.prisma", "role.seed.js"],
    "domain_mapping": { "rbac": ["..."], "stock": ["..."], "payment": ["..."] },
    "recent_changes": [ { "path": "...", "diff_stat": "+x -y", "commit": "..." } ]
  },
  "authority": { "pm_decisions": [...], "policy_gates": [...], "forbidden_actions": [...] },
  "evidence": { "hits": [...], "confidence_base": 0, "prior_work": [...] },
  "constraints": { "max_iterations": 1-3, "timeout_ms": 30000, "read_only": true }
}
```

## 4. Algoritma Pemilihan Path

```txt
1. domain_mapping[topic]    -> kandidat utama (selectByDomain)
2. high_risk_zones overlay  -> tag berisiko (jangan auto-edit)
3. recent_changes           -> prioritas file yang baru berubah (relevansi konteks)
4. authority docs           -> mapping ke FINAL_DECISIONS, hermes-mapping
5. trim ke budget role      -> sesuai role (architect 15K, planner 8K, dst)
```

## 5. Domain Mapping (sumber)

```txt
- topicSources di lib/metadata-source.ts (rbac, stock, payment, restaurant, laundry, sidebar, ...)
- raw-rag.ts domainAnchors (curated business_flow_briefs, clean_summaries)
- search.ts code source (schema.prisma, role.seed.js, permissions.json, *.middleware.ts)
- assistant_knowledge metadata_index entries (governance, conflict, allowlist)
```

## 6. High-Risk Zones (default)

```txt
src/payment/          -> P-007
src/stock/            -> P-009
src/tenant/, scope    -> P-004
src/auth/, role.seed  -> P-005
notification/         -> P-008
schema.prisma         -> migration risk (P-009 / P-007)
final_decision/       -> authority canonical, JANGAN paste sembarangan
```

## 6a. A4 Patch — Risk Heuristic Fallback (ADDED 2026-06-08)

**Status:** Implemented in `lib/risk-heuristic.ts`.

**Masalah sebelumnya:** `HIGH_RISK_ZONES` hanya hardcoded list. File baru `src/authz/rbac-v2.ts` atau `src/billing/tax-engine.ts` tidak terdeteksi sebagai sensitif.

**Solusi:** Regex heuristic overlay untuk 5 domain sensitif:

```txt
Domain   | Regex pattern examples                  | Risk  | Policy
rbac     | auth, rbac, permission, role, guard   | high  | P-005
tenant   | tenant, branch, isolation, scope      | crit  | P-004
payment  | payment, billing, tax, fee, refund    | high  | P-007
stock    | stock, inventory, warehouse, opname   | high  | P-009
notify   | notification, webhook, push           | high  | P-008
```

**Behavior:**
- Path yang tidak ada di `HIGH_RISK_ZONES` tapi match regex heuristic → tag `risk_candidate:<domain>` + `needs_review`.
- Unknown + sensitive keyword → **minimal medium risk, never low-risk**.
- Risk candidates dimasukkan ke `repo.riskCandidates` di context pack output.
- Combined dengan hardcoded zones: merged list masuk ke `repo.highRiskZones`.

**Functions:**
- `assessPathRisk(path)` → { domain, riskLevel, policyGate, reason }
- `tagUnknownSensitive(paths)` → array of risk candidates
- `comprehensiveRiskAssessment(paths, text?)` → combined assessment
- `formatRiskSummary(assessment)` → human-readable report

## 7. Budget Per Role

| Role | Max input token | Catatan |
|------|-----------------|---------|
| architect | 20K | full repo tree + dependency |
| planner | 16K | mission decomposition |
| reviewer | 12K | evidence verifikasi |
| qa | 12K | policy compliance |
| executor | 10K | (DITUNDA) |
| general | 8K | LLM umum, no project context |

## 7a. A4 Patch — Context Budget Trimming Strategy (ADDED 2026-06-08)

**Status:** Implemented in `lib/context-builder.ts`.

**Masalah sebelumnya:** `slice(0, budget)` potong tengah kalimat/fungsi. Full snippets dimasukkan tanpa prioritas. Budget 20K untuk architect hanya di-enforce dengan pemotongan buta.

**Solusi:** Structured context builder dengan priority hierarchy:

**Priority order (highest → lowest):**
1. **Authority docs** (priority 1) — FINAL_DECISIONS, CONFLICT_MATRIX. Selalu masuk penuh.
2. **Repo map** (priority 2) — Tree structure + dependency graph.
3. **Symbol outline** (priority 3) — Imports, exports, class/function names, routes, guards, line numbers. Tidak ada full code body.
4. **Relevant snippets** (priority 4) — Clean summaries, briefs. Bisa di-summarize kalau budget habis.
5. **Full files** (priority 5) — Hanya kalau budget masih cukup.

**Aturan trimming:**
- Code: extract symbol outline (regex-based), bukan parse AST penuh.
- Tidak potong tengah fungsi. Kalau melebihi budget: summarize + mark `[... truncated: N sections omitted ...]`.
- `omitted[]` di-return sebagai metadata untuk debug/audit.

**Budget enforcement:**
- `estimateTokens()` = chars / 4 (rough).
- `buildStructuredContext()` iterasi section per priority, masukkan kalau muat, summarize kalau bisa, omit kalau tidak.
- Fallback ke old `.slice()` kalau structured builder gagal (safety net).

## 8. Implementasi Bertahap

```txt
v0 (sekarang)  : keyword + metadata + topicSources + raw-rag anchors
v1 (nanti)     : tambah git diff awareness (A5)
v2 (ditunda)   : vector index / embedding (P-002 sudah approved tapi butuh build)
```

## 9. Acceptance

- Query "rbac cashier" -> primary: role.seed.js, permissions.json, RBAC clean summary; risk zone: src/auth/.
- Query "stock divergence" -> primary: STOCK_SOURCE_OF_TRUTH_REVIEW, divergence plan; risk zone: src/stock/, schema.prisma.
- Pack tidak boleh melebihi budget role.
- Forbidden action selalu masuk "authority.forbidden_actions" agar critic bisa block.
