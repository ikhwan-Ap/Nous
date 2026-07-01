# Handoff — Hermes Visual UI Migration to n8n (Flowise/Langflow Removed)

## Status

```txt
HANDOFF_STATUS: MERGED_TO_MAIN
RUNTIME_STATUS: NOT_ENABLED
MODE: analysis_only_read_only
VISUAL_UI: n8n (replaces Flowise/Langflow)
```

Commits:

```txt
77d0786 chore: remove empty root dirs, move stray script, align Flowise port to 3003
28b95cf chore: remove Flowise/Langflow, use n8n as visual UI for Hermes
2444eae fix: bind Hermes to 0.0.0.0 for Docker n8n access
```

## Why

Flowise/Langflow were dropped as the visual layer. Hermes v2 is already an
OpenAI-compatible read-only server, so any visual/orchestration UI can consume
it over HTTP. n8n is now the chosen visual workflow tool. Hermes itself does not
embed a UI; it only exposes the API.

## What Was Removed

```txt
architecture/scripts/hermes/lib/flowise.ts        (deleted)
/api/flow + /api/flow/list routes                 (removed from hermes-v2-server.ts)
Flowise Telegram command handler                  (removed from telegram-assistant.ts)
docker-compose.langflow.yml                        (deleted)
docs/guides/LANGFLOW_LOCAL_SETUP.md                (deleted)
FLOWISE_BASE_URL / FLOWISE_API_KEY                 (removed from env configs)
package.json flowise/langflow/hermes:full scripts  (removed)
```

Note: the older handoff `HANDOFF_2026-06-07_HERMES_V2_FLOWISE_FINAL.md` is now
historical. Flowise is no longer part of the stack.

## What Was Added / Changed

```txt
docs/guides/N8N_INTEGRATION.md          n8n integration guide
docs/guides/hermes-n8n-workflow.json    importable n8n starter workflow
HERMES_V2_BIND default = 0.0.0.0        so Docker n8n can reach Hermes
.gitignore += *.log
t016-batch-classify.cjs moved to architecture/scripts/hermes/
```

## How n8n Reaches Hermes

Hermes binds to `0.0.0.0` (default). Remote n8n servers connect via Cloudflare tunnel.

| n8n runs in... | Base URL |
|----------------|----------|
| Remote server (typical, via Cloudflare tunnel) | `https://<uuid>.trycloudflare.com/v1` |
| Docker container (same host) | `http://host.docker.internal:8731/v1` |
| Native on same Windows host | `http://127.0.0.1:8731/v1` |

### Cloudflare Tunnel Setup

```powershell
# Start tunnel on Windows host (Hermes machine)
cloudflared tunnel --url http://localhost:8731

# Output:
# https://eastern-relationship-ate-satin.trycloudflare.com
```

> Quick tunnel = no Cloudflare account needed. URL changes every restart.
> For production: use a named tunnel with a free Cloudflare account for a stable URL.

## Hermes Endpoints Used By n8n (OpenAI-compatible)

```txt
POST /v1/chat/completions   chat (stream + non-stream)
GET  /v1/models             lists model id "hermes-v2"
POST /api/ask               { "question": "..." }
GET  /api/memory            memory stats
GET  /api/health            no-auth health probe
```

Auth header:

```txt
Authorization: Bearer <HERMES_V2_API_TOKEN>
```

Model id:

```txt
hermes-v2
```

## Run Steps

```powershell
# 1. start Hermes server
cd D:\App\laragon\www\JS-Project\hermes
.\node_modules\.bin\tsx.cmd architecture/scripts/hermes/hermes-v2-server.ts

# 2. ensure .env has a non-empty token
# HERMES_V2_API_TOKEN=<something>
# HERMES_V2_BIND=0.0.0.0 (default)
# HERMES_V2_PORT=8731 (default)

# 3. in n8n, import the starter workflow
# docs/guides/hermes-n8n-workflow.json
```

## n8n Workflow Options

Option A — OpenAI node (recommended):

```txt
Credentials -> OpenAI API
  API Key  = HERMES_V2_API_TOKEN
  Base URL = http://host.docker.internal:8731/v1  (Docker)
             http://127.0.0.1:8731/v1             (native)
OpenAI node -> Chat -> Model: hermes-v2
```

Option B — HTTP Request node (no credential):

```txt
POST http://host.docker.internal:8731/v1/chat/completions
Header Auth: Authorization = Bearer <HERMES_V2_API_TOKEN>
Body JSON:
{
  "model": "hermes-v2",
  "messages": [ { "role": "user", "content": "{{ $json.question }}" } ]
}
Answer path: {{ $json.choices[0].message.content }}
Hermes meta path: {{ $json.hermes }}  (confidence, memoryHit, scope, topic, needsScopeChoice, scopeOptions)
```

## Starter Workflow Caveats

File `docs/guides/hermes-n8n-workflow.json`:

```txt
- The HTTP node URL is a placeholder for Cloudflare tunnel:
  https://PASTE_YOUR_CLOUDFLARE_TUNNEL_URL_HERE/v1/chat/completions
  Replace it with the current Cloudflare tunnel URL (from cloudflared output).
  Quick tunnel URL changes every restart — named tunnel (free Cloudflare account) for stability.
- Authorization header value is "Bearer PASTE_HERMES_V2_API_TOKEN_HERE" — replace it with the real token from .env.
- timeout is 120000ms; safe for slow local LLM.
```

## Topic-Lock Interaction (important)

The topic-lock merge (`41e4dde`) exposes new fields in the chat response that
n8n can branch on:

```txt
$json.hermes.scope            project | hermes_meta | general_tech | off_topic | ambiguous
$json.hermes.topic            current conversation topic
$json.hermes.topicShifted     boolean
$json.hermes.needsScopeChoice boolean
$json.hermes.scopeOptions     array (only when needsScopeChoice)
```

When `needsScopeChoice` is true, the assistant did NOT answer — it asked for a
scope. An n8n workflow should detect this and ask the user to pick a scope, then
resend the question with that scope made explicit.

## Health Check From n8n

```txt
GET https://<uuid>.trycloudflare.com/api/health
Expected: {"status":"ok","runtime":"NOT_ENABLED",...}
```

If it fails:

```txt
1. Hermes server running? Check: curl http://127.0.0.1:8731/api/health
2. Cloudflare tunnel running? Check cloudflared process
3. HERMES_V2_BIND=0.0.0.0?
4. Cloudflare tunnel URL changed? Quick tunnel URL is ephemeral
```

## Known Runtime Issue

```txt
Local LLM provider http://localhost:20128/v1 was timing out during testing.
n8n calls to Hermes still return (scope/guard responses do not need LLM),
but full project/general_tech answers will be slow if the LLM provider is down.
```

## Hard Guards Still Intact

```txt
Runtime NOT_ENABLED.
n8n only consumes the read-only chat/ask API; it cannot enable runtime.
No autonomous execution, no production write, no auto-fix.
```

## Suggested Next Session

```txt
1. Ensure cloudflared tunnel is running: cloudflared tunnel --url http://localhost:8731
2. Copy the tunnel URL and token into the n8n workflow.
3. Import workflow into n8n and run /api/health then /v1/chat/completions.
4. Add an n8n branch on $json.hermes.needsScopeChoice to drive scope buttons in chat surfaces.
5. Verify local LLM endpoint (localhost:20128) health before blaming Hermes latency.
```
