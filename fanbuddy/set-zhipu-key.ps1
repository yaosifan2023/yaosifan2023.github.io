$ErrorActionPreference = 'Stop'
$cache = Join-Path $PSScriptRoot 'cache'
New-Item -ItemType Directory -Force -Path $cache | Out-Null
$key = Read-Host 'Zhipu API key' -AsSecureString
if ($key.Length -eq 0) { throw 'API key is empty.' }
$key | ConvertFrom-SecureString | Set-Content -Encoding ascii -LiteralPath (Join-Path $cache 'zhipu-key.dpapi')
