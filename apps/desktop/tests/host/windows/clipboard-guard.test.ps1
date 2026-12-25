# Runs only inside the guarded Windows helper gate, never on the user's host.
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot '..\..\..\scripts\verification\windows-clipboard-guard.ps1')

foreach ($empty in @($false, $true)) {
  foreach ($outcome in @('success', 'failure', 'timeout')) {
    [System.Windows.Forms.Clipboard]::Clear()
    if (-not $empty) {
      $fixture = New-Object System.Windows.Forms.DataObject
      $fixture.SetData('UnicodeText', $false, 'original clipboard fixture')
      $fixture.SetData('HTML Format', $false, '<b>original clipboard fixture</b>')
      $fixture.SetData('Rich Text Format', $false, '{\rtf1 original clipboard fixture}')
      $image = New-Object System.Drawing.Bitmap(2, 2)
      $image.SetPixel(0, 0, [Drawing.Color]::Red)
      $fixture.SetData('Bitmap', $false, $image)
      $fixture.SetData('PressayProbeBytes', $false, [IO.MemoryStream]::new([byte[]]@(1, 2, 3, 255)))
      [System.Windows.Forms.Clipboard]::SetDataObject($fixture, $true)
      # Allow OLE to publish the custom stream before the worker snapshots it.
      Start-Sleep -Milliseconds 200
      $published = [System.Windows.Forms.Clipboard]::GetDataObject().GetData('PressayProbeBytes', $false)
      if ($null -eq $published -or [Convert]::ToBase64String($published.ToArray()) -cne 'AQID/w==') {
        throw 'Clipboard binary fixture was not published intact.'
      }
    }
    $readyPath = Join-Path $env:TEMP ('pressay-clipboard-guard-' + [Guid]::NewGuid().ToString('N'))
    $script = '$ErrorActionPreference = "Stop"; $ProgressPreference = "SilentlyContinue";' + "Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.Clipboard]::SetText('pressay-windows-probe-clipboard');"
    $script += '$descendant = Start-Process powershell.exe -ArgumentList "-NoProfile -NonInteractive -Command Start-Sleep -Seconds 60" -PassThru;'
    $script += "[IO.File]::WriteAllText('" + $readyPath.Replace("'", "''") + "', [string]`$descendant.Id);"
    if ($outcome -eq 'failure') { $script += 'exit 7' }
    if ($outcome -eq 'timeout') { $script += 'Start-Sleep -Seconds 60' }
    # An acknowledgement proves that even the timeout worker actually changed the clipboard.
    $encoded = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($script))
    $timeout = if ($outcome -eq 'timeout') { 200 } else { 30000 }
    $timedOut = $false
    $code = $null
    try {
      $code = Invoke-ClipboardGuardedProcess -Executable 'powershell.exe' -Arguments (
        '-NoProfile -NonInteractive -STA -EncodedCommand ' + $encoded
      ) -TimeoutMs $timeout -ReadyPath $readyPath
    } catch {
      if ($_.Exception.Message -notlike '*Clipboard probe timed out*') { throw }
      $timedOut = $true
    }
    $mutated = Test-Path -LiteralPath $readyPath
    if ($mutated) {
      $descendantId = [int](Get-Content -LiteralPath $readyPath -Raw)
      $descendant = Get-Process -Id $descendantId -ErrorAction SilentlyContinue
      try {
        # Windows can retain a terminated process object while another handle is open.
        if ($null -ne $descendant -and -not $descendant.HasExited) {
          throw ('Descendant still running after ' + $outcome + '; empty=' + $empty)
        }
      } finally {
        if ($null -ne $descendant) { $descendant.Dispose() }
      }
    }
    Remove-Item -LiteralPath $readyPath -Force -ErrorAction SilentlyContinue
    if (-not $mutated) { throw 'Worker did not reach clipboard mutation.' }
    if (($outcome -eq 'timeout') -ne $timedOut) { throw 'Timeout outcome mismatch.' }
    if ($outcome -eq 'success' -and $code -ne 0) { throw 'Success outcome mismatch.' }
    if ($outcome -eq 'failure' -and $code -ne 7) { throw 'Failure exit code lost.' }
    Start-Sleep -Milliseconds 200
    $restored = [System.Windows.Forms.Clipboard]::GetDataObject()
    if ($empty) {
      if ($null -ne $restored -and $restored.GetFormats($false).Length -ne 0) { throw 'Empty clipboard not restored.' }
    } else {
      foreach ($format in $fixture.GetFormats($false)) {
        $actual = $restored.GetData($format, $false)
        $expected = $fixture.GetData($format, $false)
        if ($expected -is [Drawing.Image]) {
          if ($actual.Width -ne 2 -or $actual.Height -ne 2 -or $actual.GetPixel(0, 0).ToArgb() -ne $expected.GetPixel(0, 0).ToArgb()) {
            throw 'Clipboard image not restored.'
          }
        } elseif ($expected -is [IO.MemoryStream]) {
          if ([Convert]::ToBase64String($actual.ToArray()) -cne [Convert]::ToBase64String($expected.ToArray())) {
            throw 'Clipboard binary format not restored.'
          }
        } elseif ($actual -cne $expected) {
          throw ('Clipboard format not restored: ' + $format)
        }
      }
    }
  }
}
Write-Output '[pressay] Clipboard cleanup: success/failure/timeout x multi-format/empty passed.'
