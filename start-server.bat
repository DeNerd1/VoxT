@echo off
title VoxTranslate server
cd /d "%~dp0"

rem Find Python (python or the "py" launcher).
set "PY="
python --version >nul 2>nul && set "PY=python"
if not defined PY py -3 --version >nul 2>nul && set "PY=py -3"
if not defined PY goto :nopython

rem First run: create a private Python environment for the app.
if not exist ".venv\Scripts\python.exe" (
    echo Setting up VoxTranslate for the first time...
    %PY% -m venv .venv || goto :nopython
)

".venv\Scripts\python.exe" -m pip install --disable-pip-version-check -q -r requirements.txt || goto :pipfail
".venv\Scripts\python.exe" server.py %*
pause
exit /b 0

:nopython
echo.
echo Python 3.8 or newer is needed. Install it from https://www.python.org/downloads/
echo (tick "Add python.exe to PATH" during setup), then run this file again.
pause
exit /b 1

:pipfail
echo.
echo Could not install the required package (aiohttp). The first start needs internet.
pause
exit /b 1
