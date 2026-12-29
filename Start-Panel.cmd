@echo off
node "%~dp0app\cli.mjs" start
if errorlevel 1 pause
