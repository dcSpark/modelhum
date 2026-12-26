@echo off
setlocal
set "client=%USERPROFILE%\.modelhum\bin\modelhum.exe"
if defined MODELHUM_HOME set "client=%MODELHUM_HOME%\bin\modelhum.exe"
if not exist "%client%" exit /b 0
if "%~1"=="waiter" (
  "%client%" notice waiter --harness codex
) else if "%~1"=="turn" (
  "%client%" notice turn --harness codex
) else (
  "%client%" notice hook --harness codex
)
exit /b 0
