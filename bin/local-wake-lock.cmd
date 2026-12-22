@echo off
setlocal
rem Explorer can leave %NVM_SYMLINK% in PATH unexpanded, so add the usual Node locations.
where node >nul 2>nul || set "PATH=%PATH%;%NVM_SYMLINK%;%ProgramFiles%\nodejs"
where node >nul 2>nul || goto nonode
node "%~dp0local-wake-lock" %*
set "code=%errorlevel%"
goto end

:nonode
echo error: Node.js was not found. Install Node 22 or later, or add it to PATH. 1>&2
set "code=1"

:end
rem A double-clicked window closes at once, so keep a failed start readable.
if not "%code%"=="0" if "%~1"=="" pause
exit /b %code%
