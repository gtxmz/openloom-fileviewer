@echo off
cd /d "%~dp0"
title OpenLoom FileViewer Playground
echo Starting OpenLoom FileViewer Playground (vite dev)...
call pnpm dev --open
pause
