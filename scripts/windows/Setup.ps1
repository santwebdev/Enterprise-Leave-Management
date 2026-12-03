# Run from an interactive PowerShell terminal. No administrator privileges required.
. "$PSScriptRoot\Common.ps1"
Push-Location $ProjectRoot
try {
    Test-NodeInstallation
    if (-not (Test-Path '.env')) { Copy-Item '.env.example' '.env' }
    Invoke-Npm -NpmArguments @('ci', '--no-fund')
    Invoke-Npm -NpmArguments @('run', 'build')
    Invoke-Npm -NpmArguments @('run', 'setup')
    Write-Host 'Setup complete. Run .\scripts\windows\Start.ps1 to start the application.' -ForegroundColor Green
} finally { Pop-Location }
