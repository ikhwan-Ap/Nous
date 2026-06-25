# Hermes Dashboard — API Routes Mapping (Pre-React Migration)

**Status:** ACHIEVED AS REFERENCE — mapping used by Svelte dashboard migration  
**Purpose:** Inventory semua endpoint yang dipanggil dashboard sebelum migrasi React monolith  
**Date:** 2026-06-22

---

## Executive Summary

Dashboard vanilla JS memanggil **~35 unique API routes** tersebar di 14 tabs.  
Mapping ini jadi acuan saat migrasi ke React: tiap tab = 1 route group, bisa di-convert ke React Query hooks atau SWR.

## Reconciliation 2026-06-25

This document is now a reference artifact. The dashboard is implemented in Svelte/Vite, not React. Route groups are represented by Svelte tab components and server endpoints.

Achieved evidence:

- Svelte tab structure exists under `src/components/tabs/`.
- `Scanners` tab calls `/api/scanners`.
- `Smoke` tab calls `/api/smoke/checklist/v2` and mutation endpoints.
- Graphify, external worker, advisor job, and dashboard plan endpoints exist in `hermes-v2-server.ts`.

**Risk:** Zero — ini hanya dokumentasi, tidak ubah kode.

---

## Route Mapping per Tab

### 1. Analytics Tab
**Trigger:** `refresh()` main loop + tab switch  
**Routes:**
- `GET /api/analytics?projectSlug=xxx` → `renderAnalytics()`
  - Response: `{ analytics: { totals, coverageByTopic, confidenceBuckets, sourceMix, trustLabelMix, riskMix, topReused, reuse, llmGeneralRatio, challenges, generatedAt } }`

**Auth:** Bearer token required

---

### 2. LLM Metrics Tab
**Trigger:** `refresh()` main loop + tab switch  
**Routes:**
- `GET /api/llm-metrics?projectSlug=xxx` → `renderLlm()`
  - Response: `{ total, byStatus, byRole, escalationHopsAvg, recent[], generatedAt }`

**Auth:** Bearer token required

---

### 3. Health Tab
**Trigger:** `refresh()` main loop + tab switch  
**Routes:**
- `GET /api/health` → `renderHealth()`
  - Response: `{ status, runtime, mode, autonomousExecution, llm, assistantLayers[], note }`
- `GET /api/n8n/status` → `refreshN8nStatus()` → `renderN8nStatus()`
  - Response: `{ n8nOnline, apiKeyConfigured, totalWorkflows, activeWorkflows, inactiveWorkflows, missingWorkflows[], workflows[], checkedAt, workflowsError? }`
- `GET /api/governance/gates?projectSlug=xxx` → async fetch di `renderHealth()`
  - Response: `{ global[], projectSlug, project[] }`

**Auth:** Bearer token required (kecuali `/api/n8n/status` optional)

---

### 4. Smoke Tab
**Trigger:** Tab switch → `loadSmoke()`  
**Routes:**
- `GET /api/smoke/summary?projectSlug=xxx` → `renderSmoke()`
  - Response: `{ runtimeProbe, judge, checklist, ... }`

**Auth:** Bearer token required

---

### 5. Control Room Tab
**Trigger:** Tab switch → `loadControlRoom()` + `refresh()`  
**Routes:**
- `GET /api/control-room/health` → `renderControl()`
- `GET /api/projects` → list projects
- `GET /api/sessions?projectSlug=xxx`
- `GET /api/metrics/tokens?projectSlug=xxx&days=1`
- `GET /api/audit/events?projectSlug=xxx&limit=50`
- `GET /api/risk/logs?projectSlug=xxx&limit=50`
- `GET /api/control-room/learning-loop?projectSlug=xxx`

**Auth:** Bearer token required

---

### 6. Alerts Tab
**Trigger:** Tab switch → `loadAlerts()` + `refreshAlertBadge()` every refresh  
**Routes:**
- `GET /api/alerts?status=open&limit=200&projectSlug=xxx` → badge + list
- `GET /api/alerts?status=...&severity=...&projectSlug=xxx` → filtered list
- `POST /api/alerts/:id/acknowledge` → ack single
- `POST /api/alerts/acknowledge-all?status=open&projectSlug=xxx` → bulk ack

**Auth:** Bearer token required

---

### 7. Bridge Tab (Nous⇄Hermes)
**Trigger:** Tab switch → `loadBridge()` + pre-fetch di `refresh()`  
**Routes:**
- `GET /api/sessions?projectSlug=xxx` → pre-fetched for offline
- `GET /api/projects?projectSlug=xxx` (implicit via project switcher)

**Auth:** Bearer token required

---

### 8. Workers Tab (External Workers)
**Trigger:** Tab switch → `loadWorkers()` + `refresh()`  
**Routes:**
- `GET /api/external-workers/status` → runtime status, composer lineup, 9router models
- `POST /api/external-workers/preview` → preview batch plan (body: `{ role, lane, maxBatches }`)

**Auth:** Bearer token required

---

### 9. Graphify Tab
**Trigger:** Tab switch → `loadGraphifyOverview()`  
**Routes:**
- `GET /api/graphify/status?projectSlug=xxx`
- `GET /api/graphify/tree?projectSlug=xxx` → new window
- `GET /api/graphify/report?projectSlug=xxx` → download
- `POST /api/graphify/query` → body: `{ slug, query }`
- `POST /api/projects/build-graphify` → body: `{ slug }`
- `POST /api/projects/import` → body: `{ slug, data }`
- `POST /api/projects/import-path` → body: `{ slug, path }`

**Auth:** Bearer token required

---

### 10. Scanners Tab
**Trigger:** Tab switch → `loadScanners()`  
**Routes:**
- `GET /api/scanners?projectSlug=xxx` → list reports
- `GET /api/scanners?projectSlug=xxx&id=xxx&limit=200` → detail findings

**Auth:** Bearer token required

---

### 11. DB Storage Tab
**Trigger:** Tab switch → `loadStorage()` + `refresh()`  
**Routes:**
- `GET /api/storage/summary?projectSlug=xxx`

**Auth:** Bearer token required

---

### 12. Memory Graph Tab
**Trigger:** Tab switch → `loadMemoryGraph()`  
**Routes:**
- `GET /api/memory/stats?projectSlug=xxx`
- `GET /api/memory/analytics?projectSlug=xxx`
- `GET /api/memory/graph?projectSlug=xxx`

**Auth:** Bearer token required

---

### 13. Chat Tab
**Trigger:** Tab switch → `loadProjectsForChat()` + send message  
**Routes:**
- `GET /api/project` → load project switcher
- `POST /api/feedback` → body: `{ projectSlug, sessionId, question, answer, feedback }`

**Auth:** Bearer token required (untuk `/api/feedback`)

**n8n webhook (external):**
- `POST ${n8nUrl()}` → body: `{ sessionId, question, projectSlug }`
  - Response: `{ sessionId, answer }`

---

### 14. Shared / Global Routes
**Trigger:** Bootstrap, project switcher, token reset  
**Routes:**
- `GET /api/project` → list known projects + active
- `GET /api/health` → used in offline prefetch

**Auth:** Bearer token required

---

## Route Groups untuk React Migration

### Group A — Core Metrics (high frequency, auto-refresh)
- `/api/analytics`
- `/api/llm-metrics`
- `/api/health`
- `/api/n8n/status`

### Group B — Project Context (project switcher)
- `/api/project`
- All routes with `?projectSlug=xxx`

### Group C — Ops & Monitoring
- `/api/control-room/*`
- `/api/alerts/*`
- `/api/storage/summary`

### Group D — Advanced Features (lazy load)
- `/api/graphify/*`
- `/api/scanners/*`
- `/api/memory/*`
- `/api/external-workers/*`

### Group E — Chat & Feedback
- `/api/feedback`
- n8n webhook (external)

---

## Migration Notes untuk React

**Recommended pattern:**
1. Tiap route group → 1 custom hook (`useAnalytics`, `useAlerts`, `useGraphify`)
2. Pakai React Query atau SWR untuk caching, refetch, stale-while-revalidate
3. Project slug dari context (`useProject()`) → auto-inject ke semua query keys
4. Auth header (Bearer token) dari context atau localStorage hook
5. Error boundary per tab untuk isolate fetch failures

**State migration:**
- `lastData`, `lastLlm`, `lastHealth`, ... → React Query cache
- `activeTab` → React Router atau state + conditional render
- `projectsList`, `currentProject()` → React context + localStorage sync
- `autoTimer` → `useEffect` cleanup

**Zero breaking change:** Backend routes tetap sama. Hanya frontend fetch pattern yang berubah.

---

## Checklist Sebelum Migrasi

- [ ] Verify semua 35 routes masih aktif di `hermes-v2-server.ts`
- [ ] Document response shapes (TypeScript interfaces)
- [ ] Identify routes yang perlu query params vs body
- [ ] Map auth requirements (token vs optional)
- [ ] Identify external webhooks (n8n) vs internal API
- [ ] Plan error handling strategy per group

---

**Next step:** Setelah plan disetujui, buat TypeScript interfaces untuk tiap response shape, lalu mulai setup Vite + React monolith.
