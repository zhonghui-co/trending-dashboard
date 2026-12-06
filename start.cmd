@echo off
setlocal EnableExtensions
cd /d "%~dp0"
set PYTHONUTF8=1
set "args=%*"
if "%~1"=="" set "args=server.py --open"
where py >nul 2>nul
if errorlevel 1 goto syspython
py -3 -c "import sys,ssl,sqlite3;sys.exit(sys.version_info<(3,9))" >nul 2>nul
if errorlevel 1 goto syspython
py -3 -X utf8 %args%
goto end
:syspython
where python >nul 2>nul
if errorlevel 1 goto bundle
python -c "import sys,ssl,sqlite3;sys.exit(sys.version_info<(3,9))" >nul 2>nul
if errorlevel 1 goto bundle
python -X utf8 %args%
goto end
:bundle
set "cpu=x86_64"
if /i "%PROCESSOR_ARCHITECTURE%"=="ARM64" set "cpu=aarch64"
if /i "%PROCESSOR_ARCHITEW6432%"=="ARM64" set "cpu=aarch64"
set "target=%cpu%-pc-windows-msvc"
set "folder15=runtime\local-%target%"
if exist "%folder15%\python\python.exe" goto run
powershell -NoProfile -Command "$ErrorActionPreference='Stop';$t=$env:target;$file='runtime/'+$t+'.tar.gz';$line=(Get-Content runtime/manifest.tsv | Where-Object {($_ -split '\s+')[0] -eq $t});if (!$line -or (Get-FileHash $file -Algorithm SHA256).Hash -ne ($line -split '\s+')[1]) {throw 'Runtime checksum failed'};$tmp=Join-Path runtime ([Guid]::NewGuid().ToString());New-Item -Type Directory $tmp | Out-Null;try {tar.exe -xzf $file -C $tmp;if ($LASTEXITCODE -ne 0) {throw 'Extraction failed'};Move-Item $tmp $env:folder15}finally {if(Test-Path $tmp){Remove-Item $tmp -Recurse -Force}}"
if errorlevel 1 goto end
:run
"%folder15%\python\python.exe" -X utf8 %args%
:end
if errorlevel 1 pause
