@echo off
setlocal
set "HERMES_ROOT=D:\App\laragon\www\JS-Project\hermes"
set "HERMES_PROJECT_SLUG=my-monorepo"
set "TSX_BIN=%HERMES_ROOT%\node_modules\.bin\tsx.cmd"
cd /d "D:\App\laragon\www\JS-Project\hermes"
:: MCP server wrapper - starts governance tools for Hermes
:: This is the MCP server, not the main runtime
if not exist "%TSX_BIN%" (
  >&2 echo Missing tsx runtime: "%TSX_BIN%"
  exit /b 1
)
call "%TSX_BIN%" "D:\App\laragon\www\JS-Project\hermes\architecture\scripts\hermes\hermes-mcp-server.ts"
