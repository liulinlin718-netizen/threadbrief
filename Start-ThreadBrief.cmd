@echo off
if not exist "%~dp0app\native-adapter\runtime-config.json" (
  call "%~dp0Start-Panel.cmd"
  exit /b
)
powershell.exe -NoProfile -File "%~dp0app\Start-ThreadBrief-Codex.ps1"
if errorlevel 1 pause
