# Hermes + n8n Integration

Connect n8n to the Hermes v2 server (OpenAI-compatible) for visual workflows.
Hermes runs locally on Windows; remote n8n servers reach it via Cloudflare tunnel.

## Architecture

```txt
n8n (remote server 1-4)
  → internet
  → Cloudflare Tunnel (cloudflared quick tunnel)
  → Hermes v2 (localhost:8731, Windows)
```

## Prerequisites

```txt
1. Hermes v2 server running: npm run hermes:v2:server
2. HERMES_V2_BIND=0.0.0.0, HERMES_V2_PORT=8731
3. HERMES_V2_API_TOKEN set in .env (required, non-empty)
4. cloudflared tunnel running: cloudflared tunnel --url http://localhost:8731
5. n8n running on remote server(s)
```

## Cloudflare Tunnel (Quick Tunnel)

Start the tunnel on the Windows host:

```powershell
cloudflared tunnel --url http://localhost:8731
```

Output example:

```txt
Your quick Tunnel has been created! Visit it at:
https://eastern-relationship-ate-satin.trycloudflare.com
```

Use this URL as the base URL in n8n.

> Quick tunnel is account-less and URL changes every restart.
> For a stable URL, use a **named tunnel** (requires free Cloudflare account).

## Reach Hermes from n8n

| n8n runs in... | Use this Base URL |
|----------------|--------------------|
| Remote server (via Cloudflare tunnel) | `https://<uuid>.trycloudflare.com/v1` |
| Docker container (same host) | `http://host.docker.internal:8731/v1` |
| Native on same Windows host | `http://127.0.0.1:8731/v1` |

> Hermes binds to `0.0.0.0` so the tunnel and local containers can reach it.

## Hermes Endpoints (OpenAI-compatible)

| Endpoint | Method | Purpose |
|----------|--------|---------|
| `/v1/chat/completions` | POST | Chat (streaming + non-streaming) |
| `/v1/models` | GET | List model (`hermes-v2`) |
| `/api/ask` | POST | Simple `{ "question": "..." }` |
| `/api/memory` | GET | Memory stats |
| `/api/health` | GET | Health (no auth) |

Auth: `Authorization: Bearer <HERMES_V2_API_TOKEN>`
Model: `hermes-v2`

## Option A — OpenAI node (recommended)

1. n8n → **Settings** → **Credentials** → **Add Credential** → **OpenAI API**
2. **API Key**: paste your `HERMES_V2_API_TOKEN`
3. **Base URL**: `https://<uuid>.trycloudflare.com/v1` (your tunnel URL)
4. Save
5. Add an **OpenAI** node → Resource: Chat → Model: `hermes-v2` → enter prompt

## Option B — HTTP Request node (env-driven, no literal secret)

- Method: `POST`
- URL (expression): `={{ ($env.HERMES_PUBLIC_BASE_URL || 'http://host.docker.internal:8731').replace(/\/$/, '') + '/v1/chat/completions' }}`
- Header `Authorization` (expression): `={{ 'Bearer ' + $env.HERMES_V2_API_TOKEN }}`
- Send Body → JSON:
  ```json
  {
    "model": "hermes-v2",
    "messages": [
      { "role": "user", "content": "{{ $json.question }}" }
    ]
  }
  ```
- Response answer path: `{{ $json.choices[0].message.content }}`

> This is exactly how the bundled workflows are wired: token and base URL come
> from `$env`, so nothing sensitive lives in the workflow JSON.

## Quick Health Test from n8n

Use HTTP Request node (no auth needed):

- GET `https://<uuid>.trycloudflare.com/api/health`
- Expected: `{"status":"ok", "runtime":"NOT_ENABLED", ...}`

If this fails, check:
1. Hermes server is running: `npm run hermes:v2:server`
2. Cloudflare tunnel is running and connected
3. `HERMES_V2_BIND=0.0.0.0` in `.env`
4. Hermes port 8731 is reachable locally: `curl http://127.0.0.1:8731/api/health`

## Starter Workflows

One importable workflow ships in this folder:

| File | Flow |
|------|------|
| `hermes-n8n-workflow.json` | Manual trigger + Telegram trigger → Hermes `/v1/chat/completions` → IF `needsScopeChoice` → manual output or Telegram reply |

The workflow has two entry points in one canvas: manual testing and Telegram production path.
No secret is stored in the workflow JSON — the HTTP nodes read n8n env vars and Telegram nodes use a credential.

### Set these on the n8n environment (not in this repo)

| Variable / credential | Used by | Purpose |
|-----------------------|---------|---------|
| `HERMES_V2_API_TOKEN` (env) | both workflows | Bearer token for the HTTP node (`$env`) |
| `HERMES_PUBLIC_BASE_URL` (env) | both workflows | Base URL of Hermes, e.g. `https://<uuid>.trycloudflare.com`. Falls back to `http://host.docker.internal:8731` |
| `TELEGRAM_ALLOWED_CHAT_ID` (env) | telegram | Comma-separated allow-list for the "Chat Allowed?" guard |
| Telegram API credential | telegram | Stores the bot token; never in JSON |

```txt
- n8n native: add the vars to the n8n process environment, then restart n8n.
- n8n Docker: pass them via -e or env_file on the n8n container.
- The HTTP node URL resolves at runtime:
    HERMES_PUBLIC_BASE_URL || HERMES_N8N_BASE_URL || http://host.docker.internal:<HERMES_V2_PORT|8731>
- Telegram nodes: open each Telegram node once and pick your Telegram credential
  (the placeholder credential id gets overwritten by n8n on selection).
```

> Workflow JSON holds only env references and a credential id reference — safe to commit.

## Example Flow (chat workflow)

```txt
[Manual Trigger]
   → [Set: question = "ringkas kondisi stock"]
   → [HTTP Request → Hermes /v1/chat/completions]
   → [IF: $json.hermes.needsScopeChoice]
        true  → ask user to pick scope
        false → [Set: answer = {{ $json.choices[0].message.content }}]
```

## Security Notes

```txt
- Hermes stays analysis_only_read_only (Phase 4 runtime NOT_ENABLED).
- n8n only consumes the read-only chat/ask API; it cannot enable runtime.
- Streaming: set "stream": true in the body for SSE chunks.
- Do not commit the real HERMES_V2_API_TOKEN or tunnel URL into the workflow JSON.
- Quick tunnel URLs are ephemeral — restart if tunnel reconnects with a new URL.
```
