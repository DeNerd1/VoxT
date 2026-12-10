@echo off
title VoxTranslate public link
cd /d "%~dp0"
rem Gives your running VoxTranslate server a temporary public https address (free, no account),
rem so phones and people anywhere can use it. Start start-server.bat first and keep both windows open.

where cloudflared >nul 2>nul
if errorlevel 1 (
    echo cloudflared is not installed. Installing it with winget...
    winget install --id Cloudflare.cloudflared -e --accept-source-agreements --accept-package-agreements
    echo.
    echo If the install worked, close this window and run start-public.bat again.
    pause
    exit /b 0
)

echo.
echo  Look for a line like  https://something-random.trycloudflare.com  below.
echo  Open that address on any phone or computer. It changes every time you run this,
echo  and stops working when you close this window.
echo.
cloudflared tunnel --url http://localhost:8000
pause
