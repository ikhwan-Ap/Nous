@echo off
rem Double-clickable wrapper for scripts\start-nous.ps1.
rem
rem DEVELOPER LAUNCHER RUN FROM A CHECKOUT, NOT A PACKAGED PRODUCT INSTALLER.
rem The Tauri bundle is still inactive and the packaged binary does not start or
rem reuse the lifecycle service or PostgreSQL; this wrapper does that from the
rem outside for a developer working in this repository.
rem
rem -ExecutionPolicy Bypass is scoped to this one process so a double-click works
rem on a default Windows machine without changing any machine or user policy.
rem The window is held open on failure so the refusal is readable rather than
rem vanishing with the console.
setlocal
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0start-nous.ps1" %*
set "NOUS_EXIT=%ERRORLEVEL%"
if not "%NOUS_EXIT%"=="0" (
  echo.
  echo [nous] launcher exited with code %NOUS_EXIT%
  pause
)
exit /b %NOUS_EXIT%
