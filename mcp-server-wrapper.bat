@echo off
setlocal
set "HERMES_ROOT=D:\App\laragon\www\JS-Project\hermes"
set "HERMES_PROJECT_SLUG=my-monorepo"
cd /d "D:\App\laragon\www\JS-Project\hermes"
:: MCP server wrapper - starts governance tools for Hermes
:: This is the MCP server, not the main runtime
call npx.cmd tsx "D:\App\laragon\www\JS-Project\hermes\architecture\scripts\hermes\hermes-mcp-server.ts"
