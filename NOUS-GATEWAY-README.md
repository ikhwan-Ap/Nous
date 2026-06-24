# Hermes Nous Gateway - Quick Start

## Satu Pintu (RECOMMENDED)

### `Start-Hermes-Neus.bat`
Klik 2x untuk menjalankan SEMUA sekaligus:
- Hermes v2 HTTP server (`:8731`) untuk n8n / Open WebUI
- Nous Telegram gateway (MCP `hermes-governance` di-spawn otomatis)
- Stop dulu TS Telegram assistant lama (anti konflik bot token)

Aman: auto-start ≠ auto-execute. `executor` BLOCKED (P-003),
`HERMES_AUTONOMOUS_ENABLED=false`. PM tetap gate akhir.

### `Stop-Hermes-Neus.bat`
Klik 2x untuk menghentikan rapi: Hermes HTTP, MCP, Nous gateway, dan n8n.

### `Start-n8n-Local.bat`
Klik 2x untuk start n8n lokal (`http://localhost:5678`).
- Baca `HERMES_V2_API_TOKEN` dari `.env`
- Auto-import workflow `Hermes v2 - Local Control Room` (sekali)
- Diagnostics/templates/version-notif dimatikan (quiet & offline-friendly)
- Toggle ada di `.env` bagian "8b. n8n Local Runtime Toggles"

Workflow: `docs/guides/hermes-n8n-local-chat.json`
(Manual + Chat + Telegram opsional + Health schedule + Compose + Reconcile + Answer)

## File Helper

### 1. `Start-Hermes-Gateway.bat`
Klik 2x untuk jalankan Hermes Nous gateway (tidak perlu ketik path panjang).

### 2. `Setup-Hermes-PATH.bat`
Klik 2x untuk tambahkan `hermes` ke PATH Windows (sekali saja).
Setelah di-run, tutup dan buka PowerShell baru, lalu ketik:
```
hermes --version
```

### 3. `run-nous-gateway.bat`
Alternatif command-line untuk jalankan gateway.

## NPM Scripts (dari project hermes)

```bash
# Setup PATH environment
npm run nous:setup-path

# Setup Telegram gateway
npm run nous:setup

# Start gateway
npm run nous:gateway
```

## Langkah Setup Telegram Gateway

1. **Setup PATH** (sekali saja):
   - Klik 2x `Setup-Hermes-PATH.bat`
   - Tutup semua PowerShell, buka baru
   - Test: `hermes --version`

2. **Setup Telegram**:
   ```bash
   hermes gateway setup
   ```
   - Pilih platform: Telegram
   - Masukkan bot token Anda
   - Pilih working directory: `D:\App\laragon\www\JS-Project\hermes`

3. **Start Gateway**:
   ```bash
   hermes gateway start
   ```
   Atau klik 2x: `Start-Hermes-Gateway.bat`

## Note Penting

- **Hanya 1 bot token aktif**: Stop `npm run assistant` (TS) sebelum jalankan Nous gateway
- **MCP bridge sudah config**: 15 tools governance terdaftar di Nous
- **Config file**: `%LOCALAPPDATA%\hermes\config.yaml`

## Kalau Error

Kalau `hermes` gak ditemukan, jalankan dulu `Setup-Hermes-PATH.bat` atau:
```bash
npm run nous:setup-path
```
Lalu restart PowerShell.
