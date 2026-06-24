@echo off
echo ================================================
echo   Setup PATH Hermes Nous
echo ================================================
echo.
echo Tambahkan hermes ke PATH Windows...
echo.

set HERMES_PATH=%LOCALAPPDATA%\hermes\hermes-agent\venv\Scripts

if not exist "%HERMES_PATH%\hermes.exe" (
    echo ERROR: hermes.exe tidak ditemukan di %HERMES_PATH%
    echo Pastikan Hermes sudah terinstall.
    pause
    exit /b 1
)

echo Menambahkan ke PATH User Environment...
echo Path: %HERMES_PATH%
echo.

powershell -Command "[Environment]::SetEnvironmentVariable('Path', [Environment]::GetEnvironmentVariable('Path', 'User') + ';%HERMES_PATH%', 'User')"

if %errorlevel% neq 0 (
    echo ERROR: Gagal update PATH.
    pause
    exit /b 1
)

echo SUCCESS! PATH berhasil di-update.
echo.
echo ================================================
echo   Langkah Selanjutnya:
echo ================================================
echo 1. Tutup SEMUA PowerShell/CMD window
echo 2. Buka PowerShell/CMD baru
echo 3. Ketik: hermes --version
echo 4. Kalau muncul version, jalankan: hermes gateway setup
echo.
pause
