@echo off
cd /d "%~dp0"
echo Starting VoxTranslate on http://localhost:8000
echo Other PCs on your network: http://YOUR-PC-IP:8000  (run ipconfig to find it)
echo Press Ctrl+C to stop.
where python >nul 2>nul && (python -m http.server 8000 --bind 0.0.0.0) || (py -m http.server 8000 --bind 0.0.0.0)
pause
