@echo off
setlocal EnableExtensions EnableDelayedExpansion

set "HTTP_PORT=8731"
set "N8N_PORT=5678"

echo ================================================
echo   Stop Hermes Neus One Door
echo   Hentikan: Nous gateway, Hermes v2 HTTP, n8n
echo ================================================
echo.

echo Menghentikan Hermes v2 HTTP server (tsx hermes-v2-server.ts)...
powershell -NoProfile -ExecutionPolicy Bypass -Command "Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -match 'hermes-v2-server\.ts' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }" >nul 2>&1

echo Menghentikan MCP governance server (hermes-mcp-server.ts)...
powershell -NoProfile -ExecutionPolicy Bypass -Command "Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -match 'hermes-mcp-server\.ts' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }" >nul 2>&1

echo Menghentikan legacy TS Telegram assistant (jika ada)...
powershell -NoProfile -ExecutionPolicy Bypass -Command "Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -match 'telegram-assistant\.ts' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }" >nul 2>&1

echo Menghentikan Nous gateway...
where hermes >nul 2>&1
if not errorlevel 1 (
    hermes gateway stop >nul 2>&1
) else (
    if exist "%LOCALAPPDATA%\hermes\hermes-agent\venv\Scripts\hermes.exe" (
        "%LOCALAPPDATA%\hermes\hermes-agent\venv\Scripts\hermes.exe" gateway stop >nul 2>&1
    )
)

echo Menghentikan proses yang listen di port %HTTP_PORT% (Hermes)...
powershell -NoProfile -ExecutionPolicy Bypass -Command "Get-NetTCPConnection -LocalPort %HTTP_PORT% -State Listen -ErrorAction SilentlyContinue | Select-Object -ExpandProperty OwningProcess -Unique | ForEach-Object { Stop-Process -Id $_ -Force -ErrorAction SilentlyContinue }" >nul 2>&1

echo Menghentikan n8n (port %N8N_PORT%)...
powershell -NoProfile -ExecutionPolicy Bypass -Command "Get-NetTCPConnection -LocalPort %N8N_PORT% -State Listen -ErrorAction SilentlyContinue | Select-Object -ExpandProperty OwningProcess -Unique | ForEach-Object { Stop-Process -Id $_ -Force -ErrorAction SilentlyContinue }" >nul 2>&1

echo.
echo Selesai. Cek sisa proses (harus kosong):
powershell -NoProfile -ExecutionPolicy Bypass -Command "$p8731 = (Get-NetTCPConnection -LocalPort %HTTP_PORT% -State Listen -ErrorAction SilentlyContinue | Measure-Object).Count; $p5678 = (Get-NetTCPConnection -LocalPort %N8N_PORT% -State Listen -ErrorAction SilentlyContinue | Measure-Object).Count; Write-Host ('  Hermes :%HTTP_PORT% listeners = ' + $p8731); Write-Host ('  n8n    :%N8N_PORT% listeners = ' + $p5678)"
echo.
pause
