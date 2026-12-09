param([switch]$LogToFile)

. "$PSScriptRoot\Common.ps1"
Push-Location $ProjectRoot
$TranscriptStarted = $false
try {
    Test-NodeInstallation
    if (-not (Test-Path '.env')) { throw 'Run Setup.ps1 first.' }
    if (-not (Test-Path 'dist\server\index.js')) { throw 'Build is missing. Run npm.cmd run build first.' }
    if ($LogToFile) {
        New-Item -ItemType Directory -Path 'logs' -Force | Out-Null
        Start-Transcript -Path (Join-Path $ProjectRoot ("logs\startup-{0}.log" -f (Get-Date -Format 'yyyyMMdd-HHmmss-fff'))) | Out-Null
        $TranscriptStarted = $true
    }
    Write-Host 'Starting Leave Management. Keep this window open; press Ctrl+C to stop.'
    Invoke-Npm -NpmArguments @('start')
} finally {
    if ($TranscriptStarted) { Stop-Transcript | Out-Null }
    Pop-Location
}
