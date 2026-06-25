# Hermes Dashboard — Svelte Monolith Migration Plan

**Status:** ACHIEVED FOR MVP — Svelte/Vite dashboard is current implementation  
**Based on:** `DASHBOARD_ROUTES_MAPPING_PLAN.md` (35 routes, 14 tabs, 5 groups)  
**Target:** React monolith → Svelte + Vite + existing `hermes-v2-server.ts`  
**Date:** 2026-06-22

---

## Executive Summary

Migrate vanilla JS dashboard (2000+ LOC, 14 tabs, 31 API routes) ke **Svelte 5 + Vite + TypeScript** monolith.

## Reconciliation 2026-06-25

Achieved evidence:

- `src/App.svelte` is the dashboard shell.
- `src/components/tabs/` contains Svelte tab components including Analytics, LlmMetrics, Health, Smoke, ControlRoom, Alerts, Bridge, Workers, Graphify, Scanners, Storage, MemoryGraph, Chat, ComposerWiring.
- `vite.config.ts`, `package.json` scripts, Svelte dependencies, and `@tanstack/svelte-query` are present.
- Shared components and utility modules exist under `src/components/shared/` and `src/lib/utils/`.

Remaining follow-ups:

- dashboard plan/status tracker maturity.
- production UI polish and final browser smoke.

**Stack:**
- Svelte 5 (runes mode: `$state`, `$derived`, `$effect`)
- Vite + TypeScript
- Tailwind CSS 4 + DaisyUI (light theme only)
- @tanstack/svelte-query (data fetching, caching, pagination)
- Zod (validation, optional)

**Why Svelte 5 + DaisyUI + Svelte Query:**
- Compile-time reactivity → bundle lebih kecil vs React
- DaisyUI: component library dengan light theme built-in, semantic classes
- Svelte Query: caching, refetch, pagination, error handling — production-grade
- Migration pain lebih rendah dari vanilla JS (DOM mutation → Svelte 5 runes lebih natural)
- Vite native support (bukan add-on)
- TypeScript first-class

**Timeline:** 4-5 hari kerja (termasuk DaisyUI + Svelte Query setup + pagination)

**Risk:** Medium. Full rewrite, tapi backend untouched. Zero data loss.

---

## Current State (Reference)

**File:** `architecture/scripts/hermes/dashboard/`
- `index.html` — 200 lines, 14 tabs, CDN deps (Chart.js, Cytoscape, Mermaid, dagre)
- `dashboard.js` — 2000+ lines vanilla JS
- `dashboard.css` — custom dark theme
- `dashboard-memory-graph.js` — Cytoscape graph logic

**API Routes:** 31 routes (28 existing + 3 memory routes yang akan diimplementasikan sebagai new feature di Svelte)
- Group A: Core Metrics (analytics, llm-metrics, health, n8n)
- Group B: Project Context (project switcher, all `?projectSlug=xxx`)
- Group C: Ops & Monitoring (control-room, alerts, storage)
- Group D: Advanced (graphify, scanners, memory, external-workers)
- Group E: Chat & Feedback (feedback, n8n webhook)

**Note on memory routes:** `/api/memory/stats`, `/api/memory/analytics`, `/api/memory/graph` **sudah ada di server** (`lib/memory.js`) tapi **tidak diintegrasikan** di dashboard.js saat ini. Tab "Memory Graph" ada di HTML tapi handler-nya kosong. Migration plan akan implement fitur ini dari scratch di Svelte (bukan porting dari vanilla JS yang incomplete).

---

## Target Architecture

```
hermes/
├── src/                              # Vite + Svelte app
│   ├── lib/
│   │   ├── api.ts                    # Fetch wrapper + auth + projectSlug injection
│   │   ├── stores.ts                 # Svelte stores (project, token, activeTab, autoRefresh)
│   │   ├── types.ts                  # TypeScript interfaces untuk 35 API responses
│   │   └── utils.ts                  # formatters, escapeHtml, etc.
│   ├── components/
│   │   ├── tabs/
│   │   │   ├── Analytics.svelte
│   │   │   ├── LlmMetrics.svelte
│   │   │   ├── Health.svelte
│   │   │   ├── Smoke.svelte
│   │   │   ├── ControlRoom.svelte
│   │   │   ├── Alerts.svelte
│   │   │   ├── Bridge.svelte
│   │   │   ├── Workers.svelte
│   │   │   ├── Graphify.svelte
│   │   │   ├── Scanners.svelte
│   │   │   ├── Storage.svelte
│   │   │   ├── MemoryGraph.svelte
│   │   │   └── Chat.svelte
│   │   ├── shared/
│   │   │   ├── KpiCard.svelte
│   │   │   ├── BarRow.svelte
│   │   │   ├── StatusBadge.svelte
│   │   │   ├── ProjectSwitcher.svelte
│   │   │   └── Toast.svelte
│   │   └── App.svelte                  # Tab switcher + layout
│   ├── App.svelte
│   └── main.ts
├── architecture/scripts/hermes/
│   ├── hermes-v2-server.ts           # UNCHANGED — API backend
│   └── lib/                          # UNCHANGED — backend logic
├── public/                           # Static assets (favicon, etc.)
├── package.json                      # Add: svelte, @sveltejs/vite-plugin-svelte, concurrently
├── vite.config.ts                    # Proxy /api/* → localhost:8731
├── svelte.config.js
├── tsconfig.json
└── index.html                        # Vite entry (replaces old dashboard/index.html)
```

---

## Migration Phases

### Phase 0 — Setup (2-3 jam)
- [ ] `npm create vite@latest hermes-dashboard -- --template svelte-ts`
- [ ] Move ke `src/` di repo hermes
- [ ] Install deps: `svelte`, `@sveltejs/vite-plugin-svelte`, `concurrently`, `chart.js`, `cytoscape`, `cytoscape-dagre`, `mermaid`, `dagre`, `cose-base`, `layout-base`, `cytoscape-cose-bilkent`
- [ ] `vite.config.ts`:
  ```ts
  server: {
    proxy: {
      '/api': 'http://localhost:8731',
      '/dashboard': 'http://localhost:8731'
    }
  }
  ```
- [ ] Scripts di `package.json`:
  ```json
  "dev": "concurrently \"npm run hermes:v2:server\" \"vite\"",
  "build": "vite build",
  "preview": "vite preview"
  ```
- [ ] Verify `npm run dev` → Vite (5173) + hermes:v2 (8731) jalan bareng

### Phase 1 — Foundation (4-6 jam)
- [ ] TypeScript interfaces untuk 35 API responses (copy dari `DASHBOARD_ROUTES_MAPPING_PLAN.md`)
  - `src/lib/types.ts` → `AnalyticsResponse`, `LlmMetricsResponse`, `HealthResponse`, dll.
- [ ] API client wrapper (`src/lib/api.ts`):
  ```ts
  export async function fetchWithAuth<T>(url: string, options?: RequestInit): Promise<T>
  export function withProjectSlug(url: string, slug: string): string
  export function getToken(): string
  ```
- [ ] Svelte stores (`src/lib/stores.ts`):
  ```ts
  export const activeProject = writable<string>('my-monorepo')
  export const token = writable<string>('')
  export const activeTab = writable<string>('analytics')
  export const autoRefresh = writable<boolean>(false)
  ```
- [ ] Shared components (`src/components/shared/`):
  - `KpiCard.svelte`, `BarRow.svelte`, `StatusBadge.svelte`, `ProjectSwitcher.svelte`, `Toast.svelte`
- [ ] Layout skeleton (`src/App.svelte`):
  - Topbar (brand, project switcher, refresh, key, export, auto-refresh toggle)
  - Tab navigation (14 tabs)
  - Main content area (conditional render per tab)

### Phase 2 — Core Tabs (8-12 jam)
Migrate 4 tabs dengan highest traffic (Group A + Group B):

- [ ] **Analytics.svelte** → `GET /api/analytics?projectSlug=xxx`
  - KPI cards, bar charts, doughnut charts (Chart.js), top reused table
  - Integration: `onMount()` init Chart.js, `onDestroy()` cleanup
- [ ] **LlmMetrics.svelte** → `GET /api/llm-metrics?projectSlug=xxx`
  - Role table, recent calls table
- [ ] **Health.svelte** → `GET /api/health`, `/api/n8n/status`, `/api/governance/gates`
  - Status cards, gates table, n8n workflows widget
- [ ] **ProjectSwitcher.svelte** → `GET /api/project`
  - Update `activeProject` store → auto-refetch semua queries dengan `projectSlug`

**Pattern:** Tiap tab = 1 Svelte component + 1 custom fetch function di `api.ts`

### Phase 3 — Ops Tabs (6-8 jam)
- [ ] **Smoke.svelte** → `GET /api/smoke/summary?projectSlug=xxx`
- [ ] **ControlRoom.svelte** → 7 routes (health, projects, sessions, tokens, audit, risk, learning-loop)
- [ ] **Alerts.svelte** → `GET /api/alerts`, `POST /api/alerts/:id/acknowledge`, bulk ack
  - Filters (status, severity), badge, list, acknowledge actions
- [ ] **Bridge.svelte** → `GET /api/sessions`
- [ ] **Storage.svelte** → `GET /api/storage/summary`

### Phase 4 — Advanced Tabs (10-12 jam)
- [ ] **Workers.svelte** → `GET /api/external-workers/status`, `POST /api/external-workers/preview`
  - Runtime status, composer lineup, 9router models, lane badges
- [ ] **Graphify.svelte** → 7 routes (status, tree, report, query, build, import, import-path)
  - Status, tree viewer, report download, query form, build/import actions
- [ ] **Scanners.svelte** → `GET /api/scanners`, `GET /api/scanners?id=xxx`
  - Report list, detail findings
- [ ] **MemoryGraph.svelte** → `GET /api/memory/stats`, `/api/memory/analytics`, `/api/memory/graph`
  - **NEW FEATURE (bukan porting):** Cytoscape integration dari scratch
  - `onMount()`: fetch data → init cytoscape dengan nodes/edges dari API
  - `onDestroy()`: cleanup instance
  - Layout: dagre atau cose-bilkent
  - **Effort tambahan:** 2 jam (fetch + render + styling) — bukan 1 hari penuh karena pola sudah jelas dari Graphify tab

### Phase 5 — Chat Tab (4-6 jam)
- [ ] **Chat.svelte** → `GET /api/project`, `POST /api/feedback`, n8n webhook
  - Project selector, backend selector (n8n vs hermes-v2), chat messages, session management
  - Event source / fetch untuk real-time chat

### Phase 6 — Polish & Testing (4-6 jam)
- [ ] Migrate CSS: `dashboard.css` → `src/app.css` (Tailwind optional atau keep custom)
- [ ] Dark theme consistency (existing vars: `--bg`, `--fg`, `--accent`, dll.)
- [ ] Auto-refresh logic: `useEffect` equivalent via Svelte `setInterval` + store subscription
- [ ] Offline prefetch: bridge sessions, storage, audit events
- [ ] Error handling: per-tab error boundaries (Svelte error boundary pattern)
- [ ] Loading states: skeleton per tab
- [ ] Manual testing: 14 tabs, project switch, auto-refresh, token reset, export JSON
- [ ] Build verification: `npm run build` → production bundle

### Phase 7 — Cutover (1-2 jam)
- [ ] Update `hermes-v2-server.ts` serve `dist/` (production build) instead of `dashboard/`
- [ ] Atau deploy Vite build ke CDN / static hosting
- [ ] Deprecate old `architecture/scripts/hermes/dashboard/` folder (archive atau delete)
- [ ] Update docs: `README.md`, `ACTIVE_STATE.md`

---

## Svelte-Specific Implementation Notes

### API Client Pattern
```ts
// src/lib/api.ts
import { get } from 'svelte/store'
import { token, activeProject } from './stores'

export async function fetchWithAuth<T>(url: string, options: RequestInit = {}): Promise<T> {
  const t = get(token)
  const headers = {
    'Authorization': `Bearer ${t}`,
    'Content-Type': 'application/json',
    ...options.headers
  }
  const res = await fetch(url, { ...options, headers })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  return res.json()
}

export function withProjectSlug(url: string, slug?: string): string {
  const s = slug || get(activeProject)
  return url + (url.includes('?') ? '&' : '?') + `projectSlug=${encodeURIComponent(s)}`
}
```

### Tab Component Pattern
```svelte
<!-- src/components/tabs/Analytics.svelte -->
<script lang="ts">
  import { onMount, onDestroy } from 'svelte'
  import { fetchWithAuth, withProjectSlug } from '$lib/api'
  import type { AnalyticsResponse } from '$lib/types'
  import { activeProject } from '$lib/stores'

  let data: AnalyticsResponse | null = null
  let charts: Chart[] = []

  async function load() {
    data = await fetchWithAuth(withProjectSlug('/api/analytics'))
    renderCharts()
  }

  function renderCharts() {
    // Chart.js init
  }

  onMount(() => {
    load()
    // Subscribe to project changes
    const unsub = activeProject.subscribe(() => load())
    return unsub
  })

  onDestroy(() => {
    charts.forEach(c => c.destroy())
  })
</script>

<div class="panel">
  <!-- KPI cards, charts, tables -->
</div>
```

### Store Subscription untuk Project Switch
```ts
// src/lib/stores.ts
import { writable, derived } from 'svelte/store'

export const activeProject = writable<string>(
  localStorage.getItem('hermesActiveProject') || 'my-monorepo'
)

activeProject.subscribe((slug) => {
  localStorage.setItem('hermesActiveProject', slug)
})
```

### Chart.js Integration
```svelte
<script lang="ts">
  import { onMount, onDestroy } from 'svelte'
  import Chart from 'chart.js/auto'

  let canvas: HTMLCanvasElement
  let chart: Chart | null = null

  onMount(() => {
    chart = new Chart(canvas, { type: 'doughnut', data: {...}, options: {...} })
  })

  onDestroy(() => {
    chart?.destroy()
  })
</script>

<canvas bind:this={canvas}></canvas>
```

### Cytoscape Integration (Memory Graph)
```svelte
<script lang="ts">
  import { onMount, onDestroy } from 'svelte'
  import cytoscape from 'cytoscape'
  import type { Core } from 'cytoscape'

  let container: HTMLDivElement
  let cy: Core | null = null

  onMount(() => {
    cy = cytoscape({
      container,
      elements: [...],
      style: [...],
      layout: { name: 'dagre' }
    })
  })

  onDestroy(() => {
    cy?.destroy()
  })
</script>

<div bind:this={container} class="cytoscape-container"></div>
```

---

## Bundle & Performance

**Expected bundle size:**
- Svelte runtime: ~10KB gzipped
- Chart.js: ~60KB
- Cytoscape + plugins: ~150KB
- Custom code: ~100KB
- **Total:** ~320KB gzipped (vs React monolith ~500KB+)

**Load time:** Lebih cepat dari React karena compile-time optimization.

---

## Rollback Plan

Jika Svelte migration gagal atau terlalu lambat:
1. Revert ke `git checkout main` (vanilla dashboard)
2. Deploy old `architecture/scripts/hermes/dashboard/` via `hermes-v2-server.ts`
3. Zero data loss — backend unchanged

---

## Success Criteria

- [ ] `npm run dev` → Vite (5173) + hermes:v2 (8731) jalan
- [ ] Semua 14 tabs render dengan data real
- [ ] Project switcher update semua queries
- [ ] Auto-refresh, token reset, export JSON berfungsi
- [ ] Chart.js + Cytoscape render tanpa memory leak
- [ ] Chat real-time jalan (n8n + hermes-v2 backend)
- [ ] `npm run build` sukses, bundle < 400KB gzipped
- [ ] Manual testing: 14 tabs, 3 projects, error states, offline mode

---

## Open Questions

- [ ] Pakai Tailwind CSS via CDN atau keep custom CSS?
- [ ] Error boundary pattern: Svelte error boundary atau try/catch per fetch?
- [ ] Loading skeleton: reuse existing atau buat baru?
- [ ] Dark theme: migrate existing CSS vars atau refactor ke Tailwind dark mode?

---

**Next step after approval:** Phase 0 setup + Phase 1 foundation. Total effort: 3-4 hari kerja.
