# Point the staging stack at a new public URL (a new Quick Tunnel) without rebuilding:
# rewrites PUBLIC_URL in .env.staging and recreates only api and worker, the two
# services that read it (as BASE_URL and FRONTEND_BASE_URL).
#
#   .\deploy\staging-url.ps1 https://<name>.trycloudflare.com
param([Parameter(Mandatory)][string]$Url)
$ErrorActionPreference = 'Stop'
Set-Location (Split-Path $PSScriptRoot -Parent)

$Url = $Url.Trim().TrimEnd('/')
if ($Url -notmatch '^https?://[^/\s]+$') { throw "Expected an origin like https://name.trycloudflare.com, got '$Url'." }
if (-not (Test-Path .env.staging)) { throw ".env.staging not found (copy .env.staging.example)." }

$lines = Get-Content .env.staging
if (-not ($lines -match '^PUBLIC_URL=')) { throw "No PUBLIC_URL= line in .env.staging." }
$lines -replace '^PUBLIC_URL=.*', "PUBLIC_URL=$Url" | Set-Content .env.staging -Encoding ascii

docker compose -p bekaa3d-staging --env-file .env.staging -f docker-compose.staging.yml up -d api worker
if ($LASTEXITCODE -ne 0) { throw "docker compose up failed." }
Write-Host "PUBLIC_URL is now $Url (api and worker recreated)."
