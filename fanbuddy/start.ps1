param([ValidateRange(1, 65535)][int]$Port = 8765)

$ErrorActionPreference = 'Stop'
Set-Location -LiteralPath $PSScriptRoot
$cache = Join-Path $PSScriptRoot 'cache'
$temp = Join-Path $cache 'temp'
$pipCache = Join-Path $cache 'pip'
New-Item -ItemType Directory -Force -Path $temp, $pipCache | Out-Null
$env:PIP_CACHE_DIR = $pipCache
$env:TEMP = $temp
$env:TMP = $temp
$env:PYTHONDONTWRITEBYTECODE = '1'
$venv = Join-Path $PSScriptRoot '.venv'
$localPython = Join-Path $venv 'Scripts\python.exe'
if (-not (Test-Path -LiteralPath $localPython)) {
    python -m venv $venv
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
}
& $localPython -m pip show fastapi uvicorn *> $null
if ($LASTEXITCODE -ne 0) {
    & $localPython -m pip install -r requirements.txt
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
}
$keyFile = Join-Path $cache 'zhipu-key.dpapi'
if ((-not $env:FANBUDDY_ZHIPU_API_KEY) -and (Test-Path -LiteralPath $keyFile)) {
    $key = (Get-Content -LiteralPath $keyFile -Raw).Trim() | ConvertTo-SecureString
    $env:FANBUDDY_ZHIPU_API_KEY = [System.Net.NetworkCredential]::new('', $key).Password
}
& $localPython -m uvicorn app:app --host 127.0.0.1 --port $Port
exit $LASTEXITCODE


