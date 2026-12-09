[CmdletBinding(SupportsShouldProcess = $true)]
param()

. "$PSScriptRoot\Common.ps1"
$TaskName = Get-StartupTaskName
$Task = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
if (-not $Task) {
    Write-Host "No startup task exists for $ProjectRoot."
    return
}
if ($Task.State -eq 'Running') {
    throw "Startup task $TaskName is running. Stop the application before removing it."
}
if ($PSCmdlet.ShouldProcess($TaskName, 'Remove application logon startup')) {
    Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false
    Write-Host "Removed $TaskName."
}
