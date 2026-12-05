@echo off
setlocal
cd /d "%~dp0"
where node >nul 2>nul || goto requirements
node -e "if (Number(process.versions.node.split('.')[0]) < 24) process.exit(1)" || goto requirements
if not exist "node_modules\.package-lock.json" (
  call npm ci --omit=dev --no-audit --no-fund || goto failed
)
node server\main.js
if errorlevel 1 goto failed
exit /b 0
:requirements
echo Please install Node.js 24 LTS or newer with npm and restart this file.
:failed
pause
exit /b 1
