@echo off
setlocal DisableDelayedExpansion
chcp 65001 >nul
title Xuexitong Course Runner
set "APP_DIR=%~dp0"
pushd "%APP_DIR%" || goto missing_folder
call :find_node
if errorlevel 1 goto missing_node
if /I "%~1"=="--stop" goto stop
if not exist "%~dp0start_course.js" goto incomplete
if not exist "%~dp0node_modules\playwright-core\package.json" goto missing_dependencies
"%NODE_RUNTIME%" -e "if (+process.versions.node.split('.')[0] < 20) process.exit(1)" >nul 2>&1
if errorlevel 1 goto invalid_node
"%NODE_RUNTIME%" "%~dp0start_course.js" %*
set "START_RESULT=%ERRORLEVEL%"
if not "%START_RESULT%"=="0" (
    echo.
    echo Program exited with code %START_RESULT%. Review the message above.
    pause
)
goto finish

:stop
if not exist "%~dp0stop_course.js" goto incomplete
"%NODE_RUNTIME%" "%~dp0stop_course.js"
set "START_RESULT=%ERRORLEVEL%"
pause

:finish
popd
exit /b %START_RESULT%

:find_node
set "NODE_RUNTIME="
if /I "%PROCESSOR_ARCHITECTURE%"=="ARM64" goto arm64
if /I "%PROCESSOR_ARCHITEW6432%"=="ARM64" goto arm64
goto x64
:arm64
if exist "%APP_DIR%runtime\win-arm64\node.exe" set "NODE_RUNTIME=%APP_DIR%runtime\win-arm64\node.exe"
if defined NODE_RUNTIME exit /b 0
:x64
if exist "%APP_DIR%runtime\win-x64\node.exe" set "NODE_RUNTIME=%APP_DIR%runtime\win-x64\node.exe"
if defined NODE_RUNTIME exit /b 0
for /f "delims=" %%I in ('where.exe node.exe 2^>nul') do if not defined NODE_RUNTIME set "NODE_RUNTIME=%%I"
if defined NODE_RUNTIME exit /b 0
exit /b 1

:missing_node
echo Node.js is unavailable. Extract the full portable ZIP or install Node.js 20 or newer.
goto failed
:incomplete
echo Project files are missing. Extract the complete ZIP before running start.cmd.
goto failed
:missing_dependencies
echo Project dependencies are missing. Extract the full portable ZIP or run npm ci in the source folder.
goto failed
:invalid_node
echo Node.js could not run. Use the full ZIP on 64-bit Windows, or install Node.js 20 or newer.
:failed
pause
popd
exit /b 1
:missing_folder
echo Cannot open the program folder. Extract the ZIP to a writable folder and try again.
pause
exit /b 1
