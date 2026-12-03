<#
.SYNOPSIS
  Daily AWS Complete Master Project ZIP Sync & Rotation for Townside Cafe.
  Downloads the complete Master Project ZIP (code, POS, Mobile App, QR Menu, all media/uploads,
  docs/AI prompts, and verified atomic live SQLite DB) from https://townsidecafe.in/api/backup/download-daily-latest
  into D:\Townside Cafe\_backups\daily_latest\, verifies ZIP & SQLite integrity, and deletes older daily files.
#>
param(
  [string]$DownloadUrl = 'https://townsidecafe.in/api/backup/download-daily-latest',
  [string]$BackupRoot = 'D:\Townside Cafe\_backups\daily_latest'
)

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem

New-Item -ItemType Directory -Force -Path $BackupRoot | Out-Null
$today = (Get-Date).ToString('yyyy-MM-dd')
$zipTarget = Join-Path $BackupRoot "Townside_Cafe_MASTER_FULL_$today.zip"
$zipTemp = "$zipTarget.tmp"
$dbTemp = Join-Path $BackupRoot "_verify_db_$today.db"

Write-Output "[$today] Downloading Complete Master Project ZIP from AWS..."
curl.exe -fL --retry 2 --max-time 300 $DownloadUrl -o $zipTemp
if ($LASTEXITCODE -ne 0 -or !(Test-Path $zipTemp) -or (Get-Item $zipTemp).Length -lt 1000000) {
  Remove-Item $zipTemp -Force -ErrorAction SilentlyContinue
  throw "Master ZIP download failed or incomplete"
}

# Verify ZIP structure and embedded backend/cafe.db integrity before deleting yesterday's ZIP
$z = [System.IO.Compression.ZipFile]::OpenRead($zipTemp)
try {
  $dbEntry = $z.GetEntry('Townside_Cafe_Master/backend/cafe.db')
  if (-not $dbEntry) {
    throw "Master ZIP missing Townside_Cafe_Master/backend/cafe.db"
  }
  [System.IO.Compression.ZipFileExtensions]::ExtractToFile($dbEntry, $dbTemp, $true)
} finally {
  $z.Dispose()
}

$verifyOut = node -e "const D=require('D:/Townside Cafe/node_modules/better-sqlite3'); const db=new D('$($dbTemp.Replace('\','/'))',{readonly:true}); const r=db.pragma('integrity_check'); db.close(); console.log(r[0]?.integrity_check || '');"
Remove-Item $dbTemp -Force -ErrorAction SilentlyContinue
if ($verifyOut.Trim() -notmatch '^ok$') {
  Remove-Item $zipTemp -Force -ErrorAction SilentlyContinue
  throw "SQLite integrity_check inside Master ZIP failed: $verifyOut"
}

Move-Item $zipTemp $zipTarget -Force

# Remove older daily ZIP/DB files (purana hat jaye) only after today's Master ZIP is verified
Get-ChildItem $BackupRoot -File | Where-Object { $_.FullName -ne $zipTarget -and ($_.Extension -in '.zip','.db') } | Remove-Item -Force -ErrorAction SilentlyContinue

$mb = [Math]::Round((Get-Item $zipTarget).Length / 1MB, 2)
Write-Output "[$today] Daily Complete Master ZIP synced & verified: $zipTarget ($mb MB)"
