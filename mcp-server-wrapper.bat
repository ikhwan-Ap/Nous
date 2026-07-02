@echo off
set "HERMES_ROOT=D:\App\laragon\www\JS-Project\hermes"
cd /d "%HERMES_ROOT%"
"D:\App\laragon\bin\nodejs\node-v22.22.3-win-x64\npx.cmd" tsx architecture/src/mcp-server.ts
