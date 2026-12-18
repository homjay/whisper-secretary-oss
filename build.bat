@echo off
REM Whisper Secretary - Quick Build Script
REM Double-click this file to start building

echo ========================================
echo Whisper Secretary - Auto Build
echo ========================================
echo.

REM Load environment variables from .env file
if exist .env (
    for /f "tokens=*" %%a in ('type .env ^| findstr /v "^#" ^| findstr /v "^$"') do (
        set %%a
    )
)

REM Run PowerShell build script
powershell -ExecutionPolicy Bypass -File "%~dp0build-and-package.ps1"

pause
