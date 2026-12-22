@echo off
cd /d "%~dp0"
echo Stopping any old Reel Studio server on port 4173...
for /f "tokens=5" %%a in ('netstat -ano ^| findstr ":4173 " ^| findstr "LISTENING"') do (
  taskkill /F /PID %%a >nul 2>&1
)
timeout /t 1 /nobreak >nul
echo Starting Reel Studio...
start "" cmd /c "timeout /t 2 /nobreak >nul & start "" http://127.0.0.1:4173"
node server.mjs
pause
