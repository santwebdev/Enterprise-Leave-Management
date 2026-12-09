# Register only when explicitly run on the intended Windows host.
[CmdletBinding(SupportsShouldProcess = $true)]
param()

. "$PSScriptRoot\Common.ps1"
Push-Location $ProjectRoot
try {
    Test-NodeInstallation
    if (-not (Test-Path '.env')) { throw 'Run Setup.ps1 first.' }
    if (-not (Test-Path 'dist\server\index.js')) { throw 'Run npm.cmd run build first.' }
    $TaskName = Get-StartupTaskName
    if (Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue) {
        throw "Startup task $TaskName already exists. Run Remove-Startup.ps1 before reinstalling."
    }
    $Account = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name
    $PowerShell = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
    $Arguments = '-NoProfile -NonInteractive -File "{0}\scripts\windows\Start.ps1" -LogToFile' -f $ProjectRoot
    $Action = New-ScheduledTaskAction -Execute $PowerShell -Argument $Arguments -WorkingDirectory $ProjectRoot
    $Trigger = New-ScheduledTaskTrigger -AtLogOn -User $Account
    $Principal = New-ScheduledTaskPrincipal -UserId $Account -LogonType Interactive -RunLevel Limited
    $Settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -MultipleInstances IgnoreNew -ExecutionTimeLimit ([TimeSpan]::Zero)
    if ($PSCmdlet.ShouldProcess($TaskName, 'Register application startup at current-user logon')) {
        Register-ScheduledTask -TaskName $TaskName -Action $Action -Trigger $Trigger -Principal $Principal -Settings $Settings -Description "Leave Management in $ProjectRoot" | Out-Null
        Write-Host "Installed $TaskName for $Account. It starts at your next logon."
        Write-Host 'Startup logs are in logs\. Verify startup after signing out and signing back in.'
    }
} finally { Pop-Location }
