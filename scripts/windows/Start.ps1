. "$PSScriptRoot\Common.ps1"
Push-Location $ProjectRoot
try {
    Test-NodeInstallation
    if (-not (Test-Path '.env')) { throw 'Run Setup.ps1 first.' }
    if (-not (Test-Path 'dist\server\index.js')) { throw 'Build is missing. Run npm.cmd run build first.' }
    Write-Host 'Starting Leave Management. Keep this window open; press Ctrl+C to stop.'
    Invoke-Npm -NpmArguments @('start')
} finally { Pop-Location }
