@echo off
setlocal
cd /d "%~dp0.."
if not exist ".venv\Scripts\python.exe" (
    echo Create .venv and install requirements-desktop.txt first.
    exit /b 1
)
if not exist ".local-tmp" mkdir ".local-tmp"
set "TEMP=%CD%\.local-tmp"
set "TMP=%TEMP%"
set "PYTHONDONTWRITEBYTECODE=1"
pushd frontend
if not exist "node_modules\.bin\vite.cmd" (
    call npm.cmd ci
    if errorlevel 1 exit /b 1
)
popd
start "OncoVault API - Ctrl+C to stop" ".venv\Scripts\python.exe" -m uvicorn backend.main:app --host 127.0.0.1 --port 8000
cd frontend
call npm.cmd run dev -- --host 127.0.0.1 --port 5173 --strictPort --open
exit /b %errorlevel%
