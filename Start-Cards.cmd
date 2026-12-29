@echo off
node "%~dp0app\cli.mjs" cards
if errorlevel 1 pause
