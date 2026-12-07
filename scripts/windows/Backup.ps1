. "$PSScriptRoot\Common.ps1"
Push-Location $ProjectRoot
try {
    Test-NodeInstallation
    Invoke-Npm -NpmArguments @('run', 'backup')
} finally { Pop-Location }
