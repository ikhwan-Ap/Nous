# 9router Concurrency Analysis

> **Date:** 2026-07-09
> **Status:** Analysis only — no code changes made to 9router

## Problem

9router (v0.5.20) mengalami bottleneck concurrency saat menerima multiple concurrent requests. Semua request ter-serialize saat credential selection, meskipun LLM API calls sendiri sudah concurrent.

## Architecture Overview

```
Client (Cline/Hermes/etc)
  ↓
MITM Proxy (port 20127) — pure TCP forward, no serialization
  ↓
9router Next.js Server (port 20128)
  ├── /v1/chat/completions → /api/v1/chat/completions
  ├── /v1/responses → /api/v1/responses
  └── /v1/messages → /api/v1/messages
  ↓
Credential Selection (c1) ← BOTTLENECK HERE
  ↓
LLM Provider API (OpenAI, Anthropic, etc)
```

## Root Cause: Global Serialization Mutex

**File:** `app/.next-cli-build/server/chunks/1051.js`, module `80238`

Credential selection function `c1()` (exported as `k`) menggunakan **global promise chain** yang meng-serialize SEMUA credential selection across ALL concurrent requests:

```javascript
// Module-level global — shared across ALL requests
let j = Promise.resolve();

async function k(a, b, c, g) {
  let l;
  let m = b instanceof Set ? b : b ? new Set([b]) : new Set;
  let n = g?.preferredConnectionId || null;
  let o = j;                          // grab previous promise
  j = new Promise(a => { l = a });    // set new promise for next waiter
  
  try {
    let b;
    await o;                          // ← WAITS for ALL prior selections
    // ... actual credential selection logic ...
  } finally {
    l && l();                         // release for next in queue
  }
}
```

### Impact

Jika 5 concurrent requests datang bersamaan:

| Request | Credential Selection | LLM Call |
|---------|---------------------|----------|
| Req 1   | ~5ms (immediate)    | Concurrent |
| Req 2   | waits Req 1, then ~5ms | Concurrent |
| Req 3   | waits Req 2, then ~5ms | Concurrent |
| Req 4   | waits Req 3, then ~5ms | Concurrent |
| Req 5   | waits Req 4, then ~5ms | Concurrent |

Total credential selection phase: **~25ms serial** instead of **~5ms parallel**.

Under heavy load (10+ concurrent requests), delay becomes significant — especially when credential selection involves DB reads + proxy config resolution.

### Why the Mutex Exists

Likely added to prevent race conditions on:
- `consecutiveUseCount` updates (round-robin sticky tracking)
- `lastUsedAt` timestamp updates
- `backoffLevel` / `testStatus` updates

However, `better-sqlite3` (used by 9router) is **synchronous and thread-safe** — writes are atomic at the SQLite level. The mutex is unnecessary for data integrity.

## Credential Selection Logic (c1/k)

```
1. Check if provider is "noAuth" (public) → return immediately
2. Get all active connections for provider from DB
3. Filter out:
   - Excluded connection IDs (already tried & failed in this request)
   - Model-locked connections (rate limited for specific model)
4. If all locked → return allRateLimited with retryAfter
5. Select credential based on strategy:
   - "fill-first" (DEFAULT): always pick k[0] (first available)
   - "round-robin": sticky round-robin with configurable limit
     - Sort by lastUsedAt (most recent first)
     - If consecutiveUseCount < stickyLimit → reuse same credential
     - Otherwise → pick least-recently-used, reset counter
6. Resolve proxy config for selected connection
7. Return credential object
```

## Fallback Strategy (vk/l)

When a credential fails:

```
1. Get connection's current backoffLevel
2. Check if resetsAt is in future → immediate fallback
3. Otherwise, compute backoff based on:
   - HTTP status (429, 500, 502, 503, 504)
   - Error type
   - Current backoff level (exponential)
4. If shouldFallback=true:
   - Lock credential (modelLock or global lock)
   - Update testStatus="unavailable"
   - Add to excluded set
   - Loop back to credential selection
5. If shouldFallback=false:
   - Return error response to client
```

## Combo Handler (Pr/p)

Combo = virtual model yang maps ke multiple real models.

### Fallback Mode (default)
- Models tried **sequentially** (for loop with await)
- If model fails with fallback-eligible error → try next model
- Transient errors (502/503/504) → wait cooldownMs before next
- Returns first success or last error

### Fusion Mode
- All models called **in parallel** (Promise.allSettled-style)
- Straggler grace period: 8s (configurable)
- Panel hard timeout: 90s (configurable)
- Minimum panel: 2 models must succeed
- Judge model synthesizes final answer from panel responses

### Round-Robin in Combo
- Sticky round-robin: same model used N times before rotating
- `comboStickyRoundRobinLimit` default: 5
- State stored in-memory Map (not persisted)

## Current 9router Configuration

### Global Settings
- `fallbackStrategy`: **fill-first** (default — always picks first credential)
- `stickyRoundRobinLimit`: 3
- `comboStrategy`: fallback
- `comboStickyRoundRobinLimit`: 5

### Provider Strategies (all already round-robin)
| Provider | Strategy | Sticky Limit |
|----------|----------|-------------|
| codex | round-robin | 4 |
| cursor | round-robin | 1 |
| github | round-robin | 1 |
| cline | round-robin | 7 |
| clinepass | round-robin | 3 |
| antigravity | round-robin | 2 |
| openrouter | round-robin | 1 |
| xai | round-robin | 1 |
| kimi | round-robin | 1 |
| (20+ other providers) | round-robin | 1 |

### Combo Strategies
| Combo | Strategy |
|-------|----------|
| Kantor | round-robin |
| Hermes-Nous | round-robin |
| Judge-Primary | fusion |
| Executor | round-robin |
| Thinking-agent | round-robin |

## How to Use 9router

### API Endpoints
- `POST /v1/chat/completions` — OpenAI-compatible chat
- `POST /v1/responses` — OpenAI Responses API
- `POST /v1/messages` — Anthropic-compatible messages
- `GET /v1/models` — List available models
- `POST /v1/embeddings` — Embeddings
- `POST /v1/audio/speech` — TTS
- `POST /v1/audio/transcriptions` — STT

### Authentication
- If `requireApiKey=true`: Bearer token or x-api-key header
- If `requireApiKey=false`: local mode, no auth needed

### Model Format
- Direct: `provider/model` (e.g., `openai/gpt-4o`)
- Alias: resolved via provider alias map
- Combo: combo name (e.g., `Kantor`, `Hermes-Nous`)

### Combo Configuration
Combos configured in 9router dashboard → Combos page. Each combo:
- Name (used as model name)
- List of models (provider/model format)
- Strategy: `fallback` (sequential) or `fusion` (parallel + judge)
- Sticky round-robin limit

### Provider Configuration
Providers configured in 9router dashboard → Endpoint page. Each provider:
- Type: openai-compatible, anthropic-compatible, custom-embedding
- Multiple credentials (connections) per provider
- Strategy: fill-first or round-robin
- Sticky limit for round-robin

### Key Files (9router install)
```
npm install location:
  D:\App\laragon\bin\nodejs\node-v22.22.3-win-x64\node_modules\9router\

App entry:
  app/server.js (Next.js standalone server)

Build output:
  app/.next-cli-build/server/
    ├── app/api/v1/chat/completions/route.js  (route handler)
    ├── chunks/1051.js  (credential selection + auth)
    ├── chunks/5961.js  (chat handler + routing logic)
    ├── chunks/8910.js  (combo handler: fallback + fusion)

Data:
  %APPDATA%\9router\
    ├── data.sqlite          (empty — legacy)
    ├── db\data.sqlite       (active database)
    ├── mitm\aliases.json    (MITM proxy aliases)
    └── runtime\             (node_modules for better-sqlite3)
```

## Potential Improvements (NOT implemented — for reference only)

1. **Remove global mutex** in `c1()` — replace with per-provider mutex or remove entirely
2. **Change global `fallbackStrategy`** from `fill-first` to `round-robin`
3. **Parallel combo fallback** — try top 2 models simultaneously instead of strict sequential
4. **Connection pooling** — cache credential lookups in-memory with TTL

> **Note:** These are suggestions only. 9router is a third-party package; modifications should be done upstream or via configuration, not by patching minified build output.