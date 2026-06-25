@echo off
REM Hermes Artifact Retention - Weekly Delete
REM Schedule: Sunday at 04:00
REM Purpose: Delete expired artifact payloads (metadata preserved)

cd /d "d:\App\laragon\www\JS-Project\hermes"

echo [%date% %time%] Running artifact retention delete...
call npm run artifact:retention:delete

echo [%date% %time%] Delete complete.
exit /b 0