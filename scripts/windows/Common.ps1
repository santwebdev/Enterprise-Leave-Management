$ErrorActionPreference = 'Stop'
$ProjectRoot = Split-Path (Split-Path $PSScriptRoot -Parent) -Parent

function Get-StartupTaskName {
    # Distinguish separate installations without putting account details in task names.
    $Hasher = [System.Security.Cryptography.SHA256]::Create()
    try {
        $Bytes = [System.Text.Encoding]::UTF8.GetBytes($ProjectRoot.ToLowerInvariant())
        $Suffix = ([System.BitConverter]::ToString($Hasher.ComputeHash($Bytes))).Replace('-', '').Substring(0, 12)
        return "LeaveManagement-$Suffix"
    } finally { $Hasher.Dispose() }
}

function Test-NodeInstallation {
    if (-not (Get-Command node.exe -ErrorAction SilentlyContinue)) {
        throw 'Install Node.js 24 LTS for Windows, reopen PowerShell, and try again. https://nodejs.org/en/download'
    }
    $NodeVersion = [version]((& node.exe -p 'process.versions.node').Trim())
    if (-not (($NodeVersion.Major -eq 24) -or (($NodeVersion.Major -eq 22) -and ($NodeVersion -ge [version]'22.12.0')))) {
        throw "Use Node.js 24 LTS (recommended) or Node.js 22.12+. Detected $NodeVersion."
    }
    if (-not (Get-Command npm.cmd -ErrorAction SilentlyContinue)) { throw 'npm.cmd was not found. Reinstall Node.js with npm enabled.' }
}

function Invoke-Npm {
    param([string[]]$NpmArguments)
    & npm.cmd @NpmArguments
    if ($LASTEXITCODE -ne 0) { throw "npm $($NpmArguments -join ' ') failed (exit $LASTEXITCODE)." }
}
