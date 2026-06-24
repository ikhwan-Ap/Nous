@echo off
setlocal EnableExtensions EnableDelayedExpansion

set "HERMES_ROOT=%~dp0"
if "%HERMES_ROOT:~-1%"=="\" set "HERMES_ROOT=%HERMES_ROOT:~0,-1%"
set "ENV_FILE=%HERMES_ROOT%\.env"
set "WF_FILE=%HERMES_ROOT%\docs\guides\hermes-n8n-local-chat.json"
set "WF_DIR=%HERMES_ROOT%\docs\guides\n8n"
set "WF_ID=hermesLocalChat01"
set "FLAG_FILE=%HERMES_ROOT%\.n8n-workflow-imported"
set "FLAG_FILE_V2=%HERMES_ROOT%\.n8n-workflow-imported-v2"

echo ================================================
echo   n8n Local (for Hermes v2)
echo ================================================
echo.

set "N8N_CMD="

rem 1) Local hermes node_modules
if exist "%HERMES_ROOT%\node_modules\.bin\n8n.cmd" set "N8N_CMD=%HERMES_ROOT%\node_modules\.bin\n8n.cmd"

rem 2) PATH lookup
if not defined N8N_CMD (
    for /f "delims=" %%P in ('where n8n.cmd 2^>nul') do (
        if not defined N8N_CMD set "N8N_CMD=%%P"
    )
)

rem 3) npm global prefix (when npm is on PATH)
if not defined N8N_CMD (
    where npm.cmd >nul 2>&1
    if not errorlevel 1 (
        for /f "delims=" %%P in ('npm.cmd prefix -g 2^>nul') do (
            if exist "%%P\n8n.cmd" set "N8N_CMD=%%P\n8n.cmd"
        )
    )
)

rem 4) Known fixed locations on this machine
if not defined N8N_CMD if exist "D:\App\laragon\bin\nodejs\node-v22.22.3-win-x64\n8n.cmd" set "N8N_CMD=D:\App\laragon\bin\nodejs\node-v22.22.3-win-x64\n8n.cmd"
if not defined N8N_CMD if exist "%APPDATA%\npm\n8n.cmd" set "N8N_CMD=%APPDATA%\npm\n8n.cmd"

rem 5) Probe Laragon nodejs siblings (any node-vXX folder containing n8n.cmd)
if not defined N8N_CMD (
    for /d %%D in ("D:\App\laragon\bin\nodejs\*") do (
        if not defined N8N_CMD if exist "%%D\n8n.cmd" set "N8N_CMD=%%D\n8n.cmd"
    )
)

if not defined N8N_CMD (
    echo ERROR: n8n.cmd tidak ditemukan.
    echo Tried:
    echo   - %HERMES_ROOT%\node_modules\.bin\n8n.cmd
    echo   - PATH ^(where n8n.cmd^)
    echo   - npm prefix -g
    echo   - D:\App\laragon\bin\nodejs\node-v22.22.3-win-x64\n8n.cmd
    echo   - %%APPDATA%%\npm\n8n.cmd
    echo Tambahkan path n8n.cmd ke variabel N8N_CMD di file ini, lalu jalankan ulang.
    pause
    exit /b 1
)

echo Using n8n: %N8N_CMD%
echo.

if exist "%ENV_FILE%" (
    for /f "usebackq tokens=1,* delims==" %%A in ("%ENV_FILE%") do (
        if /i "%%A"=="HERMES_V2_API_TOKEN" set "HERMES_V2_API_TOKEN=%%B"
        if /i "%%A"=="HERMES_V2_PORT" set "HERMES_V2_PORT=%%B"
        if /i "%%A"=="N8N_PORT" set "N8N_PORT=%%B"
        if /i "%%A"=="N8N_DIAGNOSTICS_ENABLED" set "N8N_DIAGNOSTICS_ENABLED=%%B"
        if /i "%%A"=="N8N_VERSION_NOTIFICATIONS_ENABLED" set "N8N_VERSION_NOTIFICATIONS_ENABLED=%%B"
        if /i "%%A"=="N8N_TEMPLATES_ENABLED" set "N8N_TEMPLATES_ENABLED=%%B"
        if /i "%%A"=="N8N_PERSONALIZATION_ENABLED" set "N8N_PERSONALIZATION_ENABLED=%%B"
        if /i "%%A"=="N8N_AUTO_IMPORT_WORKFLOW" set "N8N_AUTO_IMPORT_WORKFLOW=%%B"
        if /i "%%A"=="N8N_AUTO_IMPORT_STARTER_WORKFLOW" set "N8N_AUTO_IMPORT_STARTER_WORKFLOW=%%B"
        if /i "%%A"=="N8N_BLOCK_ENV_ACCESS_IN_NODE" set "N8N_BLOCK_ENV_ACCESS_IN_NODE=%%B"
    )
)

if not defined HERMES_V2_PORT set "HERMES_V2_PORT=8731"
if not defined N8N_PORT set "N8N_PORT=5678"
if not defined N8N_DIAGNOSTICS_ENABLED set "N8N_DIAGNOSTICS_ENABLED=false"
if not defined N8N_VERSION_NOTIFICATIONS_ENABLED set "N8N_VERSION_NOTIFICATIONS_ENABLED=false"
if not defined N8N_TEMPLATES_ENABLED set "N8N_TEMPLATES_ENABLED=false"
if not defined N8N_PERSONALIZATION_ENABLED set "N8N_PERSONALIZATION_ENABLED=false"
if not defined N8N_AUTO_IMPORT_WORKFLOW set "N8N_AUTO_IMPORT_WORKFLOW=true"
if not defined N8N_AUTO_IMPORT_STARTER_WORKFLOW set "N8N_AUTO_IMPORT_STARTER_WORKFLOW=false"
if not defined N8N_BLOCK_ENV_ACCESS_IN_NODE set "N8N_BLOCK_ENV_ACCESS_IN_NODE=false"
set "N8N_SECURE_COOKIE=false"

echo Stopping any n8n already listening on port %N8N_PORT%...
for /f "tokens=5" %%P in ('netstat -ano ^| findstr /r /c:":%N8N_PORT% .*LISTENING"') do (
    echo   killing PID %%P
    taskkill /F /PID %%P >nul 2>&1
)
echo.

if not defined HERMES_V2_API_TOKEN (
    echo WARNING: HERMES_V2_API_TOKEN tidak terbaca dari .env
    echo Node HTTP di n8n akan gagal auth ke Hermes.
    echo.
)

if /i "%N8N_AUTO_IMPORT_WORKFLOW%"=="true" (
    if /i "%N8N_AUTO_IMPORT_STARTER_WORKFLOW%"=="true" (
        if exist "%WF_FILE%" (
            if not exist "%FLAG_FILE%" (
                echo Auto-importing starter workflow Control Room ke n8n...
                call "%N8N_CMD%" import:workflow --input "%WF_FILE%" --overwrite
                if errorlevel 1 (
                    echo WARNING: Starter workflow import gagal. Akan dicoba ulang next start.
                ) else (
                    echo Workflow imported: %WF_ID%
                    echo. > "%FLAG_FILE%"
                )
                echo.
            )
        )
    )
    if exist "%WF_DIR%" (
        if not exist "%FLAG_FILE_V2%" (
            echo Auto-importing Control Room v2 workflows ke n8n...
            for %%F in ("%WF_DIR%\*.json") do (
                echo Import: %%~nxF
                call "%N8N_CMD%" import:workflow --input "%%~fF" --overwrite
                if errorlevel 1 echo WARNING: Import gagal untuk %%~nxF
            )
            echo. > "%FLAG_FILE_V2%"
            echo.
        )
    )
)

echo n8n Editor : http://localhost:%N8N_PORT%
echo Hermes API : http://localhost:%HERMES_V2_PORT%/v1
if defined HERMES_V2_API_TOKEN echo Token      : %HERMES_V2_API_TOKEN:~0,6%... (loaded)
echo Diagnostics: %N8N_DIAGNOSTICS_ENABLED% ^| Templates: %N8N_TEMPLATES_ENABLED%
echo Workflow   : docs\guides\hermes-n8n-local-chat.json (%WF_ID%) + docs\guides\n8n\*.json
echo.
echo Pastikan Start-Hermes-Neus.bat sudah jalan (HTTP server :%HERMES_V2_PORT%).
echo Tekan Ctrl+C di window ini untuk stop n8n.
echo.

call "%N8N_CMD%" start

pause
