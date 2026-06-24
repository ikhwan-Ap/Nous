# Mapping — Project Isolation + Topic Lock

## Purpose

Mapping ini menjadi navigasi untuk sesi berikutnya agar implementasi tidak
nyasar ke SmartPOS entitlement/revenue atau runtime enable. Fokus tunggal:
**Hermes mampu membedakan project aktif, topik percakapan, dan scope pilihan user.**

## Problem Map

| Problem | Current Symptom | Risk | Target Fix |
|---|---|---|---|
| No hermes_meta mode | Pertanyaan multi-project/runtime bisa jatuh ke project/general | Hermes nyasar ke SmartPOS | Add `hermes_meta` mode in domain classifier |
| No conversation topic lock | Setiap pertanyaan berdiri sendiri | Pivot ambigu tidak terdeteksi | Add conversation window 5 user messages |
| No ambiguity UX | Hermes menebak scope | Salah project / salah evidence | Scope options/buttons |
| Memory only projectSlug-aware | Memory SmartPOS bisa muncul saat bahas Hermes | Jawaban cross-topic | Add topic column + topic-aware recall |
| Search always scans monorepo | hermes_meta tetap bisa tarik SmartPOS hits | Evidence salah domain | Topic-aware source selection |
| No no-project state | activeProjectSlug selalu project | Hermes-meta tidak punya ruang sendiri | Reserved slug `_hermes` |

## Approved State Model

```txt
activeProjectSlug:
  _hermes       = Hermes own runtime/governance context
  my-monorepo   = SmartPOS / my-monorepo context
  <other slug>  = future project profile

conversationTopic:
  hermes_meta
  project
  general_tech
  off_topic
  ambiguous
```

## Scope Options UX

When ambiguous:

```txt
Mau bahas konteks apa?
[Hermes Runtime]
[Project: my-monorepo]
[General Tech]
[Out of topic]
```

API shape target:

```json
{
  "needsScopeChoice": true,
  "scopeOptions": [
    { "id": "hermes_meta", "label": "Hermes Runtime" },
    { "id": "project:my-monorepo", "label": "Project: my-monorepo" },
    { "id": "general_tech", "label": "General Tech" },
    { "id": "off_topic", "label": "Out of topic" }
  ]
}
```

OpenAI-compatible text fallback:

```txt
Saya perlu scope:
1. Hermes Runtime
2. Project: my-monorepo
3. General Tech
4. Out of topic
Balas: scope 1/2/3/4
```

## Source Routing Matrix

| Topic | Primary Sources | Companion Sources | Blocked Sources |
|---|---|---|---|
| hermes_meta | Hermes docs/code/root governance | none/project only if user asks | monorepo_* by default |
| project | active project source + code + mapping | Hermes governance | other projects |
| general_tech | generic answer + no authority claim | none | project memory unless user asks |
| off_topic | refusal / ask scope | none | project + Hermes authority |
| ambiguous | no answer yet | scope options only | all evidence until scope chosen |

## Memory Routing Matrix

| Topic | Recall Rule |
|---|---|
| hermes_meta | projectSlug=`_hermes`, topic=`hermes_meta`; no SmartPOS recall |
| project | active project slug + topic=`project`; governance companion allowed |
| general_tech | topic=`general_tech`; no project authority claim |
| off_topic | no recall |
| ambiguous | no recall until user chooses scope |

Fallback:

```txt
unknown topic memory can be used only if confidence is high and no topic-specific hit exists.
```

## Topic Shift Rules

```txt
project -> hermes_meta:
  show banner, disable project recall this turn

hermes_meta -> project:
  show banner, use active project sources after confirmation/clear signal

general_tech -> project:
  allowed if project keywords strong

any -> ambiguous:
  show scope options, do not answer from evidence yet
```

Banner example:

```txt
Topic shift detected: project → hermes_meta.
Project memory recall cleared for this turn.
```

## Implementation Order

### Step 1 — Domain classifier

Files:

```txt
architecture/scripts/hermes/lib/domain.ts
architecture/scripts/hermes/lib/__tests__/domain.test.ts
```

Gate:

```txt
G1 PASS: classifier handles hermes_meta/project/general_tech/off_topic/ambiguous.
```

### Step 2 — Conversation lock

Files:

```txt
architecture/scripts/hermes/lib/conversation.ts
architecture/scripts/hermes/lib/__tests__/conversation.test.ts
package.json typecheck list
```

Gate:

```txt
G2 PASS: window=5, detects stable topic, shift, and ambiguity.
```

### Step 3 — Orchestrator wiring

Files:

```txt
architecture/scripts/hermes/lib/orchestrator.ts
```

Gate:

```txt
HERMES response header includes project + topic.
Ambiguous returns scopeOptions, no evidence answer.
Topic shift banner present.
```

### Step 4 — Memory isolation

Files:

```txt
architecture/scripts/hermes/lib/memory.ts
architecture/db/hermes_v2_assistant.sql
architecture/scripts/hermes/lib/__tests__/memory.test.ts
```

Gate:

```txt
G3 PASS: topic mismatch not recalled; unknown fallback high-confidence only.
```

### Step 5 — Search isolation

Files:

```txt
architecture/scripts/hermes/lib/search.ts
architecture/scripts/hermes/lib/__tests__/search.test.ts
```

Gate:

```txt
G4 PASS: hermes_meta skips monorepo_*; project still reaches role.seed.js/schema.prisma.
```

### Step 6 — Server + Telegram UX

Files:

```txt
architecture/scripts/hermes/hermes-v2-server.ts
architecture/scripts/hermes/telegram-assistant.ts
```

Gate:

```txt
/api/ask returns needsScopeChoice + scopeOptions when ambiguous.
OpenAI compatible returns numbered scope options.
Telegram inline buttons exist for ambiguous scope.
/api/project supports _hermes with confirm:true.
```

### Step 7 — Verification + handoff

Commands:

```txt
tsx --test architecture/scripts/hermes/lib/__tests__/*.test.ts
npm run typecheck (or tsc.cmd direct if PowerShell blocks npm.ps1)
```

Gate:

```txt
G1-G10 all pass.
Working tree clean after commit/merge.
New handoff created.
```

## Regression Must Not Break

```txt
- RBAC SmartPOS query still surfaces code authority (role.seed.js/schema.prisma).
- Flowise endpoints remain intact.
- LLM role rotation remains intact.
- Security hardening remains intact:
  HERMES_V2_API_TOKEN required,
  CORS allowlist,
  /api/memory and /api/flow protected,
  SQL read-only guard,
  Telegram allowlist.
- Runtime remains NOT_ENABLED.
```

## Related Existing Files

```txt
HANDOFF_2026-06-07_HERMES_PROJECT_ISOLATION_TOPIC_LOCK.md
HANDOFF_2026-06-07_HERMES_V2_MAIN_MERGE_COMPLETE.md
architecture/scripts/hermes/lib/domain.ts
architecture/scripts/hermes/lib/ownership.ts
architecture/scripts/hermes/lib/search.ts
architecture/scripts/hermes/lib/orchestrator.ts
architecture/scripts/hermes/hermes-v2-server.ts
ACTIVE_STATE.md
PHASE_4_RUNTIME_EXIT_CRITERIA.md
```

## Next Session Opening Prompt (suggested)

```txt
Read HANDOFF_2026-06-07_HERMES_PROJECT_ISOLATION_TOPIC_LOCK.md and
MAPPING_2026-06-07_PROJECT_ISOLATION_TOPIC_LOCK.md.
Implement project isolation + topic lock + scope buttons in a safe worktree.
Do not enable runtime. Do not touch C-016. Verify G1-G10 before merge.
```
