@echo off
set HERMES_HOME=%LOCALAPPDATA%\hermes\hermes-agent
set VENV_SCRIPTS=%HERMES_HOME%\venv\Scripts

if not exist "%VENV_SCRIPTS%\hermes.exe" (
    echo ERROR: hermes.exe tidak ditemukan di %VENV_SCRIPTS%
    pause
    exit /b 1
)

echo ==============================================
echo   Hermes Nous Gateway
echo   Config: %%LOCALAPPDATA%%\hermes\config.yaml
echo   MCP   : hermes-governance (15 tools)
echo ==============================================
echo.
"%VENV_SCRIPTS%\hermes" gateway start
