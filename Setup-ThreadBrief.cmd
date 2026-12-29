@echo off
setlocal
echo ThreadBrief - optional Windows desktop adapter
echo This builds the local adapter and checks your installation. It will not start or close Codex.
powershell.exe -NoProfile -NonInteractive -File "%~dp0app\Configure-ThreadBrief.ps1"
if errorlevel 1 goto failed
powershell.exe -NoProfile -NonInteractive -File "%~dp0app\Start-ThreadBrief-Codex.ps1" -ValidateOnly
if errorlevel 1 goto failed
echo.
echo Installation verified. Exit Codex when convenient and run Start-ThreadBrief.cmd.
echo To use the panel without desktop integration, run Start-Panel.cmd.
if /i not "%~1"=="--no-pause" pause
exit /b 0
:failed
echo.
echo Desktop setup could not complete. Start-Panel.cmd remains available.
if /i not "%~1"=="--no-pause" pause
exit /b 1
