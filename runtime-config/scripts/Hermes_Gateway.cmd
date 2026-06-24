@echo off
rem Hermes Agent Gateway - Messaging Platform Integration
rem Template launcher. Copy to %LOCALAPPDATA%\hermes\gateway-service\Hermes_Gateway.cmd if needed.
cd /d "%LOCALAPPDATA%\hermes"
set "HERMES_HOME=%LOCALAPPDATA%\hermes"
set "PYTHONIOENCODING=utf-8"
set "HERMES_GATEWAY_DETACHED=1"
set "VIRTUAL_ENV=%LOCALAPPDATA%\hermes\hermes-agent\venv"
"%LOCALAPPDATA%\hermes\hermes-agent\venv\Scripts\python.exe" -m hermes_cli.main gateway run
exit /b 0
