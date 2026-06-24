# A0 — Workspace State Event Listener

**Artifact:** A0
**Status:** Spec + Implemented (runtime code exists, Postgre schema ready)
**Purpose:** Track active session state (project, branch, files, event source) so Hermes knows "what I'm working on now" across requests.

---

## 1. Pendekatan

Hermes tidak boleh stateless antar-request. Workspace state memungkinkan:
- User switch project via `/project` — konteks ikut pindah
- Context pack builder tahu file mana yang baru disentuh
- Escalation tier tahu source event (Telegram/CLI/n8n)
- Token burn bisa di-track per project per session

## 2. Storage: Postgre

Postgre sudah tersedia dengan schema 20+ table. Redis tidak terinstall. File JSON rentan corrupt.

```sql
CREATE TABLE workspace_sessions (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  project_id UUID REFERENCES projects(id),
  session_token TEXT NOT NULL UNIQUE,
  active_repo_root TEXT,
  active_branch TEXT,
  repo_map_version TEXT,
  last_repo_scan TIMESTAMP,
  recent_touched_files TEXT[],
  active_file TEXT,
  event_source TEXT CHECK (event_source IN ('telegram','openwebui','n8n','cli','unknown')),
  expires_at TIMESTAMP DEFAULT (now() + interval '24 hours'),
  created_at TIMESTAMP DEFAULT now(),
  updated_at TIMESTAMP DEFAULT now()
);
```

## 3. TypeScript Interface

```typescript
type EventSource = 'telegram' | 'openwebui' | 'n8n' | 'cli' | 'unknown';

interface WorkspaceState {
  sessionId: string;
  projectId: string | null;
  activeProject: string;
  activeRepoRoot: string;
  activeBranch: string;
  repoMapVersion: string;
  lastRepoScan: string;
  recentTouchedFiles: string[];
  activeFile: string | null;
  eventSource: EventSource;
}
```

## 4. Core Functions

| Function | Purpose |
|----------|---------|
| `initWorkspaceSession(init)` | Create session + git auto-scan (branch, touched files) |
| `getWorkspaceSession(token)` | Retrieve session, null if expired |
| `switchProject(token, slug)` | Change active project, re-scan repo, clear topic lock |
| `updateSessionActivity(token, patch)` | Update touched files / active file |
| `scanRepo(token)` | Manual re-scan git |
| `expireSessions(hours)` | Cleanup expired sessions |
| `listActiveSessions(project?)` | List all active sessions |

## 5. Integration Points

- `context-pack.ts` → ContextPack.workspace anchor
- `telegram-assistant.ts` → session auto-created on first message
- `/project` command → switches active project
- Future: n8n sends `X-Hermes-Session` header

## 6. Token Burn Tracking (co-located)

```sql
CREATE TABLE llm_metrics (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  mission_id TEXT,
  project_id UUID REFERENCES projects(id),
  session_id UUID REFERENCES workspace_sessions(id),
  role TEXT NOT NULL,
  model TEXT NOT NULL,
  input_tokens_est INT,
  output_tokens INT,
  latency_ms INT,
  status TEXT,
  escalation_hops INT DEFAULT 0,
  created_at TIMESTAMP DEFAULT now()
);
```

Token burn auto-persisted after each advisor loop. Best-effort (silent fail if DB unavailable).

## 7. Rules

- One active project per session unless `/project` switch.
- Session expires after 24h inactivity.
- Short-term state (workspace_sessions) terpisah dari long-term memory (assistant_knowledge).
- Event source disimpan tapi semua source dinormalisasi ke format state yang sama.

## 8. Acceptance

- Session auto-created on first Telegram message → git branch detected.
- `/project my-monorepo` → switch aktif, reply includes project + branch.
- Session expired → new session created on next message.
- Token burn logged to llm_metrics after each LLM pipeline completion.

## 9. Implementation Reference

- Code: `architecture/scripts/hermes/lib/workspace-state.ts`
- Migration: `architecture/db/migrations/2026-06-08_workspace_sessions_llm_metrics.sql`
- Integration: `context-pack.ts`, `advisor-loop.ts`, `telegram-assistant.ts`
- Plan: `HERMES_COMPOSER_REVISION_PLAN.md`
