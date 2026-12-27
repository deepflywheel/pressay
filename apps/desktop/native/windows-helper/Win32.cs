using System.Runtime.InteropServices;
using System.Text;

namespace Pressay.WindowsHelper;

internal static class Win32
{
    internal const int WhKeyboardLl = 13;
    internal const uint EventSystemForeground = 0x0003;
    internal const uint WinEventOutOfContext = 0x0000;
    internal const uint WinEventSkipOwnProcess = 0x0002;
    internal const int WmKeyDown = 0x0100;
    internal const int WmKeyUp = 0x0101;
    internal const int WmSysKeyDown = 0x0104;
    internal const int WmSysKeyUp = 0x0105;
    internal const uint WmCopy = 0x0301;
    internal const uint WmPaste = 0x0302;
    internal const int WmRenderFormat = 0x0305;
    internal const int WmRenderAllFormats = 0x0306;
    internal const int WmDestroyClipboard = 0x0307;
    internal const uint CfUnicodeText = 13;
    private const uint GmemMoveable = 0x0002;
    internal const uint LlkhfExtended = 0x01;
    internal const uint InputKeyboard = 1;
    internal const uint KeyeventfExtendedkey = 0x0001;
    internal const uint KeyeventfKeyup = 0x0002;
    internal const uint VkControl = 0x11;
    private const uint ModAlt = 0x0001;
    private const uint ModControl = 0x0002;
    private const uint ModShift = 0x0004;
    private const uint ModWin = 0x0008;
    private const uint ModNoRepeat = 0x4000;
    // The dwExtraInfo of SendInput will be passed directly to WH_KEYBOARD_LL. Only marked and ignored.
    // Pressay generates clipboard shortcuts and candidate keystrokes for playback, which cannot be generalized with LLKHF_INJECTED:
    // Legal events related to the screen keyboard, auxiliary input, and remote desktop may also carry the "injected" flag.
    internal static readonly UIntPtr PressaySyntheticInputMarker = new(0x50525359u); // "PRSY"

    internal delegate IntPtr LowLevelKeyboardProc(int code, IntPtr message, IntPtr data);
    internal delegate void WinEventProc(
        IntPtr hook,
        uint eventType,
        IntPtr window,
        int objectId,
        int childId,
        uint eventThread,
        uint eventTime);

    [StructLayout(LayoutKind.Sequential)]
    internal struct KbdLlHookStruct
    {
        internal uint VkCode;
        internal uint ScanCode;
        internal uint Flags;
        internal uint Time;
        internal UIntPtr ExtraInfo;
    }

    [StructLayout(LayoutKind.Sequential)]
    internal struct Input
    {
        internal uint Type;
        internal InputUnion Union;
    }

    // The size of the anonymous union of INPUT is determined by the largest MOUSEINPUT: 32 bytes for x64.
    // Keep the full union size even though Pressay uses only KEYBDINPUT. Otherwise, INPUT would shrink from
    // 40 bytes reduced to 32 bytes. SendInput will reject the entire event with ERROR_INVALID_PARAMETER.
    [StructLayout(LayoutKind.Explicit, Size = 32)]
    internal struct InputUnion
    {
        [FieldOffset(0)] internal KeyboardInput Keyboard;
    }

    [StructLayout(LayoutKind.Sequential)]
    internal struct KeyboardInput
    {
        internal ushort Vk;
        internal ushort Scan;
        internal uint Flags;
        internal uint Time;
        internal UIntPtr ExtraInfo;
    }

    [DllImport("user32.dll", SetLastError = true)]
    internal static extern IntPtr SetWindowsHookEx(
        int hookId,
        LowLevelKeyboardProc callback,
        IntPtr module,
        uint threadId);

    [DllImport("user32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    internal static extern bool UnhookWindowsHookEx(IntPtr hook);

    [DllImport("user32.dll")]
    internal static extern IntPtr CallNextHookEx(IntPtr hook, int code, IntPtr message, IntPtr data);

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)]
    internal static extern IntPtr GetModuleHandle(string? moduleName);

    [DllImport("user32.dll")]
    internal static extern IntPtr GetForegroundWindow();

    [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    internal static extern int GetWindowText(IntPtr window, StringBuilder text, int maximum);

    [DllImport("user32.dll")]
    internal static extern uint GetWindowThreadProcessId(IntPtr window, out uint processId);

    [DllImport("user32.dll")]
    internal static extern IntPtr SetWinEventHook(
        uint eventMinimum,
        uint eventMaximum,
        IntPtr module,
        WinEventProc callback,
        uint processId,
        uint threadId,
        uint flags);

    [DllImport("user32.dll")]
    [return: MarshalAs(UnmanagedType.Bool)]
    internal static extern bool UnhookWinEvent(IntPtr hook);

    [DllImport("user32.dll", SetLastError = true)]
    internal static extern uint SendInput(uint count, Input[] inputs, int size);

    [DllImport("user32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool RegisterHotKey(IntPtr window, int id, uint modifiers, uint virtualKey);

    [DllImport("user32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool UnregisterHotKey(IntPtr window, int id);

    [DllImport("user32.dll")]
    internal static extern uint GetClipboardSequenceNumber();

    [DllImport("user32.dll", SetLastError = true)]
    private static extern int CountClipboardFormats();

    [DllImport("user32.dll")]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool IsClipboardFormatAvailable(uint format);

    internal static bool IsClipboardEmpty(IntPtr owner)
    {
        if (!OpenClipboardWithRetry(owner)) return false;
        try
        {
            Marshal.SetLastPInvokeError(0);
            var count = CountClipboardFormats();
            if (count == 0) return Marshal.GetLastPInvokeError() == 0;
            // An empty OLE clipboard can retain just its two bookkeeping formats.
            // Never discard a third representation or a live owner's promise.
            if (count != 2 || GetClipboardOwner() != IntPtr.Zero) return false;
            var dataObject = RegisterClipboardFormat("DataObject");
            var privateData = RegisterClipboardFormat("Ole Private Data");
            return dataObject != 0 && privateData != 0 && dataObject != privateData &&
                IsClipboardFormatAvailable(dataObject) && IsClipboardFormatAvailable(privateData);
        }
        finally { CloseClipboard(); }
    }

    [DllImport("user32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool OpenClipboard(IntPtr owner);

    [DllImport("user32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    internal static extern bool CloseClipboard();

    [DllImport("user32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    internal static extern bool EmptyClipboard();

    [DllImport("user32.dll", SetLastError = true)]
    private static extern IntPtr SetClipboardData(uint format, IntPtr data);

    [DllImport("user32.dll")]
    internal static extern IntPtr GetClipboardOwner();

    /// <summary>
    /// Target process for pasting: The process to which the foreground window belongs, plus the process to which the focused window belongs (UWP, etc., have their foreground windows hosted by a host process).
    /// If not accessible, it is an empty set; the caller will handle it as "unidentifiable".
    /// </summary>
    internal static HashSet<uint> ForegroundProcessIds()
    {
        var ids = new HashSet<uint>();
        var foreground = GetForegroundWindow();
        if (foreground == IntPtr.Zero) return ids;
        var threadId = GetWindowThreadProcessId(foreground, out var foregroundProcess);
        if (foregroundProcess != 0) ids.Add(foregroundProcess);
        var info = new GuiThreadInfo { Size = (uint)Marshal.SizeOf<GuiThreadInfo>() };
        if (threadId != 0 && GetGUIThreadInfo(threadId, ref info) && info.Focus != IntPtr.Zero)
        {
            GetWindowThreadProcessId(info.Focus, out var focusProcess);
            if (focusProcess != 0) ids.Add(focusProcess);
        }
        return ids;
    }

    /// <summary>Window holding the clipboard open. The reader keeps it open during WM_RENDERFORMAT.</summary>
    [DllImport("user32.dll")]
    internal static extern IntPtr GetOpenClipboardWindow();

    [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    internal static extern uint RegisterClipboardFormat(string name);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern IntPtr GlobalAlloc(uint flags, UIntPtr bytes);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern IntPtr GlobalLock(IntPtr memory);

    [DllImport("kernel32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool GlobalUnlock(IntPtr memory);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern IntPtr GlobalFree(IntPtr memory);

    /// <summary>The target process may briefly hold the clipboard open. Use a bounded number of short retries.</summary>
    internal static bool OpenClipboardWithRetry(IntPtr owner)
    {
        for (var attempt = 0; attempt < 10; attempt += 1)
        {
            if (OpenClipboard(owner)) return true;
            Thread.Sleep(10);
        }
        return false;
    }

    /// <summary>
    /// Delayed Rendering: Only declares the format without providing data. When someone comes to pick it up, the clipboard owner receives WM_RENDERFORMAT.
    /// When the data handle is empty, the return values for success and failure are the same, and it can only be determined based on the last error.
    /// </summary>
    internal static bool DeclareDeferredClipboardFormat(uint format)
    {
        Marshal.SetLastPInvokeError(0);
        SetClipboardData(format, IntPtr.Zero);
        return Marshal.GetLastPInvokeError() == 0;
    }

    internal static bool SetClipboardText(string text) =>
        SetClipboardBytes(CfUnicodeText, Encoding.Unicode.GetBytes(text + "\0"));

    /// <summary>The system owns the memory on success. Free it on failure. The caller must have opened the clipboard or be handling WM_RENDERFORMAT.</summary>
    internal static bool SetClipboardBytes(uint format, byte[] bytes)
    {
        var memory = GlobalAlloc(GmemMoveable, (UIntPtr)bytes.Length);
        if (memory == IntPtr.Zero) return false;
        var pointer = GlobalLock(memory);
        if (pointer == IntPtr.Zero)
        {
            GlobalFree(memory);
            return false;
        }
        Marshal.Copy(bytes, 0, pointer, bytes.Length);
        GlobalUnlock(memory);
        if (SetClipboardData(format, memory) != IntPtr.Zero) return true;
        LastClipboardError = Marshal.GetLastPInvokeError();
        GlobalFree(memory);
        return false;
    }

    /// <summary>Win32 error code from the last failed SetClipboardBytes call, for diagnostics only.</summary>
    internal static int LastClipboardError { get; private set; }

    [DllImport("user32.dll")]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool GetGUIThreadInfo(uint threadId, ref GuiThreadInfo info);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern int GetClassName(IntPtr window, StringBuilder className, int maximum);

    [DllImport("user32.dll", EntryPoint = "GetWindowLongPtrW", SetLastError = true)]
    private static extern IntPtr GetWindowLongPtr(IntPtr window, int index);

    [DllImport("user32.dll")]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool IsChild(IntPtr parent, IntPtr window);

    [DllImport("user32.dll", SetLastError = true)]
    private static extern IntPtr SendMessageTimeout(
        IntPtr window,
        uint message,
        UIntPtr wParam,
        IntPtr lParam,
        uint flags,
        uint timeout,
        out UIntPtr result);

    /// <summary>
    /// UIA/MSAA Without Semantics: Win32 Capability Fallback - Only Query Focused HWND
    /// System caret, classic Edit style, and WM_GETDLGCODE; does not read control values or titles.
    /// </summary>
    internal static EditableFocusEvidence FocusedTextEvidence()
    {
        var foreground = GetForegroundWindow();
        if (foreground == IntPtr.Zero) return EditableFocusEvidence.Unknown;
        var threadId = GetWindowThreadProcessId(foreground, out _);
        if (threadId == 0) return EditableFocusEvidence.Unknown;

        var info = new GuiThreadInfo { Size = (uint)Marshal.SizeOf<GuiThreadInfo>() };
        if (!GetGUIThreadInfo(threadId, ref info) || info.Focus == IntPtr.Zero)
            return EditableFocusEvidence.Unknown;

        if (IsClassicEdit(info.Focus))
        {
            const long editStylePassword = 0x0020;
            const long editStyleReadOnly = 0x0800;
            const int windowStyleIndex = -16;
            var style = GetWindowLongPtr(info.Focus, windowStyleIndex).ToInt64();
            if ((style & editStylePassword) != 0) return EditableFocusEvidence.Secure;
            if ((style & editStyleReadOnly) != 0) return EditableFocusEvidence.NonEditable;
        }

        if (
            info.Caret != IntPtr.Zero &&
            (info.Caret == info.Focus ||
             IsChild(info.Focus, info.Caret) ||
             IsChild(info.Caret, info.Focus)))
            return EditableFocusEvidence.Editable;

        const uint messageGetDialogCode = 0x0087;
        const ulong dialogCodeWantsCharacters = 0x0080;
        const uint abortIfHung = 0x0002;
        if (
            SendMessageTimeout(
                info.Focus,
                messageGetDialogCode,
                UIntPtr.Zero,
                IntPtr.Zero,
                abortIfHung,
                100,
                out var dialogCode) != IntPtr.Zero &&
            (dialogCode.ToUInt64() & dialogCodeWantsCharacters) != 0)
            return EditableFocusEvidence.Editable;

        return EditableFocusEvidence.Unknown;
    }

    internal static bool IsClassicEdit(IntPtr window)
    {
        var className = new StringBuilder(256);
        return GetClassName(window, className, className.Capacity) > 0 &&
            className.ToString().Contains("EDIT", StringComparison.OrdinalIgnoreCase);
    }

    /// <summary>
    /// The Classic Edit/RichEdit control can process clipboard messages synchronously, making it more reliable than the Ctrl+V/C combination.
    /// Self-painted controls like Chromium do not follow this path, and the calling party continues to use SendInput for backward compatibility.
    /// </summary>
    internal readonly record struct PasteTarget(IntPtr Foreground, IntPtr Focus);
    internal static PasteTarget? CurrentPasteTarget()
    {
        var foreground = GetForegroundWindow();
        if (foreground == IntPtr.Zero) return null;
        var threadId = GetWindowThreadProcessId(foreground, out _);
        var info = new GuiThreadInfo { Size = (uint)Marshal.SizeOf<GuiThreadInfo>() };
        if (threadId == 0 || !GetGUIThreadInfo(threadId, ref info) || info.Focus == IntPtr.Zero) return null;
        return new PasteTarget(foreground, info.Focus);
    }

    [DllImport("user32.dll", EntryPoint = "SendMessageTimeoutW", CharSet = CharSet.Unicode, ExactSpelling = true)]
    private static extern IntPtr EditMessage(
        IntPtr window, uint message, UIntPtr parameter, string? text, uint flags, uint timeout, out UIntPtr result);

    // A RichEdit copy can advertise an unreadable enterprise data marker. Never
    // drop that marker or replace the clipboard. Use only a native, undoable
    // insertion at a verified empty caret, never an unverified second attempt.
    internal static bool HasProtectionMarker()
    {
        var format = RegisterClipboardFormat("EnterpriseDataProtectionId");
        return format != 0 && IsClipboardFormatAvailable(format);
    }

    internal static bool InsertAtRichEditCaret(PasteTarget target, string text, Func<bool> active)
    {
        const uint getSelection = 0xB0, replaceSelection = 0xC2, getLimit = 0xD5, getLength = 0x0E;
        const uint abortIfHung = 2;
        const long passwordOrReadOnlyOrDisabled = 0x20 | 0x800 | 0x08000000;
        var name = new StringBuilder(256);
        if (GetClassName(target.Focus, name, name.Capacity) == 0 ||
            name.ToString() is not ("RichEditD2DPT" or "RichEditD2D" or "RICHEDIT50W") ||
            text.Length is 0 or >= 65535 || text.IndexOfAny(['\r', '\n', '\0']) >= 0) return false;

        long Read(uint message) =>
            EditMessage(target.Focus, message, UIntPtr.Zero, null, abortIfHung, 100, out var value) != IntPtr.Zero
                ? (long)value.ToUInt64() : -1;
        bool Writable()
        {
            var style = GetWindowLongPtr(target.Focus, -16).ToInt64();
            return style != 0 && (style & passwordOrReadOnlyOrDisabled) == 0;
        }
        var length = Read(getLength);
        var limit = Read(getLimit);
        var selection = Read(getSelection);
        var caret = selection & 0xFFFF;
        if (length < 0 || caret > length || selection >> 16 != caret ||
            length + text.Length > limit || caret + text.Length >= 65535 ||
            !Writable() || Read(getSelection) != selection || CurrentPasteTarget() != target || !active()) return false;
        if (EditMessage(target.Focus, replaceSelection, (UIntPtr)1, text, abortIfHung, 500, out _) == IntPtr.Zero)
            return false;
        var end = caret + text.Length;
        return Read(getLength) == length + text.Length && Read(getSelection) == (end | (end << 16));
    }

    internal static bool TrySendClipboardMessage(uint message, PasteTarget target, Func<bool> active)
    {
        const uint abortIfHung = 0x0002;
        if (CurrentPasteTarget() != target || !active()) return false;
        _ = SendMessageTimeout(
            target.Focus,
            message,
            UIntPtr.Zero,
            IntPtr.Zero,
            abortIfHung,
            500,
            out _);
        return true;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct LastInputInfo { public uint Size; public uint Tick; }

    [DllImport("user32.dll")]
    private static extern bool GetLastInputInfo(ref LastInputInfo info);

    internal static uint? LastInputTick()
    {
        var info = new LastInputInfo { Size = (uint)Marshal.SizeOf<LastInputInfo>() };
        return GetLastInputInfo(ref info) ? info.Tick : null;
    }

    [DllImport("user32.dll")]
    private static extern short GetAsyncKeyState(int virtualKey);

    // Sample both sides via the aggregate Shift/Ctrl/Alt keys and both Windows keys.
    // Never synthesize a release of a key the user is physically holding.
    internal static bool PasteModifierHeld() =>
        GetAsyncKeyState(0x10) < 0 || GetAsyncKeyState(0x11) < 0 || GetAsyncKeyState(0x12) < 0 ||
        GetAsyncKeyState(0x5B) < 0 || GetAsyncKeyState(0x5C) < 0;

    internal static bool SendChord(ushort modifier, ushort key)
    {
        if (PasteModifierHeld()) return false;
        var inputs = new[]
        {
            KeyInput(new KeyboardReplayEvent(modifier, 0, false, false)),
            KeyInput(new KeyboardReplayEvent(key, 0, false, false)),
            KeyInput(new KeyboardReplayEvent(key, 0, false, true)),
            KeyInput(new KeyboardReplayEvent(modifier, 0, false, true)),
        };
        return SendKeyboardInputs(inputs);
    }

    /// <summary>
    /// Return the original key presses in the order they were temporarily saved for determining shortcut keys to the front-end application.
    /// Exclusive markers allow them to bypass Pressay's own state machine, but still pass through the system and the target application.
    /// </summary>
    internal static bool ReplayKeyboardEvents(IEnumerable<KeyboardReplayEvent> events)
    {
        var inputs = events.Select(KeyInput).ToArray();
        return inputs.Length == 0 || SendKeyboardInputs(inputs);
    }

    private static bool SendKeyboardInputs(Input[] inputs)
    {
        var inputSize = Marshal.SizeOf<Input>();
        if (inputSize != 40)
        {
            HelperProtocol.Log($"invalid_input_size:{inputSize}");
            return false;
        }

        var sent = SendInput((uint)inputs.Length, inputs, inputSize);
        if (sent != inputs.Length)
            HelperProtocol.Log($"send_input_failed:{Marshal.GetLastWin32Error()}:{sent}/{inputs.Length}");
        return sent == inputs.Length;
    }

    internal static bool IsPressaySyntheticInput(KbdLlHookStruct value) =>
        value.ExtraInfo == PressaySyntheticInputMarker;

    internal static HotKeyProbeResult ProbeHotKey(IReadOnlyList<string> binding)
    {
        uint modifiers = ModNoRepeat;
        uint? virtualKey = null;
        foreach (var key in binding)
        {
            switch (key)
            {
                case "Alt" or "LeftAlt" or "RightAlt": modifiers |= ModAlt; break;
                case "Control" or "LeftControl" or "RightControl": modifiers |= ModControl; break;
                case "Shift" or "LeftShift" or "RightShift": modifiers |= ModShift; break;
                case "Windows" or "LeftWindows" or "RightWindows": modifiers |= ModWin; break;
                default:
                    var mapped = ProbeVirtualKey(key);
                    if (mapped is null || virtualKey is not null)
                        return new HotKeyProbeResult(false, true, 0);
                    virtualKey = mapped;
                    break;
            }
        }
        if (virtualKey is null) return new HotKeyProbeResult(false, true, 0);

        const int probeId = 0x5052;
        if (!RegisterHotKey(IntPtr.Zero, probeId, modifiers, virtualKey.Value))
            return new HotKeyProbeResult(true, false, Marshal.GetLastWin32Error());
        _ = UnregisterHotKey(IntPtr.Zero, probeId);
        return new HotKeyProbeResult(true, true, 0);
    }

    private static uint? ProbeVirtualKey(string key)
    {
        if (key.Length == 1 && key[0] is >= 'A' and <= 'Z') return key[0];
        if (key.Length == 1 && key[0] is >= '0' and <= '9') return key[0];
        if (key.StartsWith('F') && int.TryParse(key[1..], out var function) && function is >= 1 and <= 20)
            return (uint)(0x6F + function);
        return key switch
        {
            "Space" => 0x20,
            "Return" => 0x0D,
            "Tab" => 0x09,
            "Escape" => 0x1B,
            "Delete" => 0x08,
            "ForwardDelete" => 0x2E,
            "Left" => 0x25,
            "Up" => 0x26,
            "Right" => 0x27,
            "Down" => 0x28,
            "Home" => 0x24,
            "End" => 0x23,
            "PageUp" => 0x21,
            "PageDown" => 0x22,
            _ => null,
        };
    }

    internal readonly record struct HotKeyProbeResult(bool Checked, bool Available, int Error);

    private static Input KeyInput(KeyboardReplayEvent value) => new()
    {
        Type = InputKeyboard,
        Union = new InputUnion
        {
            Keyboard = new KeyboardInput
            {
                Vk = value.VirtualKey,
                Scan = value.ScanCode,
                Flags =
                    (value.Extended ? KeyeventfExtendedkey : 0) |
                    (value.Up ? KeyeventfKeyup : 0),
                ExtraInfo = PressaySyntheticInputMarker,
            },
        },
    };

    internal readonly record struct KeyboardReplayEvent(
        ushort VirtualKey,
        ushort ScanCode,
        bool Extended,
        bool Up);

    [StructLayout(LayoutKind.Sequential)]
    private struct GuiThreadInfo
    {
        internal uint Size;
        internal uint Flags;
        internal IntPtr Active;
        internal IntPtr Focus;
        internal IntPtr Capture;
        internal IntPtr MenuOwner;
        internal IntPtr MoveSize;
        internal IntPtr Caret;
        internal Rect CaretRect;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct Rect
    {
        internal int Left;
        internal int Top;
        internal int Right;
        internal int Bottom;
    }
}
