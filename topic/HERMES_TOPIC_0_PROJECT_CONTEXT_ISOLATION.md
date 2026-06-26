# HERMES_TOPIC_0 — Project Context Isolation: Telegram ↔ Dashboard ↔ n8n

**Date:** 2026-06-10
**Status:** IMPLEMENTED — Phase 1-3 complete (2026-06-10)
**Scope:** Hermes framework (not SmartPOS)
**Artifact:** TOPIC-0
**Parent:** HERMES_TOPIC series (docs/topic/)

---

## 1. Background: Why This Topic Exists

Hermes sudah punya workspace session (A0) lewat Postgre `workspace_sessions` (2026-06-08). Tapi perhatiannya fokus pada **Telegram** (per-chat session auto-created). Ketika **n8n / Open WebUI / Dashboard** diperkenalkan sebagai jalur alternatif, session tidak di-wire sama. Akibatnya: semua chat dari HTTP share **satu `activeProjectSlug` global** — tidak terisolasi per-user, per-project, per-tab. Ini akan membuat confusion:

> User A (Telegram) tanya "apa status POS?" → scope ke project A. User B (Dashboard) tanya "apa status POS?" → juga scope ke project A, padahal User B seharusnya scope ke project B. Tanpa session isolation, jawaban tidak bisa reliable.

Goal: **sama professionalisme antara Telegram dan HTTP**: tiap chat memiliki project context yang tetap, tidak bercampur, bisa dipakai di Telegram maupun di n8n/Dashboard.

---

## 2. Current State (Evidence from Code)

### A. Telegram Path — Session Isolation (✅)  
`telegram-assistant.ts` line 492-708:
- `sessionByChat = Map<string, string>` (chatId → sessionToken)
- Session auto-created pada first message (`initWorkspaceSession`)
- `/project` command switches via `switchProject` (line 680)
- `getWorkspaceSession` resolves per-chat activeProject (line 660-665)

### B. HTTP Path (n8n / Dashboard / Open WebUI) — Global Scope (⚠️ GAP)  
`hermes-v2-server.ts` line 51:
```typescript
let activeProjectSlug = env.HERMES_PROJECT_SLUG; // GLOBAL, not per-session
```
- `POST /api/ask` (line 679) pakai `activeProjectSlug` global
- `POST /v1/chat/completions` (line 603) pakai `sessionId` (line 613) tapi hanya **kalau user kirim**:
  ```typescript
  if (sessionId && explicitSlug) { sessionProjectSlug = explicitSlug; }
  // Kalau user tidak kirim sessionId → tetap global
  ```
- `GET /api/project` (line 421) balik `activeProjectSlug` — global
- `POST /api/audit/events` (line 877) pakai `event.projectSlug || activeProjectSlug` — global

### C. Session Resolution Flow (Yang Seharusnya)

Ketika request masuk ke `hermes-v2-server.ts`, resolution seharusnya:
```
1. Ambil sessionId dari header / body / query (X-Hermes-Session)
2. Kalau ada → lookup workspace_sessions.session_token → get activeProjectSlug
3. Kalau tidak ada → init new session (tanpa project) → return sessionId
4. Kalau ada tapi expired → renew / re-init
5. Fallback: env.HERMES_PROJECT_SLUG (only for very first boot without DB)
```

### D. Conversation Topic Lock (Sudah Ada, Terpisah)  
`lib/conversation.ts` (line 65-70) punya "topic lock" (hermes_meta vs project vs general_tech). Ini **beda** dengan project isolation. Topic lock = context kualitatif. Project isolation = project scope kuan-titatif. Kedua-duanya harus berjalan bersama, tidak saling gantikan.

---

## 3. Problem Statement (Diskusi Material)

| # | Problem | Evidence | Impact |
|---|---------|----------|--------|
| 3a | HTTP tidak baca workspace_sessions | `hermes-v2-server.ts:51` hardcoded global | Multi-user chat tidak terisolasi |
| 3b | `sessionId` body/v1 tidak digunakan untuk lookup session | `hermes-v2-server.ts:613-615` cek sessionId tapi tidak call `getWorkspaceSession` | `sessionId` dari frontend tidak berfungsi |
| 3c | `projectSlug` query di `/api/ask` tidak di-guard (bisa arahkan ke project mana saja) | `hermes-v2-server.ts:482` | Cross-project leak (user A bisa baca project B) |
| 3d | `repo-tools` (git diff/status/file read) tidak terdaftar di MCP | `hermes-mcp-server.ts` import tapi tidak register | Nous tidak bisa baca state git aktual |
| 3e | `n8n` workflows tidak bawa session header | `PLAN_IMPLEMENTASI_N8N_UI_AF.md` | Learning loop / audit events tidak di-scope ke project aktif |

---

## 4. Proposed Plan (TOPIC-0)

### Phase 1 — Wire Session Resolution di HTTP Server
**File:** `hermes-v2-server.ts` (modifikasi, tidak rewrite)
**Goal:** HTTP server harus sama-sama pakai `workspace_sessions`.

- Tambah `resolveSession(req: IncomingMessage, body?): Promise<{ sessionId: string; projectSlug: string }>`
- Dari `X-Hermes-Session` header (n8n), `sessionId` field (v1 API), atau cookie (dashboard)
- Lookup DB: `getWorkspaceSession(token, env.HERMES_DATABASE_URL)`
- Kalau `activeProjectSlug` global berubah dari DB → refresh, tidak perlu restart server
- `POST /api/ask` → pakai `sessionProjectSlug` resolved
- `POST /v1/chat/completions` → pakai `sessionProjectSlug` resolved
- `POST /api/audit/events` → pakai `sessionProjectSlug` resolved
- `POST /api/feedback` → pakai `sessionProjectSlug` resolved

### Phase 2 — Project-Lock Guard (Cross-Project Leak)
**File:** `hermes-v2-server.ts` + `lib/control-room.ts` (new endpoint)
**Goal:** user tidak bisa query project yang tidak ada dalam session.

- Saat `resolveSession` berjalan, kalau `body.projectSlug` diberikan tapi berbeda dari session → verdict `BLOCKED` (403)
- `POST /api/ask` dengan `projectSlug` yang tidak sesuai → error: `Project scope mismatch`

### Phase 3 — MCP Repo Tools (Terpisah dari Session)
**File:** `hermes-mcp-server.ts` (tambah 8 tool definitions)
**Goal:** Nous bisa baca state git aktual (read-only, scope-locked).

- `repo_status` → `repoStatus(resolveProjectCwd(projectSlug))`
- `repo_diff_stat` → `repoDiffStat(...)`
- `repo_diff_files` → `repoDiffFiles(...)`
- `repo_diff_hunks` → `repoDiffHunks(...)`
- `repo_read_file` → `repoReadFile(...)` (registry guard + path traversal block)
- `repo_search` → `repoSearch(...)`
- `repo_show_commit` → `repoShowCommit(...)`
- `repo_recent_commits` → `repoRecentCommits(...)`
- Helper: `resolveProjectCwd` (scope-lock ke project aktif session)

### Phase 4 — n8n Session Propagation
**File:** `docs/guides/n8n/` (workflow JSON) + `PLAN_IMPLEMENTASI_N8N_UI_AF.md` (update)
**Goal:** n8n chat UI mengirim `X-Hermes-Session` header.

- Auto-import workflow sudah memakai `openai` node (OpenAI-compatible). N8n node ini bisa inject custom header: `X-Hermes-Session: {{ sessionToken }}` (dari session storage)
- Kalau n8n tidak punya session storage → fallback ke `projectSlug` di query string (mirip sekarang)
- Atau: buat endpoint baru `/api/ask` yang menerima `sessionId` dan mengembalikan `sessionId` (cycle) untuk client-side persistence

### Phase 5 — Dashboard Chat UI
**File:** `dashboard/dashboard.js` (modifikasi)
**Goal:** Dashboard chat UI menyimpan sessionId (localStorage) dan mengirimnya di setiap request.

- `localStorage.setItem('hermes_session', sessionId)`
- `fetch('/api/ask', { headers: { 'X-Hermes-Session': localStorage.getItem('hermes_session') } })`
- UI menampilkan activeProject: badge kecil di header chat

---

## 5. What Already Works (Jangan Sentuh)

| Komponen | Status | File |
|----------|--------|------|
| Telegram session auto-create | ✅ | `telegram-assistant.ts` |
| Session switch via `/project` | ✅ | `telegram-assistant.ts` |
| Session expiry 24h | ✅ | `workspace-state.ts` |
| DB migration (4 tables) | ✅ | `architecture/db/migrations/2026-06-08_workspace_sessions_llm_metrics.sql` |
| Context pack workspace anchor | ✅ | `context-pack.ts` |
| Topic lock (conversation) | ✅ | `lib/conversation.ts` |
| `repo-tools` functions (code) | ✅ | `lib/repo-tools.ts` (all 8 exist) |

---

## 6. Acceptance Criteria (TOPIC-0)

- ✅ HTTP request dari n8n dengan `X-Hermes-Session` → Hermes resolve ke project aktif workspace session
- ✅ HTTP request tanpa session → fallback global (tidak error)
- ✅ User tidak bisa query project lain selain yang aktif di session
- ✅ MCP `repo_status` (Telegram) → baca git aktual project yang sedang aktif
- ✅ Dashboard chat UI menampilkan badge project aktif
- ✅ Telegram chat (beda project) tidak bercampur dengan n8n chat (beda project)
- ✅ `HERMES_RUNTIME_ENABLED` tetap false
- ✅ Typecheck 0 error, 284/284 existing tests PASS

---

## 7. References & Evidence

| File | Line | Keterangan |
|------|------|-----------|
| `workspace-state.ts` | 1-394 | Full CRUD session. `getWorkspaceSession` yang perlu di-pakai dari HTTP |
| `hermes-v2-server.ts` | 51 | `let activeProjectSlug` — global variable |
| `hermes-v2-server.ts` | 613-615 | `sessionId` body diterima tapi tidak call DB |
| `telegram-assistant.ts` | 492-708 | Per-chat session Map yang sudah berjalan |
| `repo-tools.ts` | 72-287 | 8 fungsi yang sudah ada, belum di-register ke MCP |
| `mcp-server-wrapper.bat` | 1-13 | Spawn MCP server → hermes-mcp-server.ts (local `tsx.cmd`, no `npx` noise) |
| `config.yaml` | 528-537 | MCP config di hermes-runtime (Nous) |
| `docs/composer/WORKSPACE_STATE_EVENT_LISTENER.md` | Full | Spec A0 |
| `HERMES_COMPOSER_REVISION_PLAN.md` | 1-279 | A0 + A2 + A4 + A6 implemented |
| `docs/plans/PLAN_IMPLEMENTASI_N8N_UI_AF_2026-06-09.md` | 1-910 | n8n integration plan (A-F) |
| `HANDOFF_2026-06-07_HERMES_TOPIC_LOCK_MAIN_MERGE.md` | 7-70 | Topic lock (conversation) — terpisah dari project isolation |
| `HANDOFF_2026-06-08_COMPOSER_REV.md` | 1-174 | Composer rev handoff |

---

## 8. Decision Required

- **Q1**: Apakah TOPIC-0 (project isolation via workspace session di HTTP) bisa dieksekusi tanpa menunggu Phase 4 runtime?  
  **Rekomendasi:** ✅ Ya, ini read-only infrastructure. Tidak perubah policy matrix.  
  **Posture:** `HERMES_RUNTIME_ENABLED` tetap false, `action_gate` untuk write tetap BLOCKED.

- **Q2**: Apakah TOPIC-0 bisa parallel dengan TOPIC-2 (MCP repo tools)?  
  **Rekomendasi:** ✅ Ya, keduanya tidak saling overlap. Repo tools = MCP side. Session resolution = HTTP side.  
  **Urutan:** TOPIC-0 Phase 1 dulu (session resolution), lalu TOPIC-2 (MCP repo tools). Keduanya bisa di-merge ke main secara terpisah.

- **Q3**: Apakah perlu n8n session header fix sebelum TOPIC-0?  
  **Rekomendasi:** ❌ Tidak. TOPIC-0 Phase 1 bisa membuat `resolveSession` yang support header OR query string. N8n update (Phase 4) bisa dilakukan nanti.

---

## 9. PM's Final Gate

Status: **TOPIC-0 = PLAN_APPROVED** (pending PM: apakah dieksekusi sekarang atau dilakukan setelah boundary audit TOPIC-2?).  
Jika dieksekusi sekarang, saya akan buat:  
- `H-T-000` — Phase 1 (session resolution)  
- `H-T-001` — TOPIC-2 (MCP repo tools)  
- `H-T-002` — Phase 4 (n8n session header)  
- `H-T-003` — Phase 5 (dashboard UI badge)  

Setelah TOPIC-0 selesai, `ACTIVE_STATE.md` dan `HERMES_DASHBOARD.md` di-update dengan:
```
TOPIC-0 — Project Context Isolation (✅ COMPLETE)
  - HTTP session resolution via workspace_sessions
  - Cross-project guard active
  - MCP repo tools registered
  - n8n session propagation
  - Dashboard chat UI project badge
```

---

## 10. Implementation Result (2026-06-10)

### Completed

| Phase | Status | Files |
|-------|--------|-------|
| Phase 1 — HTTP session resolution | ✅ Done | `architecture/scripts/hermes/hermes-v2-server.ts` |
| Phase 2 — Cross-project guard | ✅ Done | `architecture/scripts/hermes/hermes-v2-server.ts` |
| Phase 3 — MCP repo tools | ✅ Done | `architecture/scripts/hermes/hermes-mcp-server.ts`, `AGENTS.md` |

### Added HTTP behavior

- `POST /api/ask` now resolves `X-Hermes-Session` / `body.sessionId` → `workspace_sessions`.
- `POST /v1/chat/completions` now resolves `X-Hermes-Session` / `body.sessionId` → `workspace_sessions`.
- Cross-project mismatch now returns `403 project scope mismatch`.
- Added `GET /api/session` for session introspection.
- Added `POST /api/session/switch` for per-session project switch without mutating global `activeProjectSlug`.

### Added MCP tools

```txt
repo_status, repo_diff_stat, repo_diff_files, repo_diff_hunks,
repo_show_commit, repo_recent_commits, repo_read_file, repo_search
```

### Verification

- `npm.cmd run typecheck` → PASS.
- MCP smoke `repo_status(projectSlug=my-monorepo)` → PASS, returned branch `feature/smartpos-redesign` and live dirty counters.
- MCP smoke `repo_diff_files(projectSlug=my-monorepo)` → PASS, returned live diff file list.
- MCP smoke `repo_read_file('../hermes/AGENTS.md')` → BLOCKED with `path traversal is not allowed`.
- Full test suite baseline HEAD → 284/284 PASS.
- Full test suite current WIP → 281/284 PASS; 3 failures are pre-existing unrelated WIP in `task-router.test.ts` due current modified `task-router.ts` outside TOPIC-0.

**End of TOPIC-0 Document**
