# Hermes v2 Tier 2 — Runtime Flow Test Plan (manual browser)

Status: REFERENCE TEST PLAN — feature evidence mostly implemented; manual browser pass still required when preparing release.

**Build under test:** `feat/hybrid-nous-bridge` @ `7b162ed`
**Server:** `npm run hermes:v2:server` → http://127.0.0.1:8731/dashboard/
**Token:** `HERMES_V2_API_TOKEN` di `.env` (dashboard prompts on first load).

> Prinsip user: "anak SD juga bisa, yang penting jalan, harus cek flow."
> Yang dites = klik beneran + lihat angka beneran muncul. Bukan tsc.

---

## Pre-flight (10 detik)

1. Server hidup di port 8731 — `netstat -ano | grep 8731` harus listening.
2. Buka http://127.0.0.1:8731/dashboard/ di Chrome/Edge.
3. Masukkan token di prompt kalau muncul.

---

## Flow A — Scanner tab (FITUR BARU, paling penting)

### A1. Tab Scanners muncul

- **Lihat:** baris tab paling atas, ada **"Scanners"** sebelah "Graphify"
- **Lulus jika:** tab terlihat, label "Scanners", optional badge merah angka kalau ada critical+high
- **Gagal jika:** tab gak ada / posisinya aneh / label kosong

### A2. Switch project → my-monorepo

- **Aksi:** project picker (top-bar) → pilih `my-monorepo`
- **Lihat:** active project berubah, grid Graphify auto-update dgn nodes 38854

### A3. Klik tab "Scanners"

- **Lihat 6 KPI card di atas:**
  - Scanner reports: **12**
  - Critical: **20** (warna merah)
  - High: **0**
  - Medium: **133** (warna kuning)
  - Low / info: **319+**
  - All findings: total
- **Lihat grid card di bawah:** ~12 card scanner, urut dari severity tertinggi
  - Card #1: `role-contract-scanner-report` — badge merah "20 critical"
  - Card #2: `rbac-event-gate-report` — badge kuning "133 medium"
  - Setiap card tampil: nama, shape (`route-violations` / `flat-findings`), umur (`stale (XXh)`), counts C/H/M/L/I

### A4. Klik card "role-contract-scanner-report"

- **Lihat panel detail muncul di bawah grid:**
  - Header: nama scanner + counter "200 / 97 findings (truncated)"
  - Tabel 4 kolom: **Severity | Where | Issue | Message**
  - Row pertama harus: critical / `/billing/checkout` / `ROUTE_KIND_MISMATCH` / `owner memanggil /v1/add-ons (kind=platform)...`
  - Severity warna: critical = merah terang, low = abu-abu
- **Test interaktif:** klik card lain (mis. `rbac-event-gate-report`) → panel detail re-render dgn findings beda

### A5. Switch project → festivia

- **Aksi:** project picker → festivia
- **Klik tab Scanners**
- **Lihat:** KPI semua 0, grid empty-state: "Belum ada scanner report di `festivia/scripts/reports/`. Jalankan scanner lokal lebih dulu..."
- **Lulus jika:** tidak bocor data dari my-monorepo, empty-state bener

### A6. Switch project → _hermes (framework sendiri)

- Sama seperti A5, harus 0 reports + empty-state.

---

## Flow B — Graphify freshness badge (FITUR BARU)

### B1. Project my-monorepo

- **Tab Graphify**, lihat status card
- **Field baru muncul:** `freshness: stale`, `ageHours: 234h` (~9.7 hari)
- **Build umur:** > 7 hari, badge harus warna kuning/merah

### B2. Project festivia

- Tab Graphify
- **Field:** `freshness: fresh`, `ageHours: 12.7h`
- Badge hijau

### B3. Project _hermes

- Tab Graphify
- **Field:** `freshness: missing`
- Tidak ada nodes/edges (correct, belum di-build di project ini)

---

## Flow C — Sanity check fitur lama gak rusak

### C1. Tab Alerts → klik

- Halaman load tanpa error console
- Daftar alert ada (atau empty-state, sama-sama OK)

### C2. Tab Graphify → klik tree button

- Tree HTML preview muncul untuk my-monorepo / festivia (yang sudah ke-build)

### C3. Tab Chat → kirim 1 pesan

- Pesan terkirim, response muncul
- **Lulus jika:** chat masih jalan, gak ada error 500/CORS

### C4. Tab Storage / Memory Graph

- Tab switching mulus, panel render

---

## Yang HARUS dilaporkan kalau ada bug

- Screenshot tab Scanners + console DevTools
- HTTP status code yang gagal (Network tab F12)
- Error message di card scanner kalau load gagal

## Yang BUKAN bug (by design)

- Tab Scanners di project tanpa `scripts/reports/` → empty-state ✓
- "200 / 97 findings (truncated)" → karena limit=200 di endpoint, tampilan filter hanya 97 critical ✓
- Card scanner shape "unknown" → file JSON gak punya `findings[]` atau `results[]`, dibiarkan dgn counts 0 (bukan crash) ✓
- Graphify freshness "stale" untuk my-monorepo → memang umur graph 234h, sinyal kerja ✓
- CRLF warning saat git commit di Windows → normal ✓
