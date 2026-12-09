/**
 * PowerShell fragment shared by the Windows installer probe: enumerate, stop and wait for every
 * Pressay process, and explain a timeout well enough that nobody has to rerun the gate to learn why.
 *
 * Timeout budget: a forced stop normally completes in well under a second. Third-party security
 * suites with kernel drivers (Huorong's sysdiag, for example) were measured delaying the final exit
 * of a killed process by 7–25 seconds while they scan it, which made the former 15 second budget
 * fail intermittently. 40 seconds covers the slowest observed delay with margin; the probe's
 * overall 480 second budget still bounds the worst case of all four waits timing out.
 */
export const WINDOWS_PROCESS_STOP_TIMEOUT_SECONDS = 40;

/**
 * Security products known to hold handles to processes they watch and to delay process exit.
 * Seeing one of them next to a stop timeout is the most likely explanation, so the timeout names
 * whichever are running.
 */
export const WINDOWS_INTERFERING_SECURITY_PROCESSES = Object.freeze([
  'HipsDaemon',
  'HipsTray',
  'usysdiag',
  'wsctrlsvc',
  '360Tray',
  'ZhuDongFangYu',
  'QQPCRTP',
  'QQPCTray',
  'kxetray',
  'kxescore',
]);

/**
 * Lists processes (other than the target and this one) holding a handle to the target process
 * object. Requires the kernel object addresses that NtQuerySystemInformation only exposes to
 * administrators on recent Windows builds; callers report the failure reason instead of guessing.
 */
const HANDLE_HOLDERS_SOURCE = String.raw`
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices;

public static class PressayHandleHolders {
  [DllImport("ntdll.dll")]
  static extern int NtQuerySystemInformation(int informationClass, IntPtr buffer, int length, out int returned);
  [DllImport("kernel32.dll", SetLastError = true)]
  static extern IntPtr OpenProcess(uint access, bool inherit, int processId);
  [DllImport("kernel32.dll")]
  static extern bool CloseHandle(IntPtr handle);

  [StructLayout(LayoutKind.Sequential)]
  struct Entry {
    public IntPtr Object;
    public UIntPtr ProcessId;
    public UIntPtr Handle;
    public uint GrantedAccess;
    public ushort BackTraceIndex;
    public ushort ObjectTypeIndex;
    public uint Attributes;
    public uint Reserved;
  }

  public static int[] Find(int targetProcessId) {
    IntPtr own = OpenProcess(0x1000, false, targetProcessId);
    if (own == IntPtr.Zero) throw new Exception("open_process_failed:" + Marshal.GetLastWin32Error());
    try {
      int length = 1 << 20;
      while (true) {
        IntPtr buffer = Marshal.AllocHGlobal(length);
        try {
          int returned;
          int status = NtQuerySystemInformation(64, buffer, length, out returned);
          if (status == unchecked((int)0xC0000004)) {
            length = Math.Max(length * 2, returned + 65536);
            continue;
          }
          if (status != 0) throw new Exception("handle_query_failed:0x" + status.ToString("X8"));
          long count = Marshal.ReadIntPtr(buffer).ToInt64();
          int size = Marshal.SizeOf(typeof(Entry));
          IntPtr first = IntPtr.Add(buffer, IntPtr.Size * 2);
          int self = Process.GetCurrentProcess().Id;
          IntPtr target = IntPtr.Zero;
          for (long index = 0; index < count; index++) {
            Entry entry = (Entry)Marshal.PtrToStructure(IntPtr.Add(first, (int)(index * size)), typeof(Entry));
            if ((int)entry.ProcessId.ToUInt64() == self && entry.Handle.ToUInt64() == (ulong)own.ToInt64()) {
              target = entry.Object;
              break;
            }
          }
          if (target == IntPtr.Zero) throw new Exception("object_address_unavailable");
          List<int> holders = new List<int>();
          for (long index = 0; index < count; index++) {
            Entry entry = (Entry)Marshal.PtrToStructure(IntPtr.Add(first, (int)(index * size)), typeof(Entry));
            int holder = (int)entry.ProcessId.ToUInt64();
            if (entry.Object == target && holder != self && holder != targetProcessId && !holders.Contains(holder))
              holders.Add(holder);
          }
          return holders.ToArray();
        } finally {
          Marshal.FreeHGlobal(buffer);
        }
      }
    } finally {
      CloseHandle(own);
    }
  }
}
`;

/** PowerShell functions: Get-PressayLiveProcesses, Stop-PressayProcesses, Wait-ProcessesStopped. */
export function windowsProcessWaitPowerShell() {
  const securityNames = WINDOWS_INTERFERING_SECURITY_PROCESSES.map((name) => `'${name}'`).join(',');
  return String.raw`
$pressayStopTimeoutSeconds = ${WINDOWS_PROCESS_STOP_TIMEOUT_SECONDS}
$pressayInterferingSecurityProcesses = @(${securityNames})

function Get-PressayLiveProcesses {
  # Only processes that are actually running are counted. Get-Process will include zombie process objects that have been terminated but whose handles are still held.
  # (Probe uses it for its own purposes - PassThru holds the main process handle), using it to reset the status will still time out after the process has already exited.
  @(Get-CimInstance Win32_Process | Where-Object { $_.Name -match '^(Pressay|pressay-windows-helper)' })
}

# The targets of the kill commands must be from the same set of enumerations: Get-Process can only kill Pressay and pressay-windows-helper based on exact process names.
# And wait for the number of active processes to match the rules. Once there is a discrepancy between the two sides, the one that hasn't been killed will have to wait for itself to exit.
function Stop-PressayProcesses {
  Get-PressayLiveProcesses | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
}

function Format-PressayProcess($Process) {
  $Process.Name + '#' + $Process.ProcessId + '<' + $Process.ParentProcessId + '@' + $Process.CreationDate.ToString('HH:mm:ss')
}

# Names every process holding a handle to the lingering one; a failure to look is reported, never hidden.
function Get-PressayHandleHolders([int]$ProcessId) {
  try {
    if (-not ('PressayHandleHolders' -as [type])) {
      Add-Type -TypeDefinition @'
${HANDLE_HOLDERS_SOURCE}
'@
    }
    $holders = @([PressayHandleHolders]::Find($ProcessId) | ForEach-Object {
      $holder = Get-CimInstance Win32_Process -Filter "ProcessId = $_" -ErrorAction SilentlyContinue
      if ($null -eq $holder) { '?#' + $_ } else { $holder.Name + '#' + $_ }
    })
    return ($holders -join '|')
  } catch {
    return ('unknown:' + $_.Exception.Message)
  }
}

function Get-PressayInterferingSecurityProcesses {
  @(Get-Process -Name $pressayInterferingSecurityProcesses -ErrorAction SilentlyContinue |
    ForEach-Object { $_.ProcessName + '#' + $_.Id })
}

function Wait-ProcessesStopped([string]$Label, [int]$Seconds = $pressayStopTimeoutSeconds) {
  $script:lastLiveSnapshot = @()
  try {
    Wait-Until {
      $now = @(Get-PressayLiveProcesses)
      if ($now.Count -gt 0) { $script:lastLiveSnapshot = @($now | ForEach-Object { Format-PressayProcess $_ }) }
      $now.Count -eq 0
    } $Seconds $Label
  } catch {
    # Only true hypervisors report alarms; any errors thrown by the enumeration itself ($ErrorActionPreference = 'Stop' under CIM)
    # Non-terminating errors will be converted into exceptions. They must be passed through unchanged; otherwise, they may be misreported as "timeouts but no active processes remaining".
    if ($_.Exception.Message -ne "timeout:$Label") {
      throw "process_enumeration_failed:$($Label):$($_.Exception.Message)"
    }
    # A timeout names who is left (PID, parent, birth time: slow exit vs relaunch), whether the
    # process object has already exited, who still holds a handle to it, and which known security
    # products are running, so the cause is readable from this one line.
    $live = @(Get-PressayLiveProcesses | ForEach-Object {
      (Format-PressayProcess $_) + ' holders=' + (Get-PressayHandleHolders $_.ProcessId) })
    $handles = @(Get-Process Pressay,pressay-windows-helper -ErrorAction SilentlyContinue | ForEach-Object {
      $exited = try { [string]$_.HasExited } catch { '?' }
      $_.ProcessName + '#' + $_.Id + ' exited=' + $exited })
    $security = Get-PressayInterferingSecurityProcesses
    throw "timeout:$($Label):after=$($Seconds)s live=[$($live -join ',')] handles=[$($handles -join ',')] last=[$($script:lastLiveSnapshot -join ',')] security=[$($security -join ',')]"
  }
}
`;
}
