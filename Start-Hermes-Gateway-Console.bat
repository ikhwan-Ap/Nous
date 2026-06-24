@echo off
echo ============================================
echo   Hermes Gateway (Console Mode)
echo   This window will show gateway logs
echo   Press Ctrl+C to stop
echo ============================================
echo.

:: Use python.exe (with console window) instead of pythonw.exe
cd /d "C:\Users\Ikhwan Jr\AppData\Local\hermes"
set "HERMES_HOME=C:\Users\Ikhwan Jr\AppData\Local\hermes"
set "PYTHONIOENCODING=utf-8"

:: Use python.exe from venv (has console window)
"C:\Users\Ikhwan Jr\AppData\Local\hermes\hermes-agent\venv\Scripts\python.exe" -m hermes_cli.main gateway run

echo.
echo Gateway stopped. Press any key to close...
pause >nul