# Run once as administrator: right-click > Run with PowerShell
# Opens TCP port 8000 so other PCs on your network can reach VoxTranslate.
if (-not ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    Start-Process powershell -Verb RunAs -ArgumentList "-ExecutionPolicy Bypass -File `"$PSCommandPath`""
    exit
}
if (-not (Get-NetFirewallRule -DisplayName "VoxTranslate 8000" -ErrorAction SilentlyContinue)) {
    New-NetFirewallRule -DisplayName "VoxTranslate 8000" -Direction Inbound -Protocol TCP -LocalPort 8000 -Action Allow -Profile Any | Out-Null
}
Write-Host "Port 8000 is open. Your network addresses:"
Get-NetIPAddress -AddressFamily IPv4 | Where-Object { $_.IPAddress -notlike "127.*" -and $_.IPAddress -notlike "169.254.*" } | ForEach-Object { Write-Host ("  http://" + $_.IPAddress + ":8000   (" + $_.InterfaceAlias + ")") }
Read-Host "Press Enter to close"
