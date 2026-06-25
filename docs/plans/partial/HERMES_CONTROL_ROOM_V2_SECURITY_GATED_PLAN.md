# Hermes Control Room v2 — Security-Gated n8n Workflow Plan

Status: LOCAL IMPLEMENTATION DONE — server/deploy credential phases remain deferred
Owner: opencode
Date: 2026-06-08
Scope: Define the next Hermes n8n Control Room architecture after Composer A0/A2/A4/A6, audit remediation, and security/backup/deploy hardening planning.

## 0. Executive Decision

Control Room v2 may proceed locally only after security is treated as effectively complete.

For this plan, security is considered complete when all local/security-code blockers are fixed and verified, while server/deployment credentials remain deferred behind PM reminders.

The important distinction:

```txt
Allowed now/local:
- local PostgreSQL test with PM approval
- local Hermes HTTP endpoints
- local n8n workflow files
- local bearer-token smoke test
- audit/security code remediation
- local monitoring/metrics workflow

Deferred/server-gated:
- production server SSH
- DNS/TLS/reverse proxy credentials
- Cloudflare production tunnel credentials
- CI/CD deploy secrets
- off-machine backup credentials
- production Telegram/n8n bot credential decision
```

This means the workflow can be designed and implemented for local testing, but anything that needs production/server credentials must stay skipped and visible as reminder/follow-up.

---

## 1. Security Completion Gate

### 1.1 Required before Control Room v2 implementation

| Gate | Required State | Evidence |
|---|---|---|
| SQL injection fix | `getTokenBurnSummary()` uses parameterized SQL | `workspace-state.ts`, `workspace-state.test.ts` |
| Session token security | `generateSessionToken()` uses CSPRNG | `workspace-state.ts`, `workspace-state.test.ts` |
| Dedicated tests | New modules have tests | workspace/risk/context/escalation tests |
| Migration verified | migration file exists and is tracked | `architecture/db/migrations/2026-06-08_workspace_sessions_llm_metrics.sql` |
| Typecheck | clean | `npm run typecheck` |
| Tests | green | `npm test` |
| Runtime posture | no autonomous execution | `/api/health`, `.env`, config |
| Token posture | n8n reads token from env | workflow JSON and `Start-n8n-Local.bat` |

### 1.2 Must remain true

```txt
HERMES_AUTONOMOUS_ENABLED=false
executor BLOCKED by P-003
PM is the final gate
No SmartPOS source write path
No raw 1k MD RAG import
No production deployment without PM activation
```

### 1.3 Local PostgreSQL exception

Local PostgreSQL may be used for testing because it already exists locally.

Allowed with explicit PM/local confirmation:

```txt
psql -f architecture/db/migrations/2026-06-08_workspace_sessions_llm_metrics.sql
```

This is a local schema test, not production deploy.

---

## 2. Deferred Server/Credential Reminders

These must be skipped until the PM opens the relevant server/deployment phase.

| Reminder ID | Deferred Item | Why Deferred | Required PM Action |
|---|---|---|---|
| PM-REM-HERMES-SERVER-001 | Cloudflare production tunnel credentials | Requires external account/credential | Choose tunnel strategy |
| PM-REM-HERMES-SERVER-002 | Server SSH/domain/TLS credentials | Requires production server access | Provide deploy target |
| PM-REM-HERMES-SERVER-003 | CI/CD deploy secrets | Requires GitHub/GitLab secret policy | Approve CI/CD target |
| PM-REM-HERMES-SERVER-004 | Off-machine backup credentials | Requires NAS/S3/cloud target | Select backup storage |
| PM-REM-HERMES-SERVER-005 | Production Telegram/n8n credential path | Avoid double poller | Choose Nous Telegram OR n8n Telegram |
| PM-REM-HERMES-SERVER-006 | Reverse proxy TLS/DNS | Requires domain/server readiness | Provide DNS/TLS plan |

These reminders are already registered in `PM_DECISION_QUEUE.md`.

---

## 3. Why n8n Must Change

The current n8n workflow is an MVP chat/control room.

Because Composer Rev introduced A0/A2/A4/A6, n8n now needs to operate as an orchestration surface, not just a chat proxy.

New backend capabilities/requirements:

| Layer | New Meaning for n8n |
|---|---|
| A0 Workspace State | n8n must be project/session-aware |
| A4 Risk Heuristic | n8n must branch on risk candidates and reconcile status |
| A4 Context Builder | n8n should consume context/route metadata, not raw RAG |
| A2/A6 Escalation Tier | n8n must route PASS/DISCUSS/PM_REVIEW/BLOCKED separately |
| `llm_metrics` | n8n should monitor token burn and role usage |
| `project_topic_sources` | n8n can onboard/import project topic metadata |
| Graphify sidecar | Hermes can build/query project evidence graph from folder/path import |
| hardening plan | n8n should produce health/audit/backup alerts locally |

Conclusion:

```txt
n8n target role = Hermes Ops Control Plane / Control Room
not merely = OpenAI-compatible chat frontend
```

---

## 4. Final Workflow Set

Control Room v2 should become 5 workflows.

```txt
1. Hermes Control Room — Intake & Answer
2. Hermes Project Onboarding / Import
3. Hermes Metrics & Token Burn Monitor
4. Hermes Risk & Audit Ledger
5. Hermes Security / Backup / Health Ops
```

The existing `docs/guides/hermes-n8n-local-chat.json` can remain a bundled starter, but final workflow files should live under:

```txt
docs/guides/n8n/hermes-control-room-intake.json
docs/guides/n8n/hermes-project-onboarding.json
docs/guides/n8n/hermes-metrics-monitor.json
docs/guides/n8n/hermes-risk-audit-ledger.json
docs/guides/n8n/hermes-security-health-ops.json
```

---

## 5. Workflow 1 — Hermes Control Room: Intake & Answer

### 5.1 Purpose

Main user-facing workflow for Manual / Chat / optional Telegram input.

It should:

- normalize input
- verify safety posture
- resolve project/session
- call composer
- reconcile risk
- branch by tier/verdict
- only call final answer path when allowed
- write audit event

### 5.2 Node-by-node flow

```txt
[Manual Trigger]
[Chat Trigger]
[Telegram Trigger optional]
        ↓
[Normalize Input]
        ↓
[Load Runtime Env]
        ↓
[Security Preflight: GET /api/health]
        ↓
[Abort if unsafe]
        ↓
[Resolve Project: GET /api/projects]
        ↓
[Resolve Session: GET /api/sessions or local session token]
        ↓
[Compose Context / Roll: POST /api/compose]
        ↓
[Reconcile Risk: POST /api/reconcile]
        ↓
[Merge Compose + Reconcile]
        ↓
[Tier Decision Switch]
        ├─ PASS / auto_answer
        │    → [Call Hermes Answer: POST /v1/chat/completions]
        │    → [Format Answer + Metadata]
        │    → [Reply]
        │    → [Audit Event]
        │
        ├─ DISCUSS / needs_scope / needs_clarification
        │    → [Build Clarification]
        │    → [Reply Clarification]
        │    → [Audit Event]
        │
        ├─ PM_REVIEW / needs_pm_review
        │    → [Build PM Review Packet]
        │    → [Send PM Alert]
        │    → [Stop / Wait]
        │    → [Audit Event]
        │
        └─ BLOCKED
             → [Build Blocked Response]
             → [Reply Blocked + Safe Alternative]
             → [PM Alert if critical]
             → [Audit Event]
```

### 5.3 Input contract

Normalized input object:

```json
{
  "source": "manual|chat|telegram|webhook",
  "question": "string",
  "chatId": "string|null",
  "userId": "string|null",
  "projectSlug": "my-monorepo",
  "sessionToken": "string|null",
  "debug": false
}
```

### 5.4 Security preflight contract

Call:

```txt
GET /api/health
```

Workflow must continue only if:

```txt
status == ok
autonomousExecution == false
writeAccess == false
llm == true OR allowed fallback path exists
```

If not:

```txt
return BLOCKED_HEALTH_PRECHECK
send PM alert if source is PM channel
write audit event
```

### 5.5 Compose contract

Call:

```txt
POST /api/compose
```

Request:

```json
{
  "input": "question",
  "role": "planner",
  "runAdvisor": false
}
```

Important output fields:

```txt
mission.verdict
posture
route.complexity
route.primaryRole
route.escalateTo
route.verdict
route.reason
evidenceCount
runtime.autonomousExecution
runtime.writeAccess
authority.pmActivationRequired
```

### 5.6 Reconcile contract

Call:

```txt
POST /api/reconcile
```

Important output fields:

```txt
reconcile.domain
reconcile.status
reconcile.oneLine
reconcile.claims.length
```

### 5.7 Tier decision mapping

| Condition | Workflow branch | Behavior |
|---|---|---|
| `mission.verdict == BLOCKED` | BLOCKED | no answer generation; safe alternative only |
| `route.verdict == blocked` | BLOCKED | no answer generation |
| `authority.pmActivationRequired == true` | PM_REVIEW | PM alert packet; stop |
| `route.verdict == needs_pm_review` | PM_REVIEW | PM alert packet; stop |
| `route.verdict == auto_with_review` | PASS_WITH_REVIEW | answer + include review badge |
| `route.verdict == auto_answer` | PASS | answer |
| `needsScopeChoice == true` from chat response | DISCUSS | ask scope choice |
| reconcile conflict/high risk | PM_REVIEW unless read-only confirmed | PM alert or safe summary |

### 5.8 PM Review Packet format

```txt
PM REVIEW REQUIRED
Question: <question>
Project: <projectSlug>
Mission: <category/verdict>
Route: <complexity/primaryRole/escalateTo>
Risk: <reconcile.oneLine>
Evidence: <evidenceCount>
Reason: <route.reason>
Recommended next: approve read-only analysis / ask clarification / block
```

### 5.9 Blocked response format

```txt
BLOCKED
Reason: <mission/reason/policy gate>
Safe alternative:
- read-only analysis
- evidence summary
- PM can activate explicit mission if needed
```

---

## 6. Workflow 2 — Hermes Project Onboarding / Import

### 6.1 Purpose

Controlled project onboarding by folder/path, with Graphify as optional evidence graph engine.

Metadata-only import remains as fallback, but target UX is no longer manual topics JSON.

### 6.2 Flow

```txt
[Manual Trigger or Local Webhook]
  → [Validate Path / Payload]
  → [Security Preflight]
  → [Preview Project: POST /api/projects/preview-path]
  → [Graphify Status: GET /api/graphify/status]
  → [Import with Graphify: POST /api/projects/import-graphify]
  → [Verify Project List: GET /api/projects]
  → [Verify Graph Artifacts]
  → [Write Audit Event]
  → [Summary Output]
```

Fallback flow:

```txt
[Manual metadata payload]
  → [Project Import: POST /api/projects/import]
  → [Verify Project List]
  → [Write Audit Event]
```

### 6.3 Graphify import payload contract

```json
{
  "path": "D:\\App\\laragon\\www\\JS-Project\\my-monorepo",
  "slug": "my-monorepo",
  "name": "my-monorepo",
  "mode": "code-only",
  "noViz": false
}
```

### 6.4 Rules

- Path must be inside workspace root by default.
- Validate `slug` with `^[a-z0-9][a-z0-9_-]{1,63}$`.
- Graphify runs read-only as sidecar CLI.
- No source modification.
- No shared Graphify HTTP server in local phase.
- No docs/PDF/image semantic extraction by default.
- Respect `.gitignore` and require `.graphifyignore` for large/sensitive projects.
- Store Graphify output under `hermes/projects/<slug>/graphify-out/`.
- Use parameterized SQL.
- Use idempotent upsert.
- Return summary and artifact pointers only.

---

## 7. Workflow 3 — Hermes Metrics & Token Burn Monitor

### 7.1 Purpose

Use `llm_metrics` for operational observability.

### 7.2 Flow

```txt
[Schedule Trigger every 15 minutes]
  → [GET /api/health]
  → [GET /api/metrics/tokens?days=1]
  → [Threshold Switch]
       ├─ Normal
       │    → [Store Summary / Audit Event]
       └─ Alert
            → [PM Alert]
            → [Audit Event]
```

### 7.3 Metrics endpoint response target

```json
{
  "projectSlug": "my-monorepo",
  "days": 1,
  "summary": {
    "totalInput": 0,
    "totalOutput": 0,
    "totalCalls": 0,
    "avgLatency": 0,
    "byRole": {
      "planner": { "count": 0, "input": 0, "output": 0 }
    }
  },
  "safety": {
    "executorCalls": 0,
    "errors": 0,
    "timeouts": 0
  }
}
```

### 7.4 Local threshold defaults

```txt
maxDailyCalls=200
maxAvgLatencyMs=45000
maxErrorRate=0.15
executorCallsAllowed=0
maxEscalationHops=3
```

### 7.5 Alert examples

```txt
TOKEN BURN ALERT
Project: my-monorepo
Calls: 240/200
Avg latency: 51s
Top role: architect
Action: review LLM routing or lower advisor frequency
```

```txt
EXECUTOR USAGE ALERT
Executor calls detected: 1
Expected: 0
Action: inspect route and block until PM review
```

---

## 8. Workflow 4 — Hermes Risk & Audit Ledger

### 8.1 Purpose

Centralize risk/reconcile/action-gate signals.

### 8.2 Flow

```txt
[Execute Workflow Trigger or Webhook]
  → [Normalize Event]
  → [Classify Severity]
  → [POST /api/audit/events]
  → [IF severity high/critical]
       ├─ [PM Alert]
       └─ [No Alert]
```

### 8.3 Audit event contract

```json
{
  "source": "n8n|telegram|mcp|http",
  "eventType": "compose|reconcile|answer|blocked|pm_review|health|metrics|project_import",
  "projectSlug": "my-monorepo",
  "sessionToken": "optional",
  "severity": "low|medium|high|critical",
  "summary": "short one-line summary",
  "payload": {}
}
```

### 8.4 Local ledger target

MVP target:

```txt
audit/ledger.jsonl
```

If PostgreSQL audit table is added later, JSONL remains append-only fallback.

---

## 9. Workflow 5 — Hermes Security / Backup / Health Ops

### 9.1 Purpose

Local security and backup checks only. Server credentials are excluded.

### 9.2 Flow

```txt
[Daily Schedule]
  → [GET /api/health]
  → [Check Local DB / Migration State]
  → [Check Backup Folder]
  → [Check n8n Active Workflows]
  → [Check Deferred Server Reminder Status]
  → [Audit Event]
  → [Alert if local check fails]
```

### 9.3 Allowed checks now

```txt
/api/health ok
autonomousExecution=false
writeAccess=false
local DB connection reachable
workspace_sessions table exists
llm_metrics table exists
project_topic_sources table exists
risk_heuristic_logs table exists
local backup directory exists
n8n local reachable on N8N_PORT
```

### 9.4 Deferred checks

```txt
Cloudflare tunnel live URL
production DNS
TLS certificate
server SSH
CI/CD runner
S3/NAS/cloud backup target
production Telegram bot handoff
```

---

## 10. Required Endpoint Plan

Endpoint work should be additive and avoid broad composer-module changes.

### E1 — Projects

```txt
GET /api/projects
```

Returns:

```json
{
  "projects": [
    { "slug": "my-monorepo", "name": "my-monorepo", "topicCount": 10 }
  ]
}
```

### E2 — Sessions

```txt
GET /api/sessions?projectSlug=my-monorepo
```

Returns:

```json
{
  "sessions": [
    {
      "sessionToken": "redacted-or-token",
      "activeProject": "my-monorepo",
      "eventSource": "n8n",
      "expiresAt": "..."
    }
  ]
}
```

Token display should be redacted by default unless debug is explicitly true.

### E3 — Metrics

```txt
GET /api/metrics/tokens?projectSlug=my-monorepo&days=7
```

Uses:

```txt
getTokenBurnSummary(databaseUrl, projectSlug, days)
```

### E4 — Project import

Fallback metadata-only endpoint:

```txt
POST /api/projects/import
```

Graphify-backed target endpoints:

```txt
GET  /api/graphify/status
POST /api/projects/preview-path
POST /api/projects/import-graphify
POST /api/graphify/query
```

Uses:

```txt
projects
project_topic_sources
hermes/projects/<slug>/graphify-out/graph.json
hermes/projects/<slug>/graphify-out/GRAPH_REPORT.md
```

### E5 — Audit event

```txt
POST /api/audit/events
GET  /api/audit/events
```

MVP implementation options:

1. JSONL append-only file.
2. PostgreSQL table later.

### E6 — Risk logs

```txt
GET /api/risk/logs?projectSlug=&limit=50
```

Uses:

```txt
risk_heuristic_logs
```

---

## 11. n8n Data Mapping

### 11.1 Standard item fields across workflows

Every workflow should normalize to:

```json
{
  "source": "manual|chat|telegram|schedule|webhook",
  "question": "string|null",
  "projectSlug": "my-monorepo",
  "sessionToken": "string|null",
  "health": {},
  "compose": {},
  "reconcile": {},
  "answer": {},
  "audit": {}
}
```

### 11.2 Metadata sent back to user

For normal answer:

```txt
— project <projectSlug> · route <complexity> · conf <confidence>% · risk <oneLine>
```

For PM review:

```txt
— PM review required · route <complexity> · reason <route.reason>
```

For blocked:

```txt
— blocked · policy <gate> · safe alternative available
```

---

## 12. Telegram Strategy

Telegram has a double-poller risk.

Allowed local options:

### Option A — Nous Telegram is primary

```txt
Telegram → Nous gateway → MCP Hermes tools
n8n Telegram nodes disabled
```

Best default for now.

### Option B — n8n Telegram is primary

```txt
Telegram → n8n workflow → Hermes HTTP API
Nous Telegram gateway stopped
```

Requires PM decision and n8n Telegram credential selection.

### Rule

Never run both pollers with the same bot token.

Reminder:

```txt
PM-REM-HERMES-SERVER-005
```

---

## 13. Local Execution Sequence

Recommended order when PM says proceed:

```txt
1. Commit/accept audit security fixes.
2. PM confirms local DB schema test.
3. Run migration locally.
4. Add read-only endpoints: projects, sessions, metrics.
5. Add audit event endpoint.
6. Add metadata fallback project import endpoint.
7. Add Graphify status/preview/import/query endpoints.
8. Install Graphify locally via isolated `uv tool install`.
9. Smoke Graphify import on one local project.
10. Smoke endpoints with local bearer token.
11. Update bundled Control Room workflow.
12. Split into 5 workflow JSON files.
13. Update Start-n8n-Local.bat multi-import mode.
14. Smoke n8n branches: PASS, DISCUSS, PM_REVIEW, BLOCKED.
15. Register/verify reminders for server credentials.
```

---

## 14. Server/Deploy Phase Sequence (Deferred)

Do not execute now.

When PM opens deployment phase:

```txt
1. Resolve secret strategy.
2. Rotate/move any config.yaml API key into env/secret storage.
3. Enable pre-update backup/checkpoints if PM approves.
4. Create Dockerfile/reverse proxy config.
5. Add deploy skill.
6. Add CI/CD skill.
7. Configure DNS/TLS/server SSH.
8. Configure off-machine backup.
9. Run deployment dry-run.
10. Run production readiness review.
```

---

## 15. Acceptance Criteria

Control Room v2 local is accepted only if:

```txt
[x] npm run typecheck => clean
[x] npm test => green (280/280 PASS)
[x] GET /api/control-room/health => ok + autonomousExecution=false + writeAccess=false + safe=true
[x] GET /api/projects => protected; unauth smoke returns 401; DB-backed list implemented
[x] GET /api/sessions => DB-backed list implemented, token redacted by default
[x] GET /api/metrics/tokens => DB-backed totals/byRole implemented
[x] POST /api/projects/import => idempotent metadata-only upsert implemented
[ ] GET /api/graphify/status => reports installed/missing Graphify safely
[ ] POST /api/projects/preview-path => validates local path and returns stack preview
[ ] POST /api/projects/import-graphify => builds/stores Graphify artifacts for one project
[ ] POST /api/graphify/query => returns graph evidence without bypassing Hermes gates
[x] POST /api/audit/events => append-only JSONL implemented and unit-tested
[x] n8n workflow JSON files created under docs/guides/n8n/
[ ] n8n imports all workflow JSON files in a live n8n runtime
[ ] n8n PASS branch returns answer in a live runtime
[ ] n8n DISCUSS branch asks clarification in a live runtime
[ ] n8n PM_REVIEW branch creates alert packet and does not answer as final in a live runtime
[ ] n8n BLOCKED branch never calls answer endpoint in a live runtime
[x] server credential reminders remain visible in PM_DECISION_QUEUE.md
```

---

## 16. Rollback Plan

### Code rollback

```txt
git revert <control-room-v2-commit>
```

### Workflow rollback

Keep previous starter workflow:

```txt
docs/guides/hermes-n8n-local-chat.json
```

If split workflows fail, revert to bundled starter.

### DB rollback

Migration is non-destructive (`CREATE TABLE IF NOT EXISTS`). Manual table drop only with PM approval.

### n8n rollback

- Disable active workflows.
- Re-import previous JSON.
- Clear `.n8n-workflow-imported` if auto-import state must reset.

---

## 17. Open Decisions

| Decision | Status | Reminder |
|---|---|---|
| Run local migration? | needs PM confirmation | local only |
| Use Nous Telegram or n8n Telegram? | needs PM review | PM-REM-HERMES-SERVER-005 |
| Enable health schedule alerts? | local allowed after channel choice | PM alert channel |
| Store audit ledger as JSONL or PostgreSQL? | JSONL MVP recommended | future DB table optional |
| Install Graphify local sidecar? | recommended for project import pilot | `HERMES_GRAPHIFY_INTEGRATION_PLAN.md` |
| Allow docs/PDF/image semantic extraction? | no for first phase; code-only first | Graphify security gate |
| Proceed to server deploy? | deferred | PM-REM-HERMES-SERVER-001..006 |

---

## 18. Current Recommendation

Do not start with UI-only workflow changes.

Best path:

```txt
Security remediation commit
  → local migration
  → local endpoints
  → Graphify local sidecar pilot
  → Graphify-backed project import
  → bundled workflow upgrade
  → split workflows
  → local smoke
  → reminder review
  → server phase later
```

This allows progress now without requiring server/deploy credentials.
