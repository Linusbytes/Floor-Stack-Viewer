@echo off
rem Computes public\project\alignment.json from the sheet vector linework.
setlocal
pushd "%~dp0"
where node >nul 2>nul || set "PATH=%LOCALAPPDATA%\Programs\nodejs;%ProgramFiles%\nodejs;%PATH%"
call npm run align
if errorlevel 1 pause
popd
