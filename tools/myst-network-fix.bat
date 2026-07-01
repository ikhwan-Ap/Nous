@echo off
setlocal EnableExtensions

set "WIFI_ALIAS=Wi-Fi"
set "MYST_BIN=D:\App\laragon\www\JS-Project\router-dashboard\bin\myst.exe"
set "MYST_NODE=0x212935e7ed965b4965c0560bc626b19bf31d0f06"

net session >nul 2>&1
if not "%errorlevel%"=="0" (
  echo Requesting Administrator access...
  powershell -NoProfile -ExecutionPolicy Bypass -Command "Start-Process -FilePath '%~f0' -Verb RunAs"
  exit /b
)

:menu
cls
echo MYST Network Fix ^(Admin^)
echo.
echo 1. Apply IPv4-only + DNS + firewall
echo 2. Undo IPv6/DNS changes
echo 3. Test MYST connect
echo 4. Show status
echo 5. Exit
echo.
choice /c 12345 /n /m "Choose: "
if errorlevel 5 exit /b 0
if errorlevel 4 goto status
if errorlevel 3 goto test
if errorlevel 2 goto undo
if errorlevel 1 goto apply

:apply
echo.
echo Applying Wi-Fi IPv4-only + DNS...
powershell -NoProfile -ExecutionPolicy Bypass -Command "Disable-NetAdapterBinding -Name '%WIFI_ALIAS%' -ComponentID ms_tcpip6 -ErrorAction Stop; Set-DnsClientServerAddress -InterfaceAlias '%WIFI_ALIAS%' -ServerAddresses @('1.1.1.1','8.8.8.8'); ipconfig /flushdns"
echo.
echo Adding firewall allow rules for myst.exe...
powershell -NoProfile -ExecutionPolicy Bypass -Command "$p='%MYST_BIN%'; if (-not (Get-NetFirewallRule -DisplayName 'myst outbound' -ErrorAction SilentlyContinue)) { New-NetFirewallRule -DisplayName 'myst outbound' -Direction Outbound -Program $p -Action Allow -Profile Any | Out-Null }; if (-not (Get-NetFirewallRule -DisplayName 'myst inbound' -ErrorAction SilentlyContinue)) { New-NetFirewallRule -DisplayName 'myst inbound' -Direction Inbound -Program $p -Action Allow -Profile Any | Out-Null }"
echo.
echo Done. Reconnect Wi-Fi/hotspot if needed, then choose 3.
pause
goto menu

:undo
echo.
echo Restoring Wi-Fi IPv6 + automatic DNS...
powershell -NoProfile -ExecutionPolicy Bypass -Command "Enable-NetAdapterBinding -Name '%WIFI_ALIAS%' -ComponentID ms_tcpip6; Set-DnsClientServerAddress -InterfaceAlias '%WIFI_ALIAS%' -ResetServerAddresses; ipconfig /flushdns"
echo Done.
pause
goto menu

:test
echo.
echo Testing MYST connection...
"%MYST_BIN%" connection up %MYST_NODE% --service-type wireguard
echo.
"%MYST_BIN%" connection info
pause
goto menu

:status
echo.
echo Network profile:
powershell -NoProfile -ExecutionPolicy Bypass -Command "Get-NetConnectionProfile | Format-Table -AutoSize Name,InterfaceAlias,NetworkCategory,IPv4Connectivity,IPv6Connectivity"
echo.
echo Wi-Fi bindings:
powershell -NoProfile -ExecutionPolicy Bypass -Command "Get-NetAdapterBinding -Name '%WIFI_ALIAS%' | Where-Object { $_.ComponentID -in @('ms_tcpip','ms_tcpip6') } | Format-Table -AutoSize Name,DisplayName,ComponentID,Enabled"
echo.
echo DNS:
powershell -NoProfile -ExecutionPolicy Bypass -Command "Get-DnsClientServerAddress -InterfaceAlias '%WIFI_ALIAS%' | Format-Table -AutoSize AddressFamily,ServerAddresses"
echo.
echo MYST status:
"%MYST_BIN%" connection info
pause
goto menu
