@echo off
setlocal
node "%~dp0local-wake-lock" %*
set "code=%errorlevel%"
rem A double-clicked window closes at once, so keep a failed start readable.
if not "%code%"=="0" if "%~1"=="" pause
exit /b %code%
