@echo off
rem Starts the Floor Stack Viewer and opens it in the default browser.
setlocal
pushd "%~dp0"
where node >nul 2>nul || set "PATH=%LOCALAPPDATA%\Programs\nodejs;%ProgramFiles%\nodejs;%PATH%"
where node >nul 2>nul || (echo Node.js was not found. Install it from https://nodejs.org and run this again. & pause & exit /b 1)
if not exist node_modules (echo Installing dependencies, first run only... & call npm install || (pause & exit /b 1))
if not exist public\project\project.json (echo Rendering tiles, first run only... & call npm run tiles || (pause & exit /b 1))
if not exist dist\index.html (echo Building the viewer... & call npm run build || (pause & exit /b 1))
node tools\serve.mjs --open
if errorlevel 1 pause
popd
