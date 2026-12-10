# Starts the local database and the app on this computer only, then opens the browser.
# Secrets stay in %LOCALAPPDATA%\GourmetAsie\config (DPAPI), never in this repository.
$ErrorActionPreference = 'Stop'
$root = Join-Path $env:LOCALAPPDATA 'GourmetAsie'
$bin = Join-Path $root 'postgresql-17.11-5\pgsql\bin'
$project = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
$server = Join-Path $project '.output\server\index.mjs'
if (-not (Test-Path $server)) { throw 'Build missing: run "node_modules\.bin\nuxt build" first.' }

& "$bin\pg_isready.exe" -h 127.0.0.1 -p 5432 -q
if ($LASTEXITCODE -ne 0) {
  Start-Process -WindowStyle Hidden "$bin\pg_ctl.exe" -ArgumentList "start -D `"$root\pg17\data`" -l `"$root\logs\postgres.log`""
  foreach ($i in 1..40) { Start-Sleep -Milliseconds 500; & "$bin\pg_isready.exe" -h 127.0.0.1 -p 5432 -q; if ($LASTEXITCODE -eq 0) { break } }
  if ($LASTEXITCODE -ne 0) { throw "Database did not start: see $root\logs\postgres.log" }
}
if (-not (Get-NetTCPConnection -LocalPort 3000 -State Listen -ErrorAction SilentlyContinue)) {
  $secret = Get-Content "$root\config\runtime.dpapi" | ConvertTo-SecureString
  $env:DATABASE_URL = [Runtime.InteropServices.Marshal]::PtrToStringAuto([Runtime.InteropServices.Marshal]::SecureStringToBSTR($secret))
  $env:APP_ORIGIN = 'http://localhost:3000'; $env:HOST = '127.0.0.1'; $env:PORT = '3000'
  Start-Process -WindowStyle Hidden node -ArgumentList "`"$server`"" -WorkingDirectory $project -RedirectStandardOutput "$root\logs\app.log" -RedirectStandardError "$root\logs\app-error.log"
  Remove-Item Env:DATABASE_URL
  foreach ($i in 1..40) { Start-Sleep -Milliseconds 500; if (Get-NetTCPConnection -LocalPort 3000 -State Listen -ErrorAction SilentlyContinue) { break } }
}
Start-Process 'http://localhost:3000/connexion'
