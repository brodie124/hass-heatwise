# Build the Heatwise UI into custom_components/heatwise/www/ and (re)start the dev Home Assistant.
# Usage (from the repo root):  powershell -ExecutionPolicy Bypass -File dev/up.ps1 [-SkipBuild]
param([switch]$SkipBuild)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot

if (-not $SkipBuild) {
    Push-Location (Join-Path $root 'frontend')
    try {
        if (-not (Test-Path 'node_modules')) { npm ci; if ($LASTEXITCODE) { throw 'npm ci failed' } }
        npm run build; if ($LASTEXITCODE) { throw 'npm run build failed' }
    } finally { Pop-Location }
    Push-Location $root
    try { node scripts/build-ui.mjs; if ($LASTEXITCODE) { throw 'build-ui failed' } } finally { Pop-Location }
}

docker compose -f (Join-Path $PSScriptRoot 'docker-compose.yml') up -d
if ($LASTEXITCODE) { throw 'docker compose up failed' }
docker restart heatwise-dev-ha | Out-Null
Write-Host 'Home Assistant: http://localhost:8123   Heatwise: http://localhost:8123/heatwise/'
