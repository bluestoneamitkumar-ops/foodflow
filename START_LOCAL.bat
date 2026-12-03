@echo off
cd /d "%~dp0"
if not exist "node_modules" (
  echo Installing Node.js dependencies...
  call npm install
)
echo Starting Townside Cafe Server on http://localhost:5000 ...
call npm run admin
pause
