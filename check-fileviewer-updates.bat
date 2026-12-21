@echo off
chcp 65001 >nul
setlocal EnableExtensions EnableDelayedExpansion
title openloom-fileviewer - dependency updates

rem switch to project root (script directory)
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
    echo [ERROR] node not found. Please install Node.js and add it to PATH.
    echo.
    pause
    exit /b 1
)

echo ==============================================================
echo   openloom-fileviewer dependency update check (stable versions only)
echo   Querying registry, please wait...
echo ==============================================================
echo.

node "scripts\check-deps-updates.mjs"
set "RC=!errorlevel!"

echo.
echo ==============================================================
if not "!RC!"=="0" (
    echo   Check failed. See the output above.
) else (
    echo   Done.
)
echo ==============================================================
pause
endlocal & exit /b %RC%
