# ASCII-only for Windows PowerShell 5.1. Dot-source from an STA supervisor.
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing

# Create suspended, attach to a kill-on-close job, then resume: no child can escape
# cleanup by outliving a crashing worker. See Microsoft Learn: Job Objects.
Add-Type -TypeDefinition @'
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
public static class PressayProbeProcess {
  [StructLayout(LayoutKind.Sequential)] struct BasicLimits {
    public long ProcessTime, JobTime;
    public uint Flags;
    public UIntPtr MinWorkingSet, MaxWorkingSet;
    public uint ActiveProcessLimit;
    public UIntPtr Affinity;
    public uint Priority, Scheduling;
  }
  [StructLayout(LayoutKind.Sequential)] struct ExtendedLimits {
    public BasicLimits Basic;
    public ulong ReadOps, WriteOps, OtherOps, ReadBytes, WriteBytes, OtherBytes;
    public UIntPtr ProcessMemory, JobMemory, PeakProcessMemory, PeakJobMemory;
  }
  [StructLayout(LayoutKind.Sequential)] struct Accounting {
    public long UserTime, KernelTime, PeriodUserTime, PeriodKernelTime;
    public uint Faults, TotalProcesses, ActiveProcesses, TerminatedProcesses;
  }
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)] struct Startup {
    public int Size;
    public string Reserved, Desktop, Title;
    public uint X, Y, Width, Height, XChars, YChars, Fill, Flags;
    public ushort Show, ReservedSize;
    public IntPtr ReservedData, Input, Output, Error;
  }
  [StructLayout(LayoutKind.Sequential)] struct ProcessInfo {
    public IntPtr Process, Thread;
    public uint ProcessId, ThreadId;
  }
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  static extern IntPtr CreateJobObject(IntPtr attributes, string name);
  [DllImport("kernel32.dll", SetLastError = true)]
  static extern bool SetInformationJobObject(IntPtr job, int kind, ref ExtendedLimits limits, uint size);
  [DllImport("kernel32.dll", SetLastError = true)]
  static extern bool QueryInformationJobObject(IntPtr job, int kind, out Accounting info, uint size, IntPtr length);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  static extern bool CreateProcess(string app, StringBuilder command, IntPtr pa, IntPtr ta,
    bool inherit, uint flags, IntPtr environment, string directory, ref Startup startup, out ProcessInfo info);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);
  [DllImport("kernel32.dll", SetLastError = true)] static extern uint ResumeThread(IntPtr thread);
  [DllImport("ole32.dll")] static extern int CoWaitForMultipleHandles(uint flags, uint timeout, uint count, IntPtr[] handles, out uint index);
  static uint WaitWithMessages(IntPtr handle, uint timeout) {
    uint index;
    int result = CoWaitForMultipleHandles(0x18, timeout, 1, new IntPtr[] { handle }, out index);
    if (result == 0) return 0;
    if (result == unchecked((int)0x80010115)) return 258;
    Marshal.ThrowExceptionForHR(result);
    return UInt32.MaxValue;
  }
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool GetExitCodeProcess(IntPtr process, out uint code);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool TerminateProcess(IntPtr process, uint code);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool TerminateJobObject(IntPtr job, uint code);
  [DllImport("kernel32.dll")] static extern IntPtr GetStdHandle(int kind);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);
  static void Check(bool ok) { if (!ok) throw new Win32Exception(Marshal.GetLastWin32Error()); }
  public static int Run(string executable, string arguments, int timeoutMs, string readyPath) {
    IntPtr job = CreateJobObject(IntPtr.Zero, null);
    Check(job != IntPtr.Zero);
    ProcessInfo worker = new ProcessInfo();
    bool assigned = false;
    try {
      ExtendedLimits limits = new ExtendedLimits();
      limits.Basic.Flags = 0x2000; // JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
      Check(SetInformationJobObject(job, 9, ref limits, (uint)Marshal.SizeOf(limits)));
      Startup startup = new Startup();
      startup.Size = Marshal.SizeOf(startup);
      startup.Flags = 0x100; // STARTF_USESTDHANDLES
      startup.Input = GetStdHandle(-10);
      startup.Output = GetStdHandle(-11);
      startup.Error = GetStdHandle(-12);
      Check(CreateProcess(null, new StringBuilder("\"" + executable + "\" " + arguments),
        IntPtr.Zero, IntPtr.Zero, true, 4, IntPtr.Zero, null, ref startup, out worker)); // CREATE_SUSPENDED
      Check(AssignProcessToJobObject(job, worker.Process));
      assigned = true;
      Check(ResumeThread(worker.Thread) != UInt32.MaxValue);
      if (!String.IsNullOrEmpty(readyPath)) {
        var readyDeadline = DateTime.UtcNow.AddSeconds(30);
        while (!System.IO.File.Exists(readyPath)) {
          uint readyWait = WaitWithMessages(worker.Process, 10);
          if (readyWait == 0) {
            // The acknowledgement can arrive between File.Exists and process exit.
            if (System.IO.File.Exists(readyPath)) break;
            uint earlyCode;
            Check(GetExitCodeProcess(worker.Process, out earlyCode));
            throw new Exception("Probe exited before clipboard mutation; exit code " + earlyCode + ".");
          }
          Check(readyWait == 258);
          if (DateTime.UtcNow >= readyDeadline) throw new Exception("Probe clipboard mutation acknowledgement timed out.");
        }
      }
      uint wait = WaitWithMessages(worker.Process, (uint)timeoutMs);
      if (wait == 258) throw new TimeoutException("Clipboard probe timed out; process tree terminated.");
      Check(wait == 0);
      uint code;
      Check(GetExitCodeProcess(worker.Process, out code));
      return unchecked((int)code);
    } finally {
      try {
        // Also terminate surviving descendants after a normal or failed parent exit.
        Check(TerminateJobObject(job, 1));
        if (worker.Process != IntPtr.Zero && !assigned) Check(TerminateProcess(worker.Process, 1));
        var deadline = DateTime.UtcNow.AddSeconds(10);
        Accounting info;
        do {
          Check(QueryInformationJobObject(job, 1, out info, (uint)Marshal.SizeOf(typeof(Accounting)), IntPtr.Zero));
          if (info.ActiveProcesses == 0) break;
          if (DateTime.UtcNow >= deadline) throw new Exception("Probe process tree did not stop.");
          Thread.Sleep(10);
        } while (true);
      } finally {
        CloseHandle(job);
        if (worker.Thread != IntPtr.Zero) CloseHandle(worker.Thread);
        if (worker.Process != IntPtr.Zero) CloseHandle(worker.Process);
      }
    }
  }
}
'@

function Copy-ProbeClipboard {
  $archive = New-Object System.Windows.Forms.DataObject
  $source = [System.Windows.Forms.Clipboard]::GetDataObject()
  if ($null -ne $source) {
    foreach ($format in $source.GetFormats($false)) {
      # Fail before starting the probe if any format cannot be materialized.
      $value = $source.GetData($format, $false)
      if ($null -eq $value) { throw 'Cannot archive a clipboard format; probe refused.' }
      if ($value -is [System.IO.Stream]) {
        $copy = New-Object System.IO.MemoryStream
        $position = $value.Position
        try { $value.Position = 0; $value.CopyTo($copy) } finally { $value.Position = $position }
        $copy.Position = 0
        $value = $copy
      } elseif ($value -is [System.Drawing.Image]) {
        $value = $value.Clone()
      }
      $archive.SetData($format, $false, $value)
    }
  }
  return ,$archive
}

function Restore-ProbeClipboard($Archive) {
  for ($attempt = 0; $attempt -lt 20; $attempt++) {
    try {
      if ($Archive.GetFormats($false).Length -eq 0) {
        [System.Windows.Forms.Clipboard]::Clear()
      } else {
        # Persistent copy survives the supervisor exiting.
        [System.Windows.Forms.Clipboard]::SetDataObject($Archive, $true, 2, 100)
      }
      return
    } catch {
      if ($attempt -eq 19) { throw 'Clipboard restore failed after probe cleanup.' }
      Start-Sleep -Milliseconds 100
    }
  }
}

function Invoke-ClipboardGuardedProcess {
  param(
    [string]$Executable,
    [string]$Arguments,
    [ValidateRange(1, 480000)][int]$TimeoutMs = 480000,
    [string]$ReadyPath = ''
  )
  if ([Threading.Thread]::CurrentThread.ApartmentState -ne 'STA') { throw 'Clipboard supervisor requires STA.' }
  $archive = Copy-ProbeClipboard
  try {
    return [PressayProbeProcess]::Run($Executable, $Arguments, $TimeoutMs, $ReadyPath)
  } finally {
    Restore-ProbeClipboard $archive
  }
}
