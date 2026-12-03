<#
.SYNOPSIS
  Registers a Windows Scheduled Task that runs daily_aws_sync.ps1 every night at 23:57
  (and at logon if missed) so AWS backups stay synced to PC even if browsers are closed.
#>
$taskName = 'TownsideCafeDailyAwsBackup'
$scriptPath = 'D:\Townside Cafe\scripts\daily_aws_sync.ps1'

$action = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$scriptPath`""
$triggerNight = New-ScheduledTaskTrigger -Daily -At '11:57PM'
$triggerLogon = New-ScheduledTaskTrigger -AtLogOn
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries

Register-ScheduledTask -TaskName $taskName -Action $action -Trigger @($triggerNight, $triggerLogon) -Settings $settings -Description 'Daily Townside Cafe AWS EOD backup sync & old file rotation' -Force
Write-Output "Scheduled task '$taskName' registered (runs daily at 23:57 + on logon if missed)."
