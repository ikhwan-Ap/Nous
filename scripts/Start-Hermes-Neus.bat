@echo off
setlocal EnableExtensions EnableDelayedExpansion

set "HERMES_ROOT=%~dp0"
if "%HERMES_ROOT:~-1%"=="\" set "HERMES_ROOT=%HERMES_ROOT:~0,-1%"
set "ENV_FILE=%HERMES_ROOT%\.env"
set "HERMES_EXE=%LOCALAPPDATA%\hermes\hermes-agent\venv\Scripts\hermes.exe"
set "HTTP_PORT=8731"

echo ================================================
echo   Hermes Neus One Door
echo   Telegram: Nous gateway + MCP hermes-governance
echo   n8n     : Hermes v2 HTTP server /v1
echo ================================================
echo.

if not exist "%HERMES_ROOT%\package.json" (
    echo ERROR: package.json tidak ditemukan di %HERMES_ROOT%
    pause
    exit /b 1
)

if not exist "%ENV_FILE%" (
    echo ERROR: .env tidak ditemukan di %ENV_FILE%
    pause
    exit /b 1
)

for /f "usebackq eol=# tokens=1,* delims==" %%A in ("%ENV_FILE%") do (
    if not "%%A"=="" set "%%A=%%B"
)
set "HERMES_V2_BASE_URL=http://127.0.0.1:%HTTP_PORT%"
if "%HERMES_PROJECT_SLUG%"=="" set "HERMES_PROJECT_SLUG=my-monorepo"

where node.exe >nul 2>&1
if errorlevel 1 (
    echo ERROR: node.exe tidak ditemukan di PATH.
    pause
    exit /b 1
)

where npm.cmd >nul 2>&1
if errorlevel 1 (
    echo ERROR: npm.cmd tidak ditemukan di PATH.
    pause
    exit /b 1
)

where npx.cmd >nul 2>&1
if errorlevel 1 (
    echo ERROR: npx.cmd tidak ditemukan di PATH.
    pause
    exit /b 1
)

if not exist "%HERMES_EXE%" (
    where hermes >nul 2>&1
    if errorlevel 1 (
        echo ERROR: hermes.exe tidak ditemukan.
        echo Jalankan Setup-Hermes-PATH.bat atau hermes gateway setup dulu.
        pause
        exit /b 1
    ) else (
        set "HERMES_CMD=hermes"
    )
) else (
    set "HERMES_CMD=%HERMES_EXE%"
)

set "MISSING_ENV="
findstr /b /c:"HERMES_V2_API_TOKEN=" "%ENV_FILE%" >nul || set "MISSING_ENV=!MISSING_ENV! HERMES_V2_API_TOKEN"
findstr /b /c:"HERMES_DATABASE_URL=" "%ENV_FILE%" >nul || set "MISSING_ENV=!MISSING_ENV! HERMES_DATABASE_URL"
findstr /b /c:"HERMES_9ROUTER_LOCAL_KEY=" "%ENV_FILE%" >nul || findstr /b /c:"HERMES_9ROUTER_CLOUD_KEY=" "%ENV_FILE%" >nul || set "MISSING_ENV=!MISSING_ENV! HERMES_9ROUTER_KEY"

if not "!MISSING_ENV!"=="" (
    echo WARNING: Env berikut belum ditemukan:!MISSING_ENV!
    echo Server/gateway mungkin tetap jalan, tapi fitur terkait bisa gagal.
    echo.
)

echo Menghentikan legacy TS Telegram assistant jika sedang jalan...
powershell -NoProfile -ExecutionPolicy Bypass -Command "Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -match 'telegram-assistant\.ts' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }" >nul 2>&1

echo Mengecek port HTTP %HTTP_PORT%...
powershell -NoProfile -ExecutionPolicy Bypass -Command "if (Get-NetTCPConnection -LocalPort %HTTP_PORT% -State Listen -ErrorAction SilentlyContinue) { exit 0 } else { exit 1 }" >nul 2>&1
if errorlevel 1 (
    echo Start Hermes v2 HTTP server untuk n8n di http://localhost:%HTTP_PORT%/v1
    start "Hermes v2 HTTP Server" cmd /k "cd /d "%HERMES_ROOT%" && npm.cmd run hermes:v2:server"
    timeout /t 5 /nobreak >nul
) else (
    echo Port %HTTP_PORT% sudah listen. HTTP server dianggap sudah jalan.
)

echo.
echo Endpoint n8n/OpenAI-compatible:
echo   Base URL: http://localhost:%HTTP_PORT%/v1
echo   Model   : hermes-v2
echo   Auth    : Bearer HERMES_V2_API_TOKEN dari .env
echo.
echo Start Nous Telegram gateway. MCP hermes-governance akan di-spawn otomatis oleh Nous.
echo Tekan Ctrl+C di window ini untuk stop gateway.
echo.
"%HERMES_CMD%" gateway start

pause
