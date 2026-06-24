@echo off
echo ================================================
echo   Hermes Nous Gateway - Shortcut
echo ================================================
echo.
echo Memeriksa hermes di PATH...

where hermes >nul 2>&1
if %errorlevel% neq 0 (
    echo.
    echo [WARNING] hermes tidak ditemukan di PATH.
    echo Mencoba jalankan langsung dari install directory...
    echo.
    set HERMES_EXE=%LOCALAPPDATA%\hermes\hermes-agent\venv\Scripts\hermes.exe
    if not exist "%HERMES_EXE%" (
        echo ERROR: hermes.exe tidak ditemukan di %HERMES_EXE%
        echo.
        echo Solusi:
        echo 1. Tutup window ini, buka PowerShell baru
echo 2. Jalankan: hermes gateway setup
echo 3. Kalau tidak bisa, jalankan: Setup-Hermes-PATH.bat dulu
echo.
        pause
        exit /b 1
    )
    echo Found: %HERMES_EXE%
    echo.
    "!HERMES_EXE!" gateway start
) else (
    echo Found hermes di PATH
echo.
    hermes gateway start
)
