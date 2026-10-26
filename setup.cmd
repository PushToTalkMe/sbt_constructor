@echo off
rem SubConstructor: prepares this folder for building on Windows (double-click or run in a terminal).
rem Installs what is missing: Node.js (winget), npm packages, Rust (needed by Tauri), C++ build tools.
rem Arguments go to scripts\setup.mjs, e.g.  setup.cmd --android
setlocal
cd /d "%~dp0"

where node >nul 2>nul
if not errorlevel 1 goto :node_ready
echo Node.js is not installed - installing Node.js LTS with winget...
where winget >nul 2>nul
if errorlevel 1 goto :no_node
winget install --id OpenJS.NodeJS.LTS -e --accept-package-agreements --accept-source-agreements
if errorlevel 1 goto :no_node
set "PATH=%ProgramFiles%\nodejs;%PATH%"
where node >nul 2>nul
if errorlevel 1 goto :no_node

:node_ready
node scripts\setup.mjs %*
set RESULT=%errorlevel%
rem Opened by double-click: keep the window open to read the result.
echo %cmdcmdline% | find /i "%~0" >nul
if not errorlevel 1 pause
exit /b %RESULT%

:no_node
echo.
echo Install Node.js 22 LTS from https://nodejs.org and run setup.cmd again.
pause
exit /b 1
