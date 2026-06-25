@echo off
REM Hermes Artifact Retention - Daily Dry Run
REM Schedule: Daily at 03:00
REM Purpose: Check for stale artifacts without deleting

cd /d "d:\App\laragon\www\JS-Project\hermes"

echo [%date% %time%] Running artifact retention dry-run...
call npm run artifact:retention:dry

echo [%date% %time%] Dry-run complete.
exit /b 0