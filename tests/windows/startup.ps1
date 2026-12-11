# Windows CI smoke test: register/inspect/remove a task without starting the app.
$ErrorActionPreference = 'Stop'
$SourceRoot = Split-Path (Split-Path $PSScriptRoot -Parent) -Parent
$TestRoot = Join-Path $env:TEMP ("Leave Management startup test " + [guid]::NewGuid().ToString('N'))
$TaskName = $null
try {
    New-Item -ItemType Directory -Path "$TestRoot\scripts\windows", "$TestRoot\dist\server" -Force | Out-Null
    # TEMP can contain an 8.3 alias (for example RUNNER~1). Windows PowerShell
    # resolves script paths to long names, so compare the same absolute form.
    # Normalize after creation so every component exists for alias expansion.
    $TestRoot = [System.IO.Path]::GetFullPath($TestRoot)
    Copy-Item "$SourceRoot\scripts\windows\*.ps1" "$TestRoot\scripts\windows"
    Set-Content "$TestRoot\.env" '# Test installation only'
    Set-Content "$TestRoot\dist\server\index.js" 'process.exit(1);'
    . "$TestRoot\scripts\windows\Common.ps1"
    $TaskName = Get-StartupTaskName
    & "$TestRoot\scripts\windows\Install-Startup.ps1" -WhatIf
    if (Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue) { throw 'WhatIf registered a task.' }
    & "$TestRoot\scripts\windows\Install-Startup.ps1"
    $Task = Get-ScheduledTask -TaskName $TaskName -ErrorAction Stop
    if ($Task.Actions[0].WorkingDirectory -ne $TestRoot) {
        throw "Working directory was not preserved. Expected '$TestRoot'; got '$($Task.Actions[0].WorkingDirectory)'."
    }
    $ExpectedArguments = '-NoProfile -NonInteractive -File "{0}\scripts\windows\Start.ps1" -LogToFile' -f $TestRoot
    if ($Task.Actions[0].Arguments -ne $ExpectedArguments) {
        throw "Startup arguments do not quote the project path correctly. Expected '$ExpectedArguments'; got '$($Task.Actions[0].Arguments)'."
    }
    if ($Task.Principal.LogonType -ne 'Interactive' -or $Task.Principal.RunLevel -ne 'Limited') { throw 'Task must use a limited interactive identity.' }
    if ($Task.Settings.ExecutionTimeLimit -ne 'PT0S' -or $Task.Settings.MultipleInstances -ne 'IgnoreNew') { throw 'Task runtime/instance settings are incorrect.' }
    $DuplicateRejected = $false
    try { & "$TestRoot\scripts\windows\Install-Startup.ps1" }
    catch { if ($_.Exception.Message -notlike '*already exists*') { throw }; $DuplicateRejected = $true }
    if (-not $DuplicateRejected) { throw 'Duplicate installation should be rejected.' }
    & "$TestRoot\scripts\windows\Remove-Startup.ps1" -WhatIf
    if (-not (Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue)) { throw 'WhatIf removed the task.' }
    & "$TestRoot\scripts\windows\Remove-Startup.ps1"
    if (Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue) { throw 'Task was not removed.' }
    & "$TestRoot\scripts\windows\Remove-Startup.ps1"
    Write-Host 'Windows startup registration/removal checks passed.'
} finally {
    if ($TaskName -and (Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue)) {
        Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false
    }
    Remove-Item $TestRoot -Recurse -Force -ErrorAction SilentlyContinue
}
