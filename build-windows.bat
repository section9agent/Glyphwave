@echo off
setlocal
rem Builds Glyphwave for Windows on this PC.
rem Needs Node.js 20 or newer (LTS) from https://nodejs.org
rem The finished installer and portable zip end up in the "dist" folder.

cd /d "%~dp0"
title Building Glyphwave

where node >nul 2>nul
if errorlevel 1 (
  echo.
  echo Node.js is not installed, or this window can't find it.
  echo Install the LTS version from https://nodejs.org, then run this file again.
  echo.
  pause
  exit /b 1
)

for /f "delims=" %%v in ('node -v') do set NODEVER=%%v
echo Using Node.js %NODEVER%
echo.
echo Step 1 of 2: downloading the parts Glyphwave is built from (first time takes a few minutes)...
if exist package-lock.json (
  call npm ci
) else (
  call npm install
)
if errorlevel 1 goto failed

echo.
echo Step 2 of 2: building the Windows installer and portable zip...
set CSC_IDENTITY_AUTO_DISCOVERY=false
call npx electron-builder --win --publish never
if errorlevel 1 goto failed

echo.
echo Done. Your builds are in:
echo   %CD%\dist
echo   - Glyphwave-*-windows-setup.exe  (installer)
echo   - Glyphwave-*-windows-x64.zip    (portable: unzip and run Glyphwave.exe)
start "" "%CD%\dist"
echo.
pause
exit /b 0

:failed
echo.
echo The build stopped with an error. The messages above say what went wrong.
echo Running this file again often helps if it was a download problem.
echo.
pause
exit /b 1
