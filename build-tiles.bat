@echo off
rem Renders Deep Zoom tile pyramids and re-runs automatic sheet alignment.
setlocal
pushd "%~dp0"
where node >nul 2>nul || set "PATH=%LOCALAPPDATA%\Programs\nodejs;%ProgramFiles%\nodejs;%PATH%"
call npm run tiles || (pause & exit /b 1)
call npm run text || (pause & exit /b 1)
call npm run align || (pause & exit /b 1)
call npm run build || (pause & exit /b 1)
popd
