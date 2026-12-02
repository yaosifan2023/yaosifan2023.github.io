$ErrorActionPreference = 'Stop'
$cache = Join-Path $PSScriptRoot 'cache'
$profile = Join-Path $cache 'browser-profile'
$browserCache = Join-Path $cache 'browser-cache'
$browser = @(
    "${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe",
    "$env:ProgramFiles\Microsoft\Edge\Application\msedge.exe",
    "$env:ProgramFiles\Google\Chrome\Application\chrome.exe"
) | Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1
if (-not $browser) {
    throw '未找到 Microsoft Edge 或 Google Chrome。'
}
& $browser "--user-data-dir=$profile" "--disk-cache-dir=$browserCache" 'http://127.0.0.1:8765/'

