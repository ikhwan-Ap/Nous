# Handoff — Hermes Topic Lock Main Merge

## Status

```txt
HANDOFF_STATUS: MERGED_TO_MAIN
MAIN_HEAD: 41e4dde merge: hermes topic lock and scope isolation
FEATURE_COMMIT: 0bbb5ea feat(hermes-v2): project isolation + topic lock + scope buttons + UX guards
BASE_MAIN_BEFORE_FEATURE: b999bdc chore: security hardening, test coverage, repo hygiene, Phase 4 exit criteria
MAIN_ADVANCED_WITH_N8N_BEFORE_MERGE: 2444eae, 28b95cf, 77d0786
RUNTIME_STATUS: NOT_ENABLED
MODE: analysis_only_read_only
AUTONOMOUS_EXECUTION: false
WRITE_ACCESS: false
```

## What Was Merged

Hermes now has the project-isolation/topic-lock layer from the 2026-06-07 handoff, merged on top of the newer main branch that already removed Flowise/Langflow and moved toward n8n.

Main merge commit:

```txt
41e4dde merge: hermes topic lock and scope isolation
```

Feature commit:

```txt
0bbb5ea feat(hermes-v2): project isolation + topic lock + scope buttons + UX guards
```

## Key Capabilities Added

### 1. Domain classifier expanded

File:

```txt
architecture/scripts/hermes/lib/domain.ts
```

Now supports:

```txt
hermes_meta
project
general_tech
off_topic
ambiguous
```

Also added:

```txt
reserved slug: _hermes
scope options: Hermes Runtime / Project:<slug> / General Tech / Out of topic
out-of-project override: "di luar smartpos", "secara umum", "best practice", etc. => general_tech
```

Important behavior:

```txt
- "project isolation / topic lock / Hermes runtime" => hermes_meta
- SmartPOS/RBAC/stock/etc. => project
- "rbac di luar smartpos" => general_tech, not project
- mixed Hermes runtime + SmartPOS RBAC => ambiguous + scope options
```

### 2. Conversation topic lock

New files:

```txt
architecture/scripts/hermes/lib/conversation.ts
architecture/scripts/hermes/lib/__tests__/conversation.test.ts
```

Behavior:

```txt
window: 5 latest user messages
tracks: currentTopic, priorTopic, topicShifted, ambiguous, scopeOptions
project -> hermes_meta shift shows banner and disables unknown memory fallback for the turn
ambiguous stops before search/LLM and asks scope choice
```

### 3. Search routing isolation

File:

```txt
architecture/scripts/hermes/lib/search.ts
```

Routing now:

```txt
hermes_meta  => Hermes sources only; skips monorepo_* and code_* sources
project      => project sources + code authority + hermes_governance companion only
general_tech => no internal sources; answer as general tech, no project authority claim
ambiguous    => no search; ask scope
```

Regression preserved:

```txt
Project RBAC queries still reach code authority:
- role.seed.js
- schema.prisma
- permissions.json
```

### 4. Memory topic isolation

Files:

```txt
architecture/scripts/hermes/lib/memory.ts
architecture/db/hermes_v2_assistant.sql
architecture/scripts/hermes/lib/__tests__/memory.test.ts
```

Non-destructive migration added:

```sql
ALTER TABLE assistant_knowledge ADD COLUMN IF NOT EXISTS conversation_topic TEXT DEFAULT 'unknown';
ALTER TABLE assistant_feedback  ADD COLUMN IF NOT EXISTS conversation_topic TEXT DEFAULT 'unknown';
```

Recall rule:

```txt
same conversation_topic => allowed
unknown fallback => allowed only at confidence >= 80
unknown fallback on topic-shift turn => disabled
mismatched conversation_topic => blocked
```

### 5. Orchestrator UX guards

File:

```txt
architecture/scripts/hermes/lib/orchestrator.ts
```

Added:

```txt
- ambiguous scope-choice short-circuit
- topic-intro guard for messages like "Okey ayok soal smartpos" or "Saya ingin bertanya tentang rbac saat ini"
- general_tech fast path
- Telegram/default compact behavior support via maxLlmIterations + fastLlm deps
- default fallback no longer shows full evidence wall unless detail/showEvidence=true
```

Important UX intent:

```txt
Default Telegram should not dump "Temuan awal" evidence wall for vague opener/low-confidence fallback.
Full evidence and 3-loop senior review should require user asking for detail/review/audit/challenge.
```

### 6. Telegram scope buttons + watch scripts

File:

```txt
architecture/scripts/hermes/telegram-assistant.ts
package.json
```

Scope buttons now attached to ambiguous replies from:

```txt
/ask ...
/hermes ...
/cek ...
plain text message
```

Buttons appear only when classifier returns `ambiguous`.

New scripts:

```json
"assistant:watch": "tsx watch architecture/scripts/hermes/telegram-assistant.ts",
"assistant:dry:watch": "cross-env HERMES_TELEGRAM_DRY_RUN=true tsx watch architecture/scripts/hermes/telegram-assistant.ts"
```

Recommended Telegram run command:

```powershell
cd D:\App\laragon\www\JS-Project\hermes
.\node_modules\.bin\tsx.cmd watch architecture/scripts/hermes/telegram-assistant.ts
```

## Verification

Run on merged main before handoff:

```txt
tsx --test architecture/scripts/hermes/lib/__tests__/*.test.ts
```

Result:

```txt
# tests 114
# pass 114
# fail 0
```

Typecheck:

```txt
tsc --noEmit -p tsconfig.json
```

Result:

```txt
PASS
```

## Known Runtime Issue: LLM endpoint latency

During smoke testing, local 9router endpoint timed out:

```txt
http://localhost:20128/v1/models => timeout
```

Impact:

```txt
Hermes may still feel slow if the configured local LLM provider is down/slow.
This is not caused by the 3-loop anymore for default Telegram; it is provider latency.
```

Mitigations:

```powershell
$env:HERMES_LLM_TIMEOUT_MS_DEFAULT="6000"
$env:HERMES_LLM_MAX_RETRIES_DEFAULT="0"
```

Or fix/start the local provider at:

```txt
http://localhost:20128/v1
```

Config source remains:

```txt
config/hermes-llm.json
```

## Merge Notes

Main had advanced after feature work with n8n-related commits:

```txt
2444eae fix: bind Hermes to 0.0.0.0 for Docker n8n access
28b95cf chore: remove Flowise/Langflow, use n8n as visual UI for Hermes
77d0786 chore: remove empty root dirs, move stray script, align Flowise port to 3003
```

Conflict resolved in:

```txt
architecture/scripts/hermes/telegram-assistant.ts
```

Resolution:

```txt
- preserved n8n-era removal of Flowise Telegram command/imports
- kept new domain/scope button import and topic-lock behavior
```

## Current Working Tree Caveat

After merge, these local files are still uncommitted/noisy and were not part of the topic-lock merge:

```txt
M  HERMES_COMMAND_AUDIT.md
?? cloudflared.err
?? cloudflared.out
?? docs/guides/hermes-n8n-workflow.json
```

There is also a stash still present:

```txt
stash@{0}: On main: main-noise-pre-merge
stash@{1}: WIP on main: 8ddbdfc ...
```

Do not assume working tree clean until those are reviewed.

## Hard Guards Still Intact

```txt
Runtime remains NOT_ENABLED.
No autonomous execution.
No production write.
No auto-fix.
No SmartPOS code/data mutation without PM gate.
P-010/P-012 governance/final decision mutation remains blocked-by-default.
```

## Suggested Next Session

Start by checking:

```powershell
git status --short
git log --oneline -5
npm test
npm run typecheck
```

Then validate UX in Telegram:

```txt
1. Okey ayok soal smartpos
   Expected: topic-intro compact reply, no evidence wall.

2. Saya ingin bertanya tentang rbac saat ini
   Expected: topic-intro compact reply, no evidence wall.

3. tentang rbac yang baik di luar smartpos
   Expected: GENERAL_TECH, no project evidence wall.

4. runtime hermes vs rbac cashier permissions.json di backend SmartPOS
   Expected: HERMES SCOPE CHOICE + inline buttons.

5. detail blueprint restaurant konsep
   Expected: full LLM/evidence mode only because user asked detail.
```

If response is still slow, first inspect the LLM endpoint health before changing Hermes logic.
