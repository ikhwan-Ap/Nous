# HANDOFF — 2026-06-06 — Audit + Critical/High Fixes

## 1. Apa yang Sudah Dikerjakan Session Ini

### Audit
- Full audit hermes core (kode, governance, dependencies, schema)
- Full audit hermes-mapping (27 mapping files, source docs, governance ROI)
- Re-audit setelah cleanup

### Fixes (3 commits, sudah di-push)

| Commit | Action |
|--------|--------|
| `9858fdb` | Extract shared utils (`lib/utils.ts`) + topicConflicts (`lib/constants.ts`) — hilangkan duplikasi 5x |
| `99a612d` | Error handling (try/catch di 7 JSON.parse + answer() + bot handler) + schema SQL hardening (CASCADE, NOT NULL, indexes) |
| `3c126a6` | Hapus `telegraf`, pindah `@types/pg` ke devDeps |

### Cleanup
- Hapus 4 handoff lama (1,458 baris noise)
- Archive 4 stale docs (PHASE_TRACKER, PROJECT_CONTEXT, PLAN_CRITIQUE, HERMES_CORE_STRUCTURE)

## 2. Status Saat Ini

### CRITICAL — ✅ Semua Done
| Finding | Status |
|---------|--------|
| Shared utility module duplikasi | ✅ `lib/utils.ts` |
| `topicConflicts` diduplikasi 5x | ✅ `lib/constants.ts` |

### HIGH — 7/8 Done
| Finding | Status |
|---------|--------|
| `telegraf` dead dependency | ✅ Dihapus |
| `@types/pg` salah tempat | ✅ Dipindah ke devDeps |
| `config/telegram-controller.json` dead | ✅ Dihapus |
| `JSON.parse` tanpa try/catch | ✅ 7 lokasi di-wrap |
| `answer()` tanpa try/catch | ✅ Top-level + bot handler |
| Schema SQL tanpa CASCADE/NOT NULL | ✅ Fixed + 5 indexes (selaras: `phase2-sql-dry-run.ts` migration juga di-hardened, `events` & `canonical_states` `project_id NOT NULL REFERENCES projects(id) ON DELETE CASCADE`; regen `npm run phase2:sql:dry-run` PASS; ROLLBACK exec terhadap DB nyata PASS; `npm run phase2:db:validate` PASS — eventCount=5, projection_status=caught_up, rawContentIngested=false) |
| Legacy `telegram-bot.stub.ts` (619 baris dead) | ✅ Dihapus (sesudah `telegraf` removal); script `telegram:legacy*` dibuang dari `package.json`; `typecheck` PASS |
| God function `answer()` monolith | ✅ PARTIAL FIX — command registry steps 1-4 DONE (`lib/commands.ts`, `commandRegistry`); fallback intent classifier still inline |
| `telegram-assistant.ts` 1,586 baris | ⚠️ IMPROVED — routing, LLM client, RAG formatter, raw RAG handlers, metadata/source validators, and brief/curated extracted; file now ~975 lines; step 5/further module split pending |

### MEDIUM/LOW — Belum Dikerjakan
| Finding | Prioritas |
|---------|-----------|
| Tidak ada test framework | P2 |
| `HERMES_COMMAND_AUDIT.md` 473 baris | P3 |
| Governance docs 3,200+ baris | P3 |
| `main: "index.js"` tidak ada di package.json | P3 |

## 3. File Baru yang Dibuat

| File | Purpose |
|------|---------|
| `architecture/scripts/hermes/lib/utils.ts` | Shared functions: readMemory, writeMemory, appendMemory, safeCell, nowId, firstCodeBlock, section, tableRows |
| `architecture/scripts/hermes/lib/constants.ts` | Shared constants: TOPIC_CONFLICTS, TOPIC_ALIASES, TOPIC_NEXT_ACTIONS, TOPIC_PATTERNS, ALLOWED_TOPICS |
| `archive/` | Stale docs (PHASE_TRACKER, PROJECT_CONTEXT, PLAN_CRITIQUE, HERMES_CORE_STRUCTURE) |

## 4. Yang Perlu Diperhatikan Agent Lain

### Jangan Undo Perubahan Ini
- `lib/utils.ts` dan `lib/constants.ts` sudah di-import oleh 4 file
- Schema SQL sudah di-update — jangan revert CASCADE/NOT NULL
- `telegraf` sudah dihapus — jangan tambah lagi

### Kalau Mau Kerja di `telegram-assistant.ts`
- `answer()` sudah punya top-level try/catch — jangan hapus
- JSON.parse sudah di-wrap — jangan buka try/catch yang sudah ada
- Utility functions sudah di-import dari `lib/utils.ts` — jangan define ulang

### Kalau Mau Pecah Monolith
Baca guidance di bawah (Section 6).

## 5. Context dari Handoff Sebelumnya

Dari `HERMES_HANDOFF_2026-06-06.md`:

- Phase 3 COMPLETE, Phase 4 Policy APPROVED_WITH_CONDITIONS
- Raw RAG ACTIVE (108 files via Telegram `/rag`)
- Agent Control Layer v0.2 (Planner/Reviewer/QA/Risk)
- LLM: Xiaomi via 9router local
- Missions: C-013, C-014, C-015 — all DONE
- Pending: C-013 follow-ups (G-001 through G-007), C-016 RBAC execution

## 6. Guidance: Pecah Monolith `telegram-assistant.ts`

### Kenapa
- 1,586 baris dalam 1 file
- God function `answer()` — 80+ baris if/regex chain
- Setiap command baru harus edit monolith ini

### Cara
1. **Buat `architecture/scripts/hermes/lib/commands.ts`**

```typescript
// Pindah setiap regex handler ke function terpisah
export function handleTask(chatId: number | string | undefined, text: string): string { ... }
export async function handleValidateRag(): Promise<string> { ... }
export async function handleValidateAll(): Promise<string> { ... }
// ... dst untuk semua command
```

2. **Di `telegram-assistant.ts`**, ganti if/regex chain jadi command registry:

```typescript
import { handleTask, handleValidateRag, ... } from './lib/commands.js';

type CommandHandler = {
  pattern: RegExp;
  handler: (chatId: number | string | undefined, text: string) => Promise<string> | string;
  gateType?: 'READ_CONTEXT' | 'WRITE_TASK' | 'WRITE_DECISION';
};

const commands: CommandHandler[] = [
  { pattern: /^\/task/i, handler: handleTask, gateType: 'WRITE_TASK' },
  { pattern: /validate\s+rag/i, handler: () => handleValidateRag(), gateType: 'READ_CONTEXT' },
  { pattern: /validate\s+all/i, handler: () => handleValidateAll(), gateType: 'READ_CONTEXT' },
  // ... dst
];

async function answer(chatId: number | string | undefined, text: string): Promise<string> {
  try {
    for (const cmd of commands) {
      if (cmd.pattern.test(text)) {
        if (cmd.gateType) gate.send({ type: cmd.gateType });
        audit(chatId, cmd.pattern.source.slice(0, 30), 'ok', safeCell(text));
        return await cmd.handler(chatId, text);
      }
    }
    // fallback ke intent classification
    const intent = classify(text);
    gate.send({ type: intent === 'decisions' ? 'WRITE_DECISION' : 'READ_CONTEXT' });
    audit(chatId, 'intent', 'ok', intent);
    if (intent === 'status') return await statusReport();
    return response(intent);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    audit(chatId, 'answer_error', 'fail', safeCell(msg));
    return `Error: ${msg.slice(0, 200)}`;
  }
}
```

3. **Jangan ubah behavior** — hanya pindah kode, jangan tambah/ubah fitur
4. **Smoke test setelah refactor**: `npx tsx metadata-query.ts stock` + `npx tsx metadata-scaffold.ts`

## 7. Do Not Do Yet

```txt
- Jangan enable Phase 4 runtime tanpa PM command eksplisit
- Jangan raw-index 1k markdown files
- Jangan import raw MD ke Postgre canonical state
- Jangan stock final cutover
- Jangan autonomous action / auto-fix
- Jangan ubah payment/RBAC/tenant isolation code tanpa PM approval
```

## 8. Suggested First Prompt

```txt
Baca hermes/HANDOFF.md, hermes/ACTIVE_STATE.md.
Kita di Phase 3 COMPLETE, Raw RAG ACTIVE (108 files).
CRITICAL + 7/8 HIGH sudah fix.
Monolith refactor (answer() command registry) masih pending.
```
