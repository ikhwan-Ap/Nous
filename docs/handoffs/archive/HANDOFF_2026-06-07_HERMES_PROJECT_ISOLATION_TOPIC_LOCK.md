# Handoff — Hermes Project Isolation + Topic Lock + Scope Buttons

## Status

```txt
HANDOFF_STATUS: READY_FOR_NEW_SESSION
TYPE: design + scope decisions (NOT yet implemented)
RUNTIME_STATUS: NOT_ENABLED (analysis_only_read_only)
BRANCH: main @ latest
MODE: build (implementation allowed in next session)
```

## Why This Exists

Diskusi sebelumnya mengungkap masalah inti: Hermes belum benar-benar paham
"sedang membahas apa". Saat user membahas multi-project / runtime Hermes,
Hermes bisa nyasar ke SmartPOS (RBAC/entitlement) karena keyword bertabrakan.

Fokus yang DISETUJUI user: **isolasi project + topic lock + scope buttons**.
BUKAN soal revenue. Istilah "revenue" adalah salah-baca asisten sebelumnya
(tertukar dengan SmartPOS entitlement). Abaikan istilah revenue di scope ini.

## Decisions Locked (dari diskusi PM/User)

```txt
D1. Reserved slug '_hermes' = sedang bahas Hermes sendiri (bukan project apa pun).
D2. Topic shift: SOFT shift — tampilkan banner + clear recall topik lama pada turn shift.
D3. Saat AMBIGU: jangan menebak. Tampilkan PILIHAN scope (button / numbered options).
    Opsi: [Hermes Runtime] [Project: <slug>] [General Tech] [Out of topic]
D4. Memory migration: tambah kolom 'topic' (default 'unknown') + fallback. Non-destructive.
D5. Conversation window: 5 pesan user terakhir untuk deteksi current topic.
D6. Pisahkan dua sumbu SmartPOS: role (RBAC/permission) vs plan (entitlement).
    Ini konteks SmartPOS, BUKAN scope kerja sekarang — catat sebagai future.
```

## Two-Layer State Model

```txt
activeProjectSlug  = my-monorepo | _hermes | <project-lain>
conversationTopic  = hermes_meta | project | general_tech | off_topic | ambiguous
```

Output header target:

```txt
Project : _hermes
Topic   : hermes_meta / project_isolation
Runtime : NOT_ENABLED (read-only)
```

## Implementation Plan (next session)

### 1. domain.ts — perluas classifier
```txt
mode: hermes_meta | project | general_tech | off_topic | ambiguous
hermes_meta keywords: hermes, runtime, multi project, project switch,
  governance, agent pool, agent ledger, DEC-, P-001..P-013, phase gate,
  phase 4, ownership gate, topic lock, project isolation, conversation scope
project keywords: smartpos, rbac, cashier, tenant, branch, subscription,
  role.seed, permissions.json, stock, payment, restaurant, laundry, kds
collision rule: hermes_meta menang jika frasa lebih spesifik
  ("project isolation" > "project"); jika tetap campur kuat => ambiguous
```

### 2. lib/conversation.ts (BARU) — topic lock
```txt
input: messages[] (ada di /v1/chat/completions)
window: 5 pesan user terakhir
output: { currentTopic, priorTopic, topicShifted, ambiguous, scopeOptions? }
Telegram /ask single-shot: fallback ke domain classifier
```

### 3. Scope buttons / options
```txt
Telegram: inline keyboard [Hermes Runtime][Project: <slug>][General Tech][Out of topic]
/api/ask: return { needsScopeChoice, scopeOptions[] } saat ambiguous
OpenAI-compatible UI: numbered text options ("scope 1/2/3/4")
```

### 4. Memory isolation (Postgre)
```txt
ALTER: assistant_knowledge.topic text default 'unknown'
ALTER: assistant_feedback.topic text default 'unknown'
recall: (projectSlug, topic) first; unknown fallback only if high confidence
on topic shift: disable previous-topic recall for current turn
migration: non-destructive, fallback graceful
```

### 5. Search isolation (lib/search.ts)
```txt
hermes_meta  -> Hermes docs/code only; SKIP monorepo_* sources
project      -> active project + Hermes governance companion
general_tech -> answer generally, no project authority claim
off_topic    -> safe refusal / offer switch
```

### 6. scanPriorWork isolation (lib/memory.ts)
```txt
filter ledger by topic; jangan tarik SmartPOS ledger saat hermes_meta
```

### 7. Project switch safe flow (hermes-v2-server.ts)
```txt
POST /api/project tetap confirm:true
switch -> clear conversation topic lock
switch to _hermes -> project recall disabled, governance jadi primary
switch to project -> Hermes governance jadi companion (bukan primary)
audit entry ke AGENT_AUDIT_LEDGER.md setiap switch
```

## EXIT / GATE CRITERIA (fitur ini baru "lolos" jika SEMUA pass)

```txt
G1. domain.test.ts: hermes_meta vs project vs general_tech vs off_topic vs ambiguous
    semua kasus klasifikasi PASS (min 1 test per mode + 2 collision cases).
G2. conversation.test.ts: window 5 pesan mengunci topik; shift project->hermes_meta
    terdeteksi; pertanyaan ambigu mengembalikan scopeOptions.
G3. memory.test.ts: knowledge topik berbeda TIDAK ter-recall; unknown fallback
    hanya saat confidence tinggi.
G4. search.test.ts: mode hermes_meta TIDAK memindai sumber monorepo_*.
G5. Regresi: pertanyaan "isolasi project / multi project / runtime" TIDAK lagi
    menarik konteks SmartPOS (bukti: evidence paths kosong dari monorepo_*).
G6. RBAC SmartPOS tetap sampai kode (role.seed.js/schema.prisma) saat topic=project
    (jangan sampai isolasi malah memutus code-source search yang sudah ada).
G7. Hard guards utuh: ownership FORBIDDEN_AUTO, P-010/P-012 blockedByDefault,
    off_topic refusal, runtime NOT_ENABLED — tidak ada yang longgar.
G8. Scope buttons muncul HANYA saat ambiguous; saat topik jelas TIDAK cerewet.
G9. typecheck PASS (tsc) + npm test PASS (semua modul existing tetap hijau).
G10. Memory migration aman: data lama tetap recall-able (fallback), tidak destructive.
```

Target kualitas (bukan kalendar): semua G1-G10 hijau dalam satu sesi build,
verifikasi via `tsx --test` + `tsc`. Tidak ada auto-merge ke main tanpa
test/typecheck hijau.

## Hard Guards — JANGAN dibuka di sesi ini

```txt
- Runtime tetap NOT_ENABLED (enable runtime = topik DEC-007 terpisah)
- ownership.ts FORBIDDEN_AUTO (deploy, prod migrate, auto-merge, stock cutover)
- ownership.ts P-010/P-012 blockedByDefault (FINAL_DECISIONS, governance mutation)
- DEC-006 raw RAG conditions
- C-016 SmartPOS execution backlog
- P-003 auto-fix / P-009 stock cutover
- code-source search RBAC (jangan diputus oleh isolasi)
```

## Files Likely Touched (next session)

```txt
architecture/scripts/hermes/lib/domain.ts              (extend)
architecture/scripts/hermes/lib/conversation.ts        (NEW)
architecture/scripts/hermes/lib/orchestrator.ts        (wire topic + scope)
architecture/scripts/hermes/lib/search.ts              (topic-aware sources)
architecture/scripts/hermes/lib/memory.ts              (topic column + recall)
architecture/scripts/hermes/hermes-v2-server.ts        (scope options + switch)
architecture/scripts/hermes/telegram-assistant.ts      (inline keyboard buttons)
architecture/db/hermes_v2_assistant.sql                (topic column migration)
architecture/scripts/hermes/lib/__tests__/domain.test.ts
architecture/scripts/hermes/lib/__tests__/conversation.test.ts  (NEW)
architecture/scripts/hermes/lib/__tests__/memory.test.ts
architecture/scripts/hermes/lib/__tests__/search.test.ts
package.json                                           (typecheck list + conversation.ts)
```

## NOT In Scope (future, do not start)

```txt
- SmartPOS entitlement/plan-tier enforcement (GAP-05) — SmartPOS product work
- DEC-007 runtime enable — separate governance topic
- C-016 asisten owner / user creation fix — SmartPOS backlog, BLOCKED
- revenue/monetization gate for Hermes itself — not requested
```

## First Step For Next Session

```txt
1. Read MAPPING_2026-06-07_PROJECT_ISOLATION_TOPIC_LOCK.md (sibling file).
2. Create worktree aman (jangan kerja langsung di main working tree).
3. Implement domain.ts + conversation.ts first, with tests (G1, G2).
4. Then memory/search isolation (G3, G4), then server/telegram scope buttons (G8).
5. Verify all G1-G10, then handoff + merge.
```
