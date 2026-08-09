@echo off
setlocal
chcp 65001 >nul

set "TOOL_DIR=%~dp0"
set "SERVER_SCRIPT=%TOOL_DIR%scripts\serve-windows.ps1"

if not exist "%TOOL_DIR%dist\index.html" (
  echo The tool has not been built. Please contact the maintainer.
  pause
  exit /b 1
)

where powershell.exe >nul 2>&1
if errorlevel 1 (
  echo Windows PowerShell is not available on this computer.
  pause
  exit /b 1
)

powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File "%SERVER_SCRIPT%"
set "TOOL_EXIT_CODE=%ERRORLEVEL%"

if not "%TOOL_EXIT_CODE%"=="0" (
  echo.
  echo The tool stopped with an error. Please keep this window for troubleshooting.
  pause
)

exit /b %TOOL_EXIT_CODE%
