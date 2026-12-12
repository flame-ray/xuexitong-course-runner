@echo off
call "%~dp0start.cmd" --existing-edge %*
exit /b %errorlevel%
