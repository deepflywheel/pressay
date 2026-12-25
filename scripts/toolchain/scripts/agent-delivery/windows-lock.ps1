#requires -Version 7.0
param([string]$Mode, [string]$Payload)
$ErrorActionPreference = 'Stop'
$plan = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($Payload)) | ConvertFrom-Json
if ($Mode -eq 'verify') {
    $ancestors = @{}
    $parent = $plan.parentPid
    while ($parent -gt 0 -and !$ancestors.ContainsKey([int]$parent)) {
        $item = Get-CimInstance Win32_Process -Filter "ProcessId=$parent"
        if (!$item) { break }
        $ancestors[[int]$parent] = $item.CommandLine
        $parent = $item.ParentProcessId
    }
    foreach ($file in $plan.paths) {
        $reader = [IO.File]::Open($file, 'Open', 'Read', 'ReadWrite')
        try {
            $owner = [int]([IO.StreamReader]::new($reader).ReadToEnd())
            if (!$ancestors[$owner] -or !$ancestors[$owner].Contains("$PSCommandPath") -or
                !$ancestors[$owner].Contains(' hold ')) { throw 'Missing lock owner' }
            try {
                $writer = [IO.File]::Open($file, 'Open', 'Write', 'ReadWrite')
                $writer.Dispose()
                throw 'Stale lock'
            } catch [IO.IOException] {
                if (($_.Exception.HResult -band 65535) -ne 32) { throw }
            }
        } finally { $reader.Dispose() }
    }
    exit 0
}
if ($Mode -ne 'hold') { throw 'Unknown lock mode' }
$handles = [Collections.Generic.List[IO.FileStream]]::new()
try {
    foreach ($file in $plan.paths) {
        while ($true) {
            try {
                $handle = [IO.File]::Open($file, 'OpenOrCreate', 'ReadWrite', 'Read')
                break
            } catch [IO.IOException] {
                if (($_.Exception.HResult -band 65535) -ne 32) { throw }
                Start-Sleep -Milliseconds 120
            }
        }
        $handles.Add($handle)
        $handle.SetLength(0)
        $handle.Write([Text.Encoding]::ASCII.GetBytes([string]$PID))
        $handle.Flush()
    }
    if ($plan.timingFile) { [IO.File]::WriteAllText($plan.timingFile, [string][DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()) }
    $info = [Diagnostics.ProcessStartInfo]::new($plan.command)
    $info.UseShellExecute = $false
    $info.WorkingDirectory = (Get-Location).Path
    foreach ($arg in $plan.args) { $info.ArgumentList.Add($arg) }
    $child = [Diagnostics.Process]::Start($info)
    $child.WaitForExit()
    exit $child.ExitCode
} finally {
    foreach ($handle in $handles) { $handle.Dispose() }
}
