$ErrorActionPreference = 'Stop'
$repo = Split-Path -Parent $PSScriptRoot
Set-Location $repo

$env:VITE_APP_VARIANT = 'phone'
npm run build
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

python -X utf8 -c @"
import os, zipfile
os.makedirs('windows/SibaoCinema.Windows/Assets', exist_ok=True)
with zipfile.ZipFile('windows/SibaoCinema.Windows/Assets/www.zip', 'w', zipfile.ZIP_DEFLATED, compresslevel=9) as zf:
    for r, _, files in os.walk('dist'):
        for fn in files:
            full = os.path.join(r, fn)
            rel = os.path.relpath(full, 'dist').replace('\\', '/')
            zf.write(full, rel)
"@
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

Set-Location "$repo\windows\SibaoCinema.Windows"
dotnet publish -c Release -r win-x64 --self-contained false -p:PublishSingleFile=true -p:IncludeNativeLibrariesForSelfExtract=true -p:DebugType=none -p:DebugSymbols=false -o "$repo\windows\dist"
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

Remove-Item "$repo\windows\dist\*.xml" -ErrorAction SilentlyContinue
Write-Host "[OK] Windows EXE ready: $repo\windows\dist\四宝影院.exe"
