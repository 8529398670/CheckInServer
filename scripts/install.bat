@echo off
rem Build the app from this checkout and install it for this account, so that
rem it starts by itself from then on. The Windows twin of scripts/install.sh.
rem
rem   scripts\install.bat     install it, or put a newer build in place of the
rem                           installed one (its data stays)
rem
rem The installing itself is the program's own `install` command
rem (server/local/local.go). It starts at sign-in and needs no administrator.
rem To remove it:
rem
rem   %USERPROFILE%\.config\check-in-server\program\check-in-server.exe uninstall
setlocal
cd /d "%~dp0.."

set "RESULT=1"
set "BINARY=%CD%\check-in-server.exe"
set "RUN_DIR=%CD%\.run"
set "BUILT=%RUN_DIR%\check-in-server-install.exe"

if not exist "%RUN_DIR%" mkdir "%RUN_DIR%"

rem This happens before anything is stopped, so a build error leaves an
rem installed copy running untouched. Version metadata is stamped as in
rem scripts\run.bat. -H=windowsgui as in scripts/build.sh: without it a window
rem would show whenever Windows starts the program.
where go >nul 2>&1
if not errorlevel 1 goto have_go
echo ERROR: go is not on PATH. Install Go from https://go.dev/dl/ and re-run.
goto finish
:have_go
set "VERSION=dev"
set "COMMIT=unknown"
for /f "delims=" %%v in ('powershell -NoProfile -Command "(Get-Date).ToUniversalTime().ToString('yyyy.MM.dd-HHmm')" 2^>nul') do set "VERSION=%%v"
for /f "delims=" %%c in ('git rev-parse --short HEAD 2^>nul') do set "COMMIT=%%c"
set "SKILL="
set "SKILL_COMMIT="
for /f "usebackq tokens=1,* delims=: " %%a in (`findstr /b /c:"skill:" .skill-origin.yaml 2^>nul`) do set "SKILL=%%~b"
for /f "usebackq tokens=1,* delims=: " %%a in (`findstr /b /c:"commit:" .skill-origin.yaml 2^>nul`) do set "SKILL_COMMIT=%%~b"
echo Building check-in-server %VERSION% (commit %COMMIT%)...
go build -buildvcs=false -trimpath -ldflags "-s -w -H=windowsgui -X main.version=%VERSION% -X main.commit=%COMMIT% -X main.skill=%SKILL% -X main.skillCommit=%SKILL_COMMIT%" -o "%BUILT%" .
if not errorlevel 1 goto built
echo.
echo ERROR: the build failed (above). Nothing was stopped or installed.
goto finish
:built

rem Read from the drive's root so that these are the installed copy's settings,
rem not those in this checkout's config\.
set "config_file="
pushd "%SystemDrive%\"
for /f "usebackq tokens=1,* delims==" %%a in (`"%BUILT%" config shell -format bat server`) do set "%%a=%%b"
popd
if defined config_file goto config_ok
echo.
echo ERROR: the installed copy's config above does not validate. Fix it and re-run.
goto finish
:config_ok

rem scripts\run.bat keeps its key in this checkout's config\, but by default
rem its database is in the same folder as the installed copy's.
if not "%database_exists%"=="true" goto key_ok
if "%secret_exists%"=="true" goto key_ok
echo ERROR: %database% exists, but its key %secret_file% does not.
echo        A new key cannot read that database, so nothing was installed.
echo.
echo        If scripts\run.bat made the database, its key is in %CD%\config\secret.key:
echo        copy it to %secret_file% to keep the data. Otherwise restore the key
echo        from your backup, or move the database away to start empty.
goto finish
:key_ok

rem A copy scripts\run.bat started would hold the port and the database.
set "RUN_EXE=%BINARY%"
powershell -NoProfile -Command "$old = @(Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -eq $env:RUN_EXE }); foreach ($p in $old) { Write-Host ('Stopping the server this checkout started (pid ' + $p.ProcessId + ', running since ' + $p.CreationDate + ')...'); Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue }; foreach ($p in $old) { Wait-Process -Id $p.ProcessId -Timeout 15 -ErrorAction SilentlyContinue }"

rem Built without a console, it would not be waited for without /wait.
start "" /b /wait "%BUILT%" install
set "RESULT=%errorlevel%"

:finish
rem Opened by double-click, the window would close before it can be read.
echo "%cmdcmdline:"=%" | findstr /i /c:"%~nx0" >nul && pause
exit /b %RESULT%
