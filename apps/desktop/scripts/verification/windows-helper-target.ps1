param(
  [Parameter(Mandatory = $true)][string]$Marker,
  [Parameter(Mandatory = $true)][string]$ReadyPath,
  [Parameter(Mandatory = $true)][string]$ResultPath,
  # Busy-target mode (delivery gate): when this file appears, the UI thread busy-waits 2 s.
  # Keep this script ASCII-only: Windows PowerShell 5.1 decodes BOM-less scripts with the ANSI code page.
  [string]$BusyPath = '',
  [ValidateRange(0, 1500)][int]$TraceDelayMs = 0
)

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing

# Keep the keyboard callback native: PowerShell's first event dispatch and object binding are not
# part of the target's deliberate 2-second busy period or the helper's 3-second read budget.
Add-Type -ReferencedAssemblies System.Windows.Forms,System.Drawing -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Windows.Forms;
public sealed class PressayProbeKey {
  public string key { get; set; }
  public bool control { get; set; }
  public bool alt { get; set; }
  public bool shift { get; set; }
  public bool resumed { get; set; }
  public long elapsedMs { get; set; }
  public long queuedMs { get; set; }
}
public sealed class PressayBusyInput {
  [DllImport("user32.dll")] private static extern int GetMessageTime();
  private readonly Label sink;
  private readonly List<PressayProbeKey> keys = new List<PressayProbeKey>();
  private Stopwatch clock;
  private int origin;
  public bool Resumed { get; set; }
  public long? ReadCompletedMs { get; private set; }
  public PressayBusyInput(Form form, Label sink) {
    this.sink = sink;
    form.KeyDown += OnKeyDown;
  }
  public void Begin(Stopwatch value) { origin = Environment.TickCount; clock = value; }
  public PressayProbeKey[] SnapshotKeys() { return keys.ToArray(); }
  private void OnKeyDown(object sender, KeyEventArgs value) {
    if (clock == null) return;
    if (keys.Count < 16) keys.Add(new PressayProbeKey {
      key = value.KeyCode.ToString(), control = value.Control, alt = value.Alt,
      shift = value.Shift, resumed = Resumed, elapsedMs = clock.ElapsedMilliseconds,
      queuedMs = unchecked((uint)(GetMessageTime() - origin))
    });
    if (value.Control && value.KeyCode == Keys.V) {
      sink.Text += Clipboard.GetText();
      ReadCompletedMs = clock.ElapsedMilliseconds;
      value.Handled = true;
      value.SuppressKeyPress = true;
    }
  }
}
public static class PressayProbeWindow {
  [DllImport("user32.dll")] private static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr window, IntPtr processId);
  [DllImport("kernel32.dll")] private static extern uint GetCurrentThreadId();
  [DllImport("user32.dll")] private static extern bool AttachThreadInput(uint source, uint target, bool attach);
  [DllImport("user32.dll")] private static extern bool BringWindowToTop(IntPtr window);
  [DllImport("user32.dll")] private static extern bool SetForegroundWindow(IntPtr window);
  public static void Activate(IntPtr window) {
    uint own = GetCurrentThreadId();
    uint foreground = GetWindowThreadProcessId(GetForegroundWindow(), IntPtr.Zero);
    bool attached = foreground != 0 && foreground != own && AttachThreadInput(own, foreground, true);
    try { BringWindowToTop(window); SetForegroundWindow(window); }
    finally { if (attached) AttachThreadInput(own, foreground, false); }
  }
}
'@

$clipboardBefore = 'pressay-windows-probe-clipboard'
[System.Windows.Forms.Clipboard]::SetText($clipboardBefore)

$form = New-Object System.Windows.Forms.Form
$form.Text = 'Pressay Helper Probe Target'
$form.Width = 640
$form.Height = 260
$form.StartPosition = 'CenterScreen'
$form.TopMost = $true

$busyMode = $BusyPath -ne ''
$script:busyTrace = $null
$script:traceFlushed = $false
function Write-BusyTrace {
  param([string]$TracePath = $BusyPath)
  if ($null -ne $script:busyTrace) {
    $script:busyTrace.keys = $script:busyInput.SnapshotKeys()
    $script:busyTrace.readCompletedMs = $script:busyInput.ReadCompletedMs
    if ($TraceDelayMs -gt 0 -and $script:busyTrace.resumed) { Start-Sleep -Milliseconds $TraceDelayMs }
    $script:busyTrace | ConvertTo-Json -Depth 4 -Compress | Set-Content -LiteralPath $TracePath -Encoding UTF8
  }
}
if ($busyMode) {
  # Same shape as Chromium / Electron: focus is not on a classic edit control and the app reads the
  # clipboard only when it handles Ctrl+V itself, so the helper must use the synthetic-chord path.
  $form.KeyPreview = $true
  $sink = New-Object System.Windows.Forms.Label
  $sink.Text = ''
  $sink.Dock = 'Fill'
  $sink.Font = New-Object System.Drawing.Font('Segoe UI', 16)
  $focusTarget = New-Object System.Windows.Forms.Button
  $focusTarget.Text = 'focus'
  $focusTarget.Dock = 'Bottom'
  $form.Controls.Add($sink)
  $form.Controls.Add($focusTarget)
  $script:busyInput = New-Object PressayBusyInput($form, $sink)
} else {
  $editor = New-Object System.Windows.Forms.TextBox
  $editor.Multiline = $true
  $editor.Text = 'Pressay input context fixture'
  $editor.Dock = 'Fill'
  $editor.Font = New-Object System.Drawing.Font('Segoe UI', 16)
  $form.Controls.Add($editor)
  $sink = $editor
  $focusTarget = $editor
}
$busyDone = $false
$targetReady = $false

$receivedAt = $null
$deadline = [DateTime]::UtcNow.AddSeconds(20)
$timer = New-Object System.Windows.Forms.Timer
$timer.Interval = 100
$timer.Add_Tick({
  if (-not $script:targetReady) {
    $form.Activate()
    # The background launcher has no foreground rights. Activate only this owned fixture,
    # then detach the input queues before checking actual foreground and control focus.
    [PressayProbeWindow]::Activate($form.Handle)
    [void]$focusTarget.Focus()
    if ([System.Windows.Forms.Form]::ActiveForm -ne $form -or -not $focusTarget.Focused) { return }
    if (-not $busyMode) { $editor.Select($editor.Text.Length, 0) }
    $script:targetReady = $true
    Set-Content -LiteralPath $ReadyPath -Value 'ready' -Encoding ASCII
    return
  }
  if ($busyMode -and -not $script:busyDone -and (Test-Path -LiteralPath $BusyPath)) {
    $script:busyDone = $true
    $script:busyTrace = [pscustomobject]@{
      pid = $PID
      entered = $true
      active = [System.Windows.Forms.Form]::ActiveForm -eq $form
      focused = $focusTarget.Focused
      resumed = $false
      elapsedMs = $null
      readCompletedMs = $null
      keys = @()
    }
    $script:blocked = [System.Diagnostics.Stopwatch]::StartNew()
    $script:busyInput.Begin($script:blocked)
    Write-BusyTrace
    # Ctrl+V arriving now can only queue; by the time it is handled a fixed-delay restore has long fired.
    Start-Sleep -Milliseconds 2000
    $script:busyTrace.elapsedMs = $script:blocked.ElapsedMilliseconds
    $script:busyTrace.resumed = $true
    $script:busyInput.Resumed = $true
    return
  }
  # Persist only after the paste has read the clipboard, or on explicit failure diagnostics.
  # Synchronous JSON/file work here must not run between resume and Ctrl+V processing.
  if ($busyMode -and -not $script:traceFlushed) {
    if ($null -ne $script:busyInput.ReadCompletedMs) {
      $script:traceFlushed = $true
      Write-BusyTrace
    } elseif (Test-Path -LiteralPath "$BusyPath.trace") {
      $script:traceFlushed = $true
      Write-BusyTrace -TracePath "$BusyPath.trace"
    }
  }
  # In busy mode, pasting the original clipboard is also a final outcome: report it without waiting.
  if ($sink.Text.Contains($Marker) -or ($busyMode -and $sink.Text.Contains($clipboardBefore))) {
    if ($null -eq $receivedAt) { $script:receivedAt = [DateTime]::UtcNow }
    if (([DateTime]::UtcNow - $receivedAt).TotalMilliseconds -ge 800) {
      $payload = [pscustomobject]@{
        text = $sink.Text
        clipboardBefore = $clipboardBefore
        clipboardAfter = [System.Windows.Forms.Clipboard]::GetText()
      }
      $payload | ConvertTo-Json -Compress | Set-Content -LiteralPath $ResultPath -Encoding UTF8
      $timer.Stop()
      $form.Close()
    }
    return
  }
  if ([DateTime]::UtcNow -ge $deadline) {
    [pscustomobject]@{
      text = $sink.Text
      clipboardBefore = $clipboardBefore
      clipboardAfter = [System.Windows.Forms.Clipboard]::GetText()
      timeout = $true
    } | ConvertTo-Json -Compress | Set-Content -LiteralPath $ResultPath -Encoding UTF8
    $timer.Stop()
    $form.Close()
  }
})

$form.Add_Shown({
  $form.Activate()
  $focusTarget.Focus()
  $timer.Start()
})

[System.Windows.Forms.Application]::Run($form)
