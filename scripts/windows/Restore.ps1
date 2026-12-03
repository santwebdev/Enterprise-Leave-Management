param([Parameter(Mandatory = $true)][string]$BackupFile)
. "$PSScriptRoot\Common.ps1"
# Resolve before changing directory so relative paths follow the caller's location.
$ResolvedBackup = (Resolve-Path -LiteralPath $BackupFile).Path
Push-Location $ProjectRoot
try {
    Test-NodeInstallation
    Invoke-Npm -NpmArguments @('run', 'restore', '--', $ResolvedBackup)
} finally { Pop-Location }
