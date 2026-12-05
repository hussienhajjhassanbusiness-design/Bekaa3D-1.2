# Back up the staging database (and optionally the uploads volume) to .\backups.
# The dump is written inside the postgres container to the bind-mounted /backups,
# so PowerShell never pipes the binary (5.1's `>` would re-encode and corrupt it).
# Keeps the newest 7 dumps and, with -WithUploads, the newest 3 uploads archives.
#
#   .\deploy\backup-staging.ps1 [-WithUploads]
param([switch]$WithUploads)
$ErrorActionPreference = 'Stop'
Set-Location (Split-Path $PSScriptRoot -Parent)

$stamp = Get-Date -Format 'yyyy-MM-dd_HHmm'
New-Item -ItemType Directory -Force backups | Out-Null

docker compose -p bekaa3d-staging --env-file .env.staging -f docker-compose.staging.yml `
    exec -T postgres sh -c "pg_dump -U `"`$POSTGRES_USER`" -d `"`$POSTGRES_DB`" -Fc -f /backups/bekaa3d-$stamp.dump"
if ($LASTEXITCODE -ne 0) { throw "pg_dump failed (is the staging stack running?)." }
Get-ChildItem backups\bekaa3d-*.dump | Sort-Object LastWriteTime -Descending |
    Select-Object -Skip 7 | Remove-Item
Write-Host "Database: backups\bekaa3d-$stamp.dump"

if ($WithUploads) {
    docker run --rm -v bekaa3d-staging_appdata:/d:ro -v "${PWD}\backups:/b" alpine `
        tar czf "/b/appdata-$stamp.tgz" -C /d .
    if ($LASTEXITCODE -ne 0) { throw "uploads archive failed." }
    Get-ChildItem backups\appdata-*.tgz | Sort-Object LastWriteTime -Descending |
        Select-Object -Skip 3 | Remove-Item
    Write-Host "Uploads:  backups\appdata-$stamp.tgz"
}
