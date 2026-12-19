// Windows host tool for the desktop acceptance runner. Built on first use with the .NET Framework
// compiler that ships with Windows (C# 5), so it must run in the interactive desktop session.
//
//   host-tool tap <key> | combo <key>... | key <key> [modifier...] | repeat <key> <count> [modifier...]
//   host-tool release | state | front | away
//   host-tool seq <step>...   raw steps in order: d:<key> press, u:<key> release, w:<ms> wait
//   host-tool editor-open | editor-activate | editor-get | editor-set | editor-select <start> <length>
//   host-tool editor-end | editor-close
//   host-tool clip-get | clip-set | clip-fingerprint | clip-file <path> | clip-image <path>
//   host-tool clip-html <html file> | clip-save <directory> | sample-image <path>
//   host-tool say <voice> <wav path> [rate] | processes <image name>
//   host-tool focused          process, control type and text of the UI Automation focused element
//   host-tool activate <process name>   brings that process's main window to the front
//
// Text arguments that may hold non-ASCII characters are read from standard input as UTF-8, and
// text results are written to standard output as UTF-8.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Management;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Speech.AudioFormat;
using System.Speech.Synthesis;
using System.Text;
using System.Threading;
using System.Windows.Automation;
using System.Windows.Forms;

public static class HostTool {
  [StructLayout(LayoutKind.Sequential)] struct MOUSEINPUT { public int dx, dy; public uint mouseData, dwFlags, time; public IntPtr dwExtraInfo; }
  [StructLayout(LayoutKind.Sequential)] struct KEYBDINPUT { public ushort wVk, wScan; public uint dwFlags, time; public IntPtr dwExtraInfo; }
  [StructLayout(LayoutKind.Explicit)] struct InputUnion { [FieldOffset(0)] public MOUSEINPUT mi; [FieldOffset(0)] public KEYBDINPUT ki; }
  [StructLayout(LayoutKind.Sequential)] struct INPUT { public uint type; public InputUnion u; }
  delegate bool EnumProc(IntPtr window, IntPtr parameter);

  [DllImport("user32.dll", SetLastError = true)] static extern uint SendInput(uint count, INPUT[] inputs, int size);
  [DllImport("user32.dll")] static extern uint MapVirtualKey(uint code, uint mapType);
  [DllImport("user32.dll")] static extern short GetAsyncKeyState(int key);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr window);
  [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr window, int command);
  [DllImport("user32.dll")] static extern IntPtr GetShellWindow();
  [DllImport("user32.dll")] static extern bool AttachThreadInput(uint from, uint to, bool attach);
  [DllImport("user32.dll")] static extern IntPtr SetFocus(IntPtr window);
  [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();
  [StructLayout(LayoutKind.Sequential)] struct RECT { public int left, top, right, bottom; }
  [StructLayout(LayoutKind.Sequential)] struct GUITHREADINFO { public int size; public uint flags; public IntPtr active, focus, capture, menuOwner, moveSize, caret; public RECT caretRect; }
  [DllImport("user32.dll")] static extern bool GetGUIThreadInfo(uint thread, ref GUITHREADINFO info);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr window, StringBuilder text, int count);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr window, StringBuilder text, int count);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, out uint process);
  [DllImport("user32.dll")] static extern bool EnumChildWindows(IntPtr parent, EnumProc callback, IntPtr parameter);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr SendMessage(IntPtr window, uint message, IntPtr w, StringBuilder l);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr SendMessage(IntPtr window, uint message, IntPtr w, string l);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr SendMessage(IntPtr window, uint message, IntPtr w, IntPtr l);

  static readonly Dictionary<string, int[]> Keys = new Dictionary<string, int[]> {
    { "ralt", new[] { 0xA5, 1 } }, { "lalt", new[] { 0xA4, 0 } }, { "rshift", new[] { 0xA1, 0 } },
    { "lshift", new[] { 0xA0, 0 } }, { "lctrl", new[] { 0xA2, 0 } }, { "rctrl", new[] { 0xA3, 1 } },
    { "lwin", new[] { 0x5B, 1 } }, { "space", new[] { 0x20, 0 } }, { "escape", new[] { 0x1B, 0 } },
    { "enter", new[] { 0x0D, 0 } }, { "delete", new[] { 0x2E, 1 } }, { "home", new[] { 0x24, 1 } },
    { "end", new[] { 0x23, 1 } }, { "left", new[] { 0x25, 1 } }, { "right", new[] { 0x27, 1 } },
    { "up", new[] { 0x26, 1 } }, { "down", new[] { 0x28, 1 } },
    { "f2", new[] { 0x71, 0 } }, { "f4", new[] { 0x73, 0 } }, { "tab", new[] { 0x09, 0 } }, { "backspace", new[] { 0x08, 0 } },
  };
  static readonly string[] Modifiers = { "ralt", "lalt", "rshift", "lshift", "lctrl", "rctrl", "lwin" };

  static int[] Resolve(string name) {
    string lower = name.ToLowerInvariant();
    if (Keys.ContainsKey(lower)) return Keys[lower];
    if (lower.Length == 1) return new[] { (int)char.ToUpperInvariant(lower[0]), 0 };
    throw new ArgumentException("unknown key " + name);
  }

  static void Send(string name, bool down) {
    int[] key = Resolve(name);
    var input = new INPUT[1];
    input[0].type = 1;
    input[0].u.ki.wVk = (ushort)key[0];
    input[0].u.ki.wScan = (ushort)MapVirtualKey((uint)key[0], 0);
    input[0].u.ki.dwFlags = (down ? 0u : 2u) | (key[1] == 1 ? 1u : 0u);
    SendInput(1, input, Marshal.SizeOf(typeof(INPUT)));
  }

  // Presses the keys in order and releases them in reverse, like a hand does.
  static void Chord(IList<string> names, int holdMilliseconds) {
    foreach (string name in names) { Send(name, true); Thread.Sleep(40); }
    Thread.Sleep(holdMilliseconds);
    for (int index = names.Count - 1; index >= 0; index -= 1) { Send(names[index], false); Thread.Sleep(40); }
  }

  static string Title(IntPtr window) { var text = new StringBuilder(512); GetWindowText(window, text, 512); return text.ToString(); }

  static string ProcessName(IntPtr window) {
    uint process;
    GetWindowThreadProcessId(window, out process);
    try { return Process.GetProcessById((int)process).ProcessName; } catch (Exception) { return ""; }
  }

  static void SendRaw(ushort key, bool down) {
    var input = new INPUT[1];
    input[0].type = 1;
    input[0].u.ki.wVk = key;
    input[0].u.ki.dwFlags = down ? 0u : 2u;
    SendInput(1, input, Marshal.SizeOf(typeof(INPUT)));
  }

  // A background process may take the foreground only right after input of its own. The key sent
  // is an unassigned virtual key: an Alt tap would work too, but it opens the target's menu bar
  // and the next paste then goes to the menu.
  static bool Focus(IntPtr window, IntPtr control) {
    for (int attempt = 0; attempt < 5; attempt += 1) {
      ShowWindow(window, 9);
      SendRaw(0xE8, true);
      SendRaw(0xE8, false);
      SetForegroundWindow(window);
      Thread.Sleep(400);
      if (GetForegroundWindow() != window) continue;
      if (control != IntPtr.Zero) {
        uint process;
        uint target = GetWindowThreadProcessId(window, out process);
        uint current = GetCurrentThreadId();
        AttachThreadInput(current, target, true);
        SetFocus(control);
        AttachThreadInput(current, target, false);
      }
      return true;
    }
    return false;
  }

  static IntPtr EditorWindow() {
    foreach (Process process in Process.GetProcessesByName("notepad")) {
      if (process.MainWindowHandle != IntPtr.Zero) return process.MainWindowHandle;
    }
    return IntPtr.Zero;
  }

  static IntPtr EditorControl(IntPtr top) {
    IntPtr found = IntPtr.Zero;
    EnumChildWindows(top, delegate(IntPtr child, IntPtr parameter) {
      var name = new StringBuilder(128);
      GetClassName(child, name, 128);
      string value = name.ToString();
      if (value == "Edit" || value == "RichEditD2DPT" || value == "RICHEDIT50W") { found = child; return false; }
      return true;
    }, IntPtr.Zero);
    return found;
  }

  static IntPtr RequireEditor() {
    IntPtr top = EditorWindow();
    if (top == IntPtr.Zero) throw new InvalidOperationException("Notepad is not open");
    IntPtr control = EditorControl(top);
    if (control == IntPtr.Zero) throw new InvalidOperationException("Notepad has no text control");
    return control;
  }

  static string EditorText() {
    IntPtr control = RequireEditor();
    int length = (int)SendMessage(control, 0x000E, IntPtr.Zero, IntPtr.Zero);
    var text = new StringBuilder(length + 2);
    SendMessage(control, 0x000D, (IntPtr)(length + 1), text);
    return text.ToString();
  }

  static string ReadInput() {
    using (var reader = new StreamReader(Console.OpenStandardInput(), new UTF8Encoding(false))) return reader.ReadToEnd();
  }

  static void Write(string text) {
    byte[] bytes = new UTF8Encoding(false).GetBytes(text);
    using (Stream output = Console.OpenStandardOutput()) output.Write(bytes, 0, bytes.Length);
  }

  static string Hash(byte[] bytes) {
    using (SHA256 sha = SHA256.Create()) return BitConverter.ToString(sha.ComputeHash(bytes)).Replace("-", "").Substring(0, 16).ToLowerInvariant();
  }

  // One line per clipboard format that carries data: name, byte length, content hash.
  static string Fingerprint() {
    IDataObject data = Clipboard.GetDataObject();
    var lines = new List<string>();
    if (data == null) return "";
    foreach (string format in data.GetFormats(false)) {
      // Names in the System namespace are views .NET derives, not formats on the clipboard.
      if (format.StartsWith("System.", StringComparison.Ordinal)) continue;
      byte[] bytes = null;
      try {
        object value = data.GetData(format, false);
        var stream = value as MemoryStream;
        var text = value as string;
        var files = value as string[];
        var image = value as Image;
        if (stream != null) bytes = stream.ToArray();
        else if (text != null) bytes = Encoding.UTF8.GetBytes(text);
        else if (files != null) bytes = Encoding.UTF8.GetBytes(string.Join("\n", files));
        else if (image != null) {
          using (var buffer = new MemoryStream()) { image.Save(buffer, System.Drawing.Imaging.ImageFormat.Bmp); bytes = buffer.ToArray(); }
        }
      } catch (Exception) { bytes = null; }
      if (bytes == null || bytes.Length == 0) continue;
      // The clipboard hands back the whole memory block, which can be larger than what was
      // written. CF_HTML states its own length in the EndHTML header; cut there.
      if (format == DataFormats.Html) {
        string head = Encoding.ASCII.GetString(bytes, 0, Math.Min(bytes.Length, 120));
        var match = System.Text.RegularExpressions.Regex.Match(head, "EndHTML:(\\d+)");
        int declared;
        if (match.Success && int.TryParse(match.Groups[1].Value, out declared) && declared > 0 && declared < bytes.Length) Array.Resize(ref bytes, declared);
      }
      lines.Add(format + "\t" + bytes.Length + "\t" + Hash(bytes));
    }
    lines.Sort(StringComparer.Ordinal);
    return string.Join("\n", lines);
  }

  static string HtmlClipboardFormat(string fragment) {
    const string header = "Version:0.9\r\nStartHTML:{0:D10}\r\nEndHTML:{1:D10}\r\nStartFragment:{2:D10}\r\nEndFragment:{3:D10}\r\n";
    const string before = "<html><body><!--StartFragment-->";
    const string after = "<!--EndFragment--></body></html>";
    Encoding utf8 = Encoding.UTF8;
    int headerLength = string.Format(header, 0, 0, 0, 0).Length;
    int startFragment = headerLength + utf8.GetByteCount(before);
    int endFragment = startFragment + utf8.GetByteCount(fragment);
    int endHtml = endFragment + utf8.GetByteCount(after);
    return string.Format(header, headerLength, endHtml, startFragment, endFragment) + before + fragment + after;
  }

  [STAThread]
  public static int Main(string[] args) {
    try {
      return Run(args);
    } catch (Exception error) {
      Console.Error.WriteLine(error.Message);
      return 1;
    }
  }

  static int Run(string[] args) {
    string command = args.Length > 0 ? args[0] : "";
    var rest = new List<string>(args);
    if (rest.Count > 0) rest.RemoveAt(0);
    switch (command) {
      case "tap":
        Chord(rest, 60);
        return 0;
      case "combo":
        Chord(rest, 120);
        return 0;
      case "key": {
        var names = new List<string>(rest.GetRange(1, rest.Count - 1));
        names.Add(rest[0]);
        Chord(names, 40);
        return 0;
      }
      case "repeat": {
        var modifiers = rest.GetRange(2, rest.Count - 2);
        foreach (string modifier in modifiers) { Send(modifier, true); Thread.Sleep(30); }
        for (int count = int.Parse(rest[1]); count > 0; count -= 1) { Send(rest[0], true); Send(rest[0], false); Thread.Sleep(12); }
        foreach (string modifier in modifiers) { Send(modifier, false); Thread.Sleep(30); }
        return 0;
      }
      case "seq":
        foreach (string step in rest) {
          if (step.Length < 3 || step[1] != ':') throw new ArgumentException("bad step " + step);
          string value = step.Substring(2);
          if (step[0] == 'w') Thread.Sleep(int.Parse(value));
          else if (step[0] == 'd' || step[0] == 'u') Send(value, step[0] == 'd');
          else throw new ArgumentException("bad step " + step);
        }
        return 0;
      case "release":
        foreach (string modifier in Modifiers) Send(modifier, false);
        return 0;
      case "state": {
        var stuck = new List<string>();
        foreach (string modifier in Modifiers) if ((GetAsyncKeyState(Resolve(modifier)[0]) & 0x8000) != 0) stuck.Add(modifier);
        Write(string.Join(" ", stuck));
        return 0;
      }
      case "front": {
        IntPtr window = GetForegroundWindow();
        var info = new GUITHREADINFO();
        info.size = Marshal.SizeOf(typeof(GUITHREADINFO));
        GetGUIThreadInfo(0, ref info);
        var focusClass = new StringBuilder(128);
        if (info.focus != IntPtr.Zero) GetClassName(info.focus, focusClass, 128);
        // Process, window title, class of the control with keyboard focus, menu mode flag.
        Write(ProcessName(window) + "\t" + Title(window) + "\t" + focusClass + "\t" + ((info.flags & 0x4) != 0 ? "menu" : ""));
        return 0;
      }
      case "focused": {
        // Value pattern first (edit boxes, browser fields), then the text pattern (documents),
        // then nothing: "<<no value>>" tells the caller the element exposes no text.
        AutomationElement element = AutomationElement.FocusedElement;
        string value = "<<no value>>";
        object pattern;
        if (element.TryGetCurrentPattern(ValuePattern.Pattern, out pattern)) {
          value = ((ValuePattern)pattern).Current.Value;
        } else if (element.TryGetCurrentPattern(TextPattern.Pattern, out pattern)) {
          value = ((TextPattern)pattern).DocumentRange.GetText(-1);
        }
        string process = "";
        try { process = Process.GetProcessById(element.Current.ProcessId).ProcessName; } catch (ArgumentException) { }
        Write(process + "\t" + element.Current.ControlType.ProgrammaticName.Replace("ControlType.", "") + "\t" + value);
        return 0;
      }
      case "activate": {
        foreach (Process process in Process.GetProcessesByName(args[1])) {
          if (process.MainWindowHandle != IntPtr.Zero && Focus(process.MainWindowHandle, IntPtr.Zero)) return 0;
        }
        return 1;
      }
      case "away":
        // The shell's desktop window stands in for "some other application".
        return Focus(GetShellWindow(), IntPtr.Zero) ? 0 : 1;
      case "editor-open": {
        if (EditorWindow() == IntPtr.Zero) {
          Process.Start("notepad.exe");
          for (int wait = 0; wait < 50 && EditorWindow() == IntPtr.Zero; wait += 1) Thread.Sleep(200);
          Thread.Sleep(800);
        }
        IntPtr top = EditorWindow();
        if (top == IntPtr.Zero) throw new InvalidOperationException("Notepad did not open");
        SendMessage(RequireEditor(), 0x000C, IntPtr.Zero, "");
        return Focus(top, EditorControl(top)) ? 0 : 1;
      }
      case "editor-activate": {
        IntPtr top = EditorWindow();
        if (top == IntPtr.Zero) throw new InvalidOperationException("Notepad is not open");
        return Focus(top, EditorControl(top)) ? 0 : 1;
      }
      case "editor-get":
        Write(EditorText());
        return 0;
      case "editor-set":
        SendMessage(RequireEditor(), 0x000C, IntPtr.Zero, ReadInput());
        return 0;
      case "editor-select": {
        int start = int.Parse(rest[0]);
        SendMessage(RequireEditor(), 0x00B1, (IntPtr)start, (IntPtr)(start + int.Parse(rest[1])));
        return 0;
      }
      case "editor-end": {
        int length = EditorText().Length;
        SendMessage(RequireEditor(), 0x00B1, (IntPtr)length, (IntPtr)length);
        return 0;
      }
      case "editor-close":
        foreach (Process process in Process.GetProcessesByName("notepad")) {
          try {
            IntPtr control = EditorControl(process.MainWindowHandle);
            if (control != IntPtr.Zero) SendMessage(control, 0x000C, IntPtr.Zero, "");
            process.Kill();
          } catch (Exception) { }
        }
        return 0;
      case "clip-get":
        Write(Clipboard.ContainsText() ? Clipboard.GetText(TextDataFormat.UnicodeText) : "");
        return 0;
      case "clip-set": {
        string text = ReadInput();
        if (text.Length == 0) Clipboard.Clear(); else Clipboard.SetText(text, TextDataFormat.UnicodeText);
        return 0;
      }
      case "clip-fingerprint":
        Write(Fingerprint());
        return 0;
      case "clip-save": {
        // Writes the bytes of every stream or text format to <directory>/<format>.bin, as evidence.
        Directory.CreateDirectory(rest[0]);
        IDataObject current = Clipboard.GetDataObject();
        if (current == null) return 0;
        foreach (string format in current.GetFormats(false)) {
          object value = current.GetData(format, false);
          var stream = value as MemoryStream;
          var text = value as string;
          string file = Path.Combine(rest[0], format.Replace(' ', '_') + ".bin");
          if (stream != null) File.WriteAllBytes(file, stream.ToArray());
          else if (text != null) File.WriteAllBytes(file, Encoding.UTF8.GetBytes(text));
        }
        return 0;
      }
      case "clip-file": {
        var files = new System.Collections.Specialized.StringCollection();
        files.Add(Path.GetFullPath(rest[0]));
        Clipboard.SetFileDropList(files);
        return 0;
      }
      case "clip-image":
        using (Image image = Image.FromFile(rest[0])) Clipboard.SetImage(image);
        return 0;
      case "clip-html": {
        string html = File.ReadAllText(rest[0], Encoding.UTF8);
        var data = new DataObject();
        // CF_HTML is a terminated string; a reader that restores it writes the terminator back.
        data.SetData(DataFormats.Html, new MemoryStream(Encoding.UTF8.GetBytes(HtmlClipboardFormat(html) + "\0")));
        data.SetData(DataFormats.UnicodeText, System.Text.RegularExpressions.Regex.Replace(html, "<[^>]+>", ""));
        Clipboard.SetDataObject(data, true);
        return 0;
      }
      case "sample-image":
        using (var bitmap = new Bitmap(64, 64)) {
          using (Graphics graphics = Graphics.FromImage(bitmap)) {
            graphics.Clear(Color.SteelBlue);
            graphics.FillEllipse(Brushes.Orange, 12, 12, 40, 40);
          }
          bitmap.Save(rest[0], System.Drawing.Imaging.ImageFormat.Png);
        }
        return 0;
      case "say":
        using (var synthesizer = new SpeechSynthesizer()) {
          synthesizer.SelectVoice(rest[0]);
          if (rest.Count > 2) synthesizer.Rate = int.Parse(rest[2]);
          synthesizer.SetOutputToWaveFile(rest[1], new SpeechAudioFormatInfo(48000, AudioBitsPerSample.Sixteen, AudioChannel.Mono));
          synthesizer.Speak(ReadInput());
        }
        return 0;
      case "processes": {
        var lines = new List<string>();
        using (var searcher = new ManagementObjectSearcher("SELECT ProcessId, CommandLine FROM Win32_Process WHERE Name = '" + rest[0].Replace("'", "") + "'")) {
          foreach (ManagementBaseObject item in searcher.Get()) lines.Add(item["ProcessId"] + "\t" + (item["CommandLine"] ?? ""));
        }
        Write(string.Join("\n", lines));
        return 0;
      }
      default:
        Console.Error.WriteLine("unknown command " + command);
        return 2;
    }
  }
}
