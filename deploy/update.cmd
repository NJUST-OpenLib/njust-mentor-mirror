@echo off
rem Update the mentor mirror on this machine: fetch -> gen -> publish.
rem Output is appended to logs\update.log.
rem Set PUBLISH_TARGET=user@host:/path to publish after a successful run.

set "ROOT=%~dp0.."
for %%I in ("%ROOT%") do set "ROOT=%%~fI"
set "LOGDIR=%ROOT%\logs"
if not exist "%LOGDIR%" mkdir "%LOGDIR%"
set "LOG=%LOGDIR%\update.log"

echo.>> "%LOG%"
echo ==============================================>> "%LOG%"
echo start %DATE% %TIME%>> "%LOG%"

pushd "%ROOT%"

echo [1/3] fetch>> "%LOG%"
call node fetch.js --out .>> "%LOG%" 2>&1
if errorlevel 1 goto fail

echo [2/3] gen>> "%LOG%"
call node src/gen.js --in raw --out data>> "%LOG%" 2>&1
if errorlevel 1 goto fail

if defined PUBLISH_TARGET (
  echo [3/3] publish to %PUBLISH_TARGET%>> "%LOG%"
  call bash deploy/publish.sh "%PUBLISH_TARGET%">> "%LOG%" 2>&1
  if errorlevel 1 goto fail
) else (
  echo [3/3] skipped, PUBLISH_TARGET not set>> "%LOG%"
)

echo done %DATE% %TIME%>> "%LOG%"
popd
exit /b 0

:fail
echo FAILED %DATE% %TIME%>> "%LOG%"
popd
exit /b 1
