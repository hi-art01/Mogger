@echo off
:: OMOGGLE — Quick Local Start
:: Double-click to start the local server and open browser

cd "%~dp0"

echo.
echo ███████╗██████╗ ██████╗ ██████╗  ██████╗ ████████╗███████╗
echo ██╔════╝██╔══██╗██╔══██╗██╔══██╗██╔══██╗╚══██╔══╝██╔════╝
echo █████╗  ██████╔╝██████╔╝██████╔╝██████╔╝   ██║   █████╗  
echo ██╔══╝  ██╔══██╗██╔══██╗██╔══██╗██╔══██╗   ██║   ██╔══╝  
echo ███████╗██║  ██║██║  ██║██║  ██║██║  ██║   ██║   ███████╗
echo ╚══════╝╚═╝  ╚═╝╚═╝  ╚═╝╚═╝  ╚═╝╚═╝  ╚═╝   ╚═╝   ╚══════╝
echo.
echo "Two faces. One camera. One of you gets mogged."
echo.
echo.

:: Start the static server
node server.mjs &

:: Wait a moment then open browser
timeout /t 2 /nobreak >nul
start "" http://localhost:5173

echo.
echo OMOGGLE is running at http://localhost:5173
echo Press Ctrl+C in this window to stop.
echo.
