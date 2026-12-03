<#
  FoodFlow - one-click live deploy of the Phase 1 security release (run on the owner's Windows PC).

    powershell -ExecutionPolicy Bypass -File D:\FoodFlow\scripts\deploy_live.ps1

  1. Asks you to pick the AWS key file (.pem) in a normal file window.
  2. Uploads the release + deploy script to the server.
  3. Finds the running app (pm2) and shows you its name and folder; nothing changes until you type Y.
  4. Runs deploy_server.sh: verified backup of the live DB under a NEW name, code backup,
     new code, restart, health check, automatic rollback if the health check fails.
#>
param(
  [string]$ServerHost = '13.211.173.81',
  [string]$User = 'ubuntu',
  [string]$Release = 'D:\FoodFlow_backups\releases\foodflow-phase1-security.tar.gz',
  [string]$DeployScript = 'D:\FoodFlow\scripts\deploy_server.sh'
)
$ErrorActionPreference = 'Stop'

foreach ($f in @($Release, $DeployScript)) {
  if (-not (Test-Path $f)) { throw "File not found: $f" }
}

# 1. Pick the key file
Add-Type -AssemblyName System.Windows.Forms
$dlg = New-Object System.Windows.Forms.OpenFileDialog
$dlg.Title = 'Select your AWS server key (.pem)'
$dlg.Filter = 'Server key (*.pem;*.key)|*.pem;*.key|All files (*.*)|*.*'
$dlg.InitialDirectory = Join-Path $env:USERPROFILE 'Downloads'
if ($dlg.ShowDialog() -ne [System.Windows.Forms.DialogResult]::OK) { Write-Host 'No key selected. Stopped.'; exit 1 }

# OpenSSH refuses keys other users can read: use a private temporary copy (your original file is not changed)
$key = Join-Path $env:TEMP ("ff_deploy_key_" + [guid]::NewGuid().ToString('N') + '.pem')
Copy-Item $dlg.FileName $key
icacls $key /inheritance:r /grant:r "$($env:USERNAME):R" | Out-Null

$target = "$User@$ServerHost"
$sshOpts = @('-i', $key, '-o', 'StrictHostKeyChecking=accept-new', '-o', 'ConnectTimeout=20')

try {
  Write-Host "`n== 1/3 Uploading release to $target ..." -ForegroundColor Cyan
  & scp @sshOpts $Release $DeployScript "${target}:~/"
  if ($LASTEXITCODE -ne 0) { throw 'Upload failed (check the key file and that the server is running).' }

  Write-Host "`n== 2/3 Finding the running app on the server ..." -ForegroundColor Cyan
  $detect = @'
J=$(pm2 jlist 2>/dev/null || true)
[ -z "$J" ] || [ "$J" = "[]" ] && J=$(sudo -n pm2 jlist 2>/dev/null || true)
echo "$J" | node -e '
let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{
  let a=[];try{a=JSON.parse(s)}catch(e){}
  const p=a.find(x=>/backend[\\/]server\.js$/.test((x.pm2_env||{}).pm_exec_path||""));
  if(!p){console.log("NOTFOUND");return}
  const path=require("path");
  console.log("NAME="+p.name);
  console.log("DIR="+path.dirname(path.dirname(p.pm2_env.pm_exec_path)));
});'
'@
  $out = ($detect -replace "`r", '') | & ssh @sshOpts $target 'bash -s'
  if ($LASTEXITCODE -ne 0 -or ($out -join "`n") -match 'NOTFOUND' -or -not ($out -match '^NAME=')) {
    throw "Could not find the app in pm2 on the server. Output:`n$($out -join "`n")"
  }
  $name = (($out | Where-Object { $_ -like 'NAME=*' }) -replace '^NAME=', '').Trim()
  $dir = (($out | Where-Object { $_ -like 'DIR=*' }) -replace '^DIR=', '').Trim()

  Write-Host "`nFound app '$name' in folder '$dir'." -ForegroundColor Yellow
  $ok = Read-Host 'Deploy the security update to this app now? A database backup is taken first. Type Y to continue'
  if ($ok -ne 'Y' -and $ok -ne 'y') { Write-Host 'Stopped. Nothing was changed on the server.'; exit 1 }

  Write-Host "`n== 3/3 Backing up the live database and deploying ..." -ForegroundColor Cyan
  & ssh @sshOpts $target "PM2_NAME='$name' bash ~/deploy_server.sh '$dir' ~/foodflow-phase1-security.tar.gz"
  if ($LASTEXITCODE -ne 0) { throw 'Deploy did not finish (the old code was restored if the health check failed). Copy the output above to Claude.' }

  Write-Host "`nDone. Next: create your Super Admin account:" -ForegroundColor Green
  Write-Host "  ssh -i <key> $target `"cd '$dir' && node scripts/create_super_admin.js --email you@example.com --name 'Your Name'`""
}
finally {
  Remove-Item $key -Force -ErrorAction SilentlyContinue
}

