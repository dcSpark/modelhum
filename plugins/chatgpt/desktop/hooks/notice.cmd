@echo off
rem Codex on Windows runs this when a session starts and at each prompt, with the JSON of the
rem event on stdin. It gives both to the modelhum client, which tells the session about new
rem messages. Where the client is not installed, it ends at once and says nothing.
setlocal
set "client=%USERPROFILE%\.modelhum\bin\modelhum.exe"
if defined MODELHUM_HOME set "client=%MODELHUM_HOME%\bin\modelhum.exe"
if not exist "%client%" exit /b 0
"%client%" notice hook --harness codex
exit /b 0
