@echo off
setlocal
cd /d "%~dp0"
start "" /b powershell -NoProfile -WindowStyle Hidden -Command "Start-Sleep -Milliseconds 900; Start-Process 'http://localhost:5173'"
node server.mjs
if errorlevel 1 pause
