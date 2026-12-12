@echo off
rem Run by the "Channel Manager" logon task (Task Scheduler). Appends server output to server.log.
cd /d "%~dp0"
"C:\Program Files\nodejs\node.exe" server/main.ts >> server.log 2>&1
