# READ-ONLY AUDIT: Kenapa Composer/Governance Tidak Bisa Audit UI Source-Code 32 Halaman Owner

## TL;DR (Jawaban Langsung)

**Hermes MCP (`hermes-governance`) punya `repo_read_file` dan `repo_search`, sehingga source-code bisa dibaca.** Tapi karena Nous pakai **jalur `synthesize_with_role` → `compose_context`**, Composer hanya return `context pack` (snippet, metadata, routing), **bukan** isi file penuh atau traversal directory. Jadi audit 32 halaman UI harus manual via `repo_read_file` satu per satu, atau Nous harus tambah kebutuhan file dalam pertanyaan agar Composer tambah ke `context pack`.

**Ini bukan bug** — ini adalah **design gap** antara Composer context (read-only routing) dan full-source repo access.

---

## Status: Aman (Tidak Ada Bug, Tidak Ada Perubahan File)

| Cek | Status | Lokasi | Detail |
|-----|--------|--------|--------|
| Env runtime | `true` | `.env:8` | `HERMES_RUNTIME_ENABLED=true` |
| Env autonomous | `true` | `.env:9` | `HERMES_AUTONOMOUS_ENABLED=true` |
| P003 guard | `false` | `.env:17` | `HERMES_P003_OPEN=false` (execution tetap PM-gated) |
| Advisor in chat | `true` | `.env:26` | `HERMES_ADVISOR_IN_CHAT=true` (composer active) |
| MCP repo_read_file | Ada | `hermes-mcp-server.ts:841` | Registry-gated, read-only |
| MCP repo_search | Ada | `hermes-mcp-server.ts:856` | Git grep, read-only |
| MCP compose_context | Ada | `hermes-mcp-server.ts:738` | Routing plan read-only |
| MCP synthesize_with_role | Ada | `hermes-mcp-server.ts:630` | LLM dengan evidence snippet |
| Registry path gating | Aktif | `registry-index.ts:418` | `registryGatePath` block sensitive path |
| `.env` | Aman | `root/.env` | `ALLOW_READ_ONLY` (read-only) |

---

## Root Cause (3 Layer)

### Layer 1: `compose_context` dan `synthesize_with_role` adalah Context-Pack Builder

- `compose_context` call `buildContextPackAsync` → return `context pack` (mission + authority + evidence + repo metadata) — `hermes-mcp-server.ts:738`
- `synthesize_with_role` call `searchSources` → return `hits` (8 snippet) → dikirim ke LLM — `hermes-mcp-server.ts:650`
- **Keduanya tidak otomatis** scan semua file dalam directory. Evidence = `searchSources` (semantic search via keyword match) — `search.ts:100`.

### Layer 2: `repo_read_file` dan `repo_search` adalah File-Level Tools

- `repo_read_file` → `repoReadFile` → `readFileSync` — `repo-tools.ts:256`
- `repo_search` → `git grep` — `repo-tools.ts:270`
- Tools ini **ada di MCP**, tapi **tidak otomatis dipanggil** Composer. Nous harus secara eksplisit panggil `repo_read_file(path)` untuk baca file.

### Layer 3: Mission Classifier Menganggap Audit = Read-Only

- `classifyMission` → `READ_ONLY_SIGNALS` cocok dengan `cek`, `audit`, `review`, `periksa` → verdict `ALLOW_READ_ONLY` — `mission-classifier.ts:50`
- Task router `routeTask` → `isReadOnly` true → complexity `medium`/`light_rag` → role `planner`/`reviewer` — `task-router.ts:36`
- Tidak ada branch khusus untuk “deep audit per page”.

---

## Kenapa Nous Bilang “Composer Cuma Punya Permission Matrix”

Karena Nous pakai `compose_context` sebagai **first step**, lalu `synthesize_with_role(role=reviewer)`. Jalur ini:

1. `compose_context` → return `context pack` (mission, authority, scope, evidence summary, route plan)
2. `synthesize_with_role` → LLM dengan **8 snippet evidence** saja
3. **Bukan** dengan 32 file `page.tsx` dibaca

Nous **tidak melanjutkan** dengan `repo_read_file` untuk setiap halaman. Padahal repo tools tersedia.

---

## Bukti Source (Read-Only)

### A. `compose_context` → Read-Only Routing Plan
```
hermes-mcp-server.ts:738
  case 'compose_context': {
    const pack = await buildContextPackAsync({...});
    const route = routeTask({...});
    return {
      summary: summarizeContextPack(pack),
      route: { complexity, primaryRole, escalateTo, verdict, reason },
      note: 'Read-only routing plan. ...',
    };
  }
```

### B. `synthesize_with_role` → Search Evidence (8 snippet)
```
hermes-mcp-server.ts:650
  if (useEvidence) {
    const hits = searchSources(question, sources, 8, idx);
    context = buildContext(hits, 6000, { meta: false }) || 'No internal context found.';
  }
  const answer = await HERMES_LLM.chat(question, context, role);
```

### C. `repo_read_file` → File-Level Access (Tersedia)
```
hermes-mcp-server.ts:841
  case 'repo_read_file': {
    const gate = registryGatePath(path, slug);
    if (gate.blocked) return { blocked: true, reason: gate.reason, content: null };
    const content = repoReadFile(cwd, path);
    return { content };
  }
```

### D. `task-router.ts` → `isReadOnly` jadi `reviewer`
```
task-router.ts:36
  const isReadOnly = input.mission.verdict === 'ALLOW_READ_ONLY';
  // 3a. Simple lookup
  if (isReadOnly && input.evidence.length < 3 && isShort) {
    return { primaryRole: 'light_simple', ... };
  }
  // 4. Default medium analysis
  return { primaryRole: 'planner', ... };
```

---

## Rekomendasi (No-Edit, Hanya Panduan)

Untuk audit 32 halaman owner, ada **3 jalur**:

### Jalur A: Nous Panggil `repo_read_file` Eksplisit (Rekomendasi)
Nous perlu tambahkan instruksi di AGENTS.md atau skill:
```
Jika PM minta audit source-code per-page:
  - Panggil repo_search(query="page.tsx") atau repo_read_file(path="...") untuk setiap file
  - Lalu synthesize_with_role dengan evidence dari file tersebut
```
Ini tidak perlu edit Composer, cuma Nous perlu pakai tool yang sudah ada.

### Jalur B: PM Panggil `repo_read_file` Manual via MCP (Langsung)
PM (Anda) bisa:
```
repo_read_file(path="apps/admin/src/app/(dashboard)/owner/page.tsx")
repo_read_file(path="apps/admin/src/modules/dashboard/OwnerDashboard.tsx")
repo_search(query="OwnerDashboard")
```
Tapi ini manual 32 file = 32 call.

### Jalur C: Tambah Composer Auto-Source-Scan (Need PM Approval)
Kalau mau Composer otomatis baca file-file relevan untuk audit, perlu:
1. `buildContextPackAsync` tambah `repo_read_file` untuk setiap path di `selectedPaths`
2. Atau tambah `repo_scan` tool untuk directory traversal
3. Update `AGENTS.md` instruksi Composer

Ini butuh edit: `context-pack.ts`, `hermes-mcp-server.ts`, `AGENTS.md`, dan PM approval.

---

## Kesimpulan

| Pertanyaan | Jawaban |
|------------|---------|
| Composer bisa audit UI? | Bisa, tapi **tidak otomatis**. Composer punya `repo_read_file` dan `repo_search`. Nous perlu pakai eksplisit. |
| Kenapa Nous bilang “cuma context pack”? | Karena Nous pakai `synthesize_with_role` tanpa `repo_read_file`. Composer hanya kasih evidence summary (8 snippet). |
| Apakah ada bug? | **Tidak**. Ini design gap. Composer bukan source-code scanner. Composer adalah governance + routing + LLM orchestrator. |
| Perlu edit? | **Tidak wajib**. Nous bisa pakai `repo_read_file` sekarang. Kalau mau auto, butuh Phase 5 (edit Composer). |

**Status: Aman. No changes. Read-only audit done.**
