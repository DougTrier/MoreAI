@echo off
title More AI DEV - Current Workspace
cd /d "%~dp0\.."
echo Launching More AI DEV from:
echo %CD%
echo.
echo This uses the current workspace code, not the old installed app.
echo Close this window after you are done capturing screenshots and video.
echo.
set RUST_BACKTRACE=1
"C:\Program Files\nodejs\npm.cmd" run tauri -- dev
echo.
echo More AI DEV exited with code %ERRORLEVEL%.
pause
