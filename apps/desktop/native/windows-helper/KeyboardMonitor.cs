using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Text.Json;

namespace Pressay.WindowsHelper;

/// <summary>
/// Windows global keyboard monitoring. WH_KEYBOARD_LL can detect when keys are pressed and released, so it can be retained. Pressay
/// A gesture that allows for continuous speaking and immediate termination when the button is released, something that Electron's globalShortcut cannot achieve.
/// </summary>
internal sealed class KeyboardMonitor
{
    internal static KeyboardMonitor Shared { get; } = new();

    // Combined keys allow members to arrive in any order, but regular Space / RightShift cannot be permanently suppressed by this method.
    // Only incomplete but potentially valid pressed events are temporarily saved within this window; if no complete binding is formed, they are played back as is.
    private const int BindingPrefixGraceMs = 120;
    private const string PassthroughSentinel = "__PressayPassthrough__";
    private const string OtherKeySentinel = "__PressayOtherKey__";
    private static readonly string TraceDirectory = Path.Combine(
        Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData),
        "Pressay");
    private static readonly bool TraceModifiers =
        Environment.GetEnvironmentVariable("DF_PRESSAY_WINDOWS_KEY_TRACE") == "1" ||
        File.Exists(Path.Combine(TraceDirectory, "key-trace.enabled"));
    private readonly HashSet<KeyIdentity> pressed = new();
    /// <summary>
    /// Recorded keys pressed and the first press time (TickCount64 milliseconds). `pressed` Cleared only by keyup;
    /// When the keyup event cannot be sent to the hook, the key will remain "pressed" indefinitely. Subsequent bindings will be rejected or the entire event will be passed through (shortcuts monitoring).
    /// </summary>
    private readonly Dictionary<KeyIdentity, long> heldSince = new();
    /// <summary>A key held beyond this duration that belongs to no binding is treated as stale after a missed keyup.</summary>
    private const long StaleKeyAgeMs = 10_000;
    private readonly HashSet<KeyIdentity> suppressed = new();
    private readonly System.Windows.Forms.Timer leftControlTimer;
    private readonly System.Windows.Forms.Timer bindingPrefixTimer;
    private readonly Dictionary<KeyIdentity, BufferedKeyDown> bufferedKeyDowns = new();
    private readonly List<KeyIdentity> bufferedKeyOrder = new();
    private IReadOnlyList<HashSet<string>> capturedBindings = Array.Empty<HashSet<string>>();
    private HashSet<string> capturedBindingKeys = new(StringComparer.Ordinal);
    private IntPtr hook;
    private Win32.LowLevelKeyboardProc? callback;
    private string[] lastBroadcast = Array.Empty<string>();
    /// <summary>Output for key snapshots and stale-key diagnostics. The self-test installs a collector to assert report order without writing to stdout.</summary>
    private Action<object> emitMessage = HelperProtocol.Emit;
    private bool captureMode;
    /// <summary>Report Return and KeypadEnter by name while the direct-delivery observation window is open. Otherwise report an opaque sentinel.</summary>
    private volatile bool observeReturn;
    private bool committedShortcutSequence;
    private bool leftControlPending;
    private bool leftControlBelongsToAltGr;
    private bool passthroughUntilRelease;

    private KeyboardMonitor()
    {
        leftControlTimer = new System.Windows.Forms.Timer { Interval = 30 };
        leftControlTimer.Tick += (_, _) =>
        {
            leftControlTimer.Stop();
            leftControlPending = false;
            Broadcast();
        };
        bindingPrefixTimer = new System.Windows.Forms.Timer { Interval = BindingPrefixGraceMs };
        bindingPrefixTimer.Tick += (_, _) => FlushBufferedAsPassthrough();
    }

    internal bool IsRunning => hook != IntPtr.Zero;

    internal bool Start()
    {
        if (IsRunning) return true;
        callback = Handle;
        using var process = Process.GetCurrentProcess();
        using var module = process.MainModule;
        hook = Win32.SetWindowsHookEx(
            Win32.WhKeyboardLl,
            callback,
            Win32.GetModuleHandle(module?.ModuleName),
            0);

        var running = hook != IntPtr.Zero;
        HelperProtocol.Emit(new
        {
            type = "key-monitor",
            state = running ? "started" : $"hook-create-failed:{Marshal.GetLastWin32Error()}",
        });
        return running;
    }

    internal void Stop()
    {
        // The stop-keys might just happen to be within the detection window of a regular Space / RightShift.
        // Play back first, then release the hook. Do not lose this key press just because the user exits Pressay.
        FlushBufferedAsPassthrough();
        if (hook != IntPtr.Zero) Win32.UnhookWindowsHookEx(hook);
        hook = IntPtr.Zero;
        callback = null;
        Reset();
        HelperProtocol.Emit(new { type = "key-monitor", state = "stopped" });
    }

    internal void Reset()
    {
        leftControlTimer.Stop();
        bindingPrefixTimer.Stop();
        leftControlPending = false;
        leftControlBelongsToAltGr = false;
        captureMode = false;
        committedShortcutSequence = false;
        passthroughUntilRelease = false;
        pressed.Clear();
        heldSince.Clear();
        suppressed.Clear();
        bufferedKeyDowns.Clear();
        bufferedKeyOrder.Clear();
        Broadcast();
    }

    internal void Configure(IReadOnlyList<IReadOnlyList<string>> bindings)
    {
        FlushBufferedAsPassthrough();
        capturedBindings = bindings
            .Where(binding => binding.Count > 0)
            .Select(binding => binding.ToHashSet(StringComparer.Ordinal))
            .ToArray();
        capturedBindingKeys = capturedBindings
            .SelectMany(binding => binding)
            .ToHashSet(StringComparer.Ordinal);
    }

    /// <summary>Expose Enter during the observation window. Restore the sentinel when the window ends.</summary>
    internal void SetReturnObservation(bool enabled)
    {
        observeReturn = enabled;
    }

    private bool IsVisibleName(string name) =>
        capturedBindingKeys.Contains(name) || name == "Escape"
        || (observeReturn && (name == "Return" || name == "KeypadEnter"));

    internal void SetCaptureMode(bool enabled)
    {
        if (captureMode == enabled) return;
        // Keystroke recording requires seeing the actual key combination, and internal pass-through sentries cannot be saved as user configurations.
        FlushBufferedAsPassthrough();
        Reset();
        captureMode = enabled;
    }

    private IntPtr Handle(int code, IntPtr message, IntPtr data)
    {
        if (code < 0) return Win32.CallNextHookEx(hook, code, message, data);

        var messageId = unchecked((int)message.ToInt64());
        var isDown = messageId is Win32.WmKeyDown or Win32.WmSysKeyDown;
        var isUp = messageId is Win32.WmKeyUp or Win32.WmSysKeyUp;
        if (!isDown && !isUp) return Win32.CallNextHookEx(hook, code, message, data);

        var value = Marshal.PtrToStructure<Win32.KbdLlHookStruct>(data);
        // The selected text and delivered text will be retracted to the composite state in the self-drawn control using Ctrl+C/Ctrl+V.
        // These keys must continue to be passed to the target application, but they must not be included in Pressay's own shortcut key collection.
        // Otherwise, as soon as the question and answer start reading the selected area, the internal C will be treated as a user-added key and the recording will immediately stop.
        if (Win32.IsPressaySyntheticInput(value))
            return Win32.CallNextHookEx(hook, code, message, data);

        var identity = NormalizeIdentity(value);
        var wasSuppressed = suppressed.Contains(identity);
        var wasPressed = pressed.Contains(identity);
        TraceModifier("raw", value, identity, isDown);

        var now = Environment.TickCount64;
        // Automatic repetition is not a new press.
        if (isDown && !wasPressed) DropStaleKeys(now);
        RecordKey(identity, isDown, now);

        NormalizeAndBroadcast(identity, isDown);
        TraceModifier("normalized", value, identity, isDown);

        if (captureMode)
            return Win32.CallNextHookEx(hook, code, message, data);

        if (leftControlBelongsToAltGr && pressed.Any(IsRightAlt))
        {
            // AltGr is part of the text input, not a bindable RightAlt. LeftControl may already be available.
            // Pass-through, may also encounter reverse order of the virtual keyboard; those with existing prefixes must be replayed exactly as they were.
            // The shortcut state machine is bypassed until the entire release is completed.
            FlushBufferedAsPassthrough();
            committedShortcutSequence = false;
            passthroughUntilRelease = true;
            Broadcast();
            return Win32.CallNextHookEx(hook, code, message, data);
        }

        if (passthroughUntilRelease)
        {
            if (pressed.Count == 0)
            {
                passthroughUntilRelease = false;
                Broadcast();
            }
            return Win32.CallNextHookEx(hook, code, message, data);
        }

        if (isDown)
        {
            // The Windows auto-repeat feature will send a keydown again. If the first occurrence is a committed combination,
            // Subsequent repetitions must also continue; the replayed sequence will be passed through in the passthrough branch as is.
            if (wasPressed)
                return wasSuppressed
                    ? new IntPtr(1)
                    : Win32.CallNextHookEx(hook, code, message, data);

            var names = CurrentNames().ToHashSet(StringComparer.Ordinal);
            var disposition = DecideBinding(names, capturedBindings);
            if (disposition == BindingDisposition.Complete)
            {
                CommitBufferedShortcut();
                suppressed.Add(identity);
                committedShortcutSequence = true;
                return new IntPtr(1);
            }

            if (!committedShortcutSequence && disposition == BindingDisposition.IncompletePrefix)
            {
                BufferKeyDown(identity, value);
                suppressed.Add(identity);
                bindingPrefixTimer.Stop();
                bindingPrefixTimer.Start();
                return new IntPtr(1);
            }

            if (!committedShortcutSequence && bufferedKeyDowns.Count > 0)
            {
                // For example, after RightShift comes a letter: the combination can no longer hit the shortcut key.
                // The current letter is also synthesized for playback, ensuring that Shift down is definitely placed before the letter down.
                BufferKeyDown(identity, value);
                suppressed.Add(identity);
                FlushBufferedAsPassthrough();
                return new IntPtr(1);
            }

            return Win32.CallNextHookEx(hook, code, message, data);
        }

        if (bufferedKeyDowns.ContainsKey(identity) && !committedShortcutSequence)
        {
            // The regular key can be pressed once within the grace period: down+up, and the current original up will continue to be consumed.
            FlushBufferedAsPassthrough(identity);
            return new IntPtr(1);
        }

        if (wasSuppressed)
        {
            suppressed.Remove(identity);
            if (pressed.Count == 0) committedShortcutSequence = false;
            return new IntPtr(1);
        }

        if (pressed.Count == 0) committedShortcutSequence = false;
        return Win32.CallNextHookEx(hook, code, message, data);
    }

    private void RecordKey(KeyIdentity identity, bool isDown, long now)
    {
        if (isDown)
        {
            pressed.Add(identity);
            // Automatically repeat the first press time without refreshing: The remaining check is calculated based on the actual hold duration.
            heldSince.TryAdd(identity, now);
        }
        else
        {
            pressed.Remove(identity);
            heldSince.Remove(identity);
        }
    }

    /// <summary>
    /// When a new press occurs, remove any residual data first, then record this press: only compare the recorded press time, without querying the system's button status.
    /// System queries in hook callbacks can slow down the callbacks, and timeout hooks will be silently removed by Windows; keys generated through synthesis and remote injection are also unreliable in the system status.
    /// The modifier keys, keys within bindings, and keys that are swallowed or temporarily stored are not removed. It is preferred to retain the remnants rather than cutting off the actual pressing.
    /// </summary>
    private (int Named, int Other) DropStaleKeys(long now)
    {
        var stale = pressed
            .Where(key =>
                heldSince.TryGetValue(key, out var since) && now - since >= StaleKeyAgeMs &&
                !IsModifierVirtualKey(key.VirtualKey) && key.VirtualKey is not (0x5B or 0x5C) &&
                !suppressed.Contains(key) &&
                !bufferedKeyDowns.ContainsKey(key) &&
                !(KeyName(key) is { } name && capturedBindingKeys.Contains(name)))
            .ToList();
        if (stale.Count == 0) return (0, 0);

        var named = 0;
        var other = 0;
        foreach (var key in stale)
        {
            var name = KeyName(key);
            if (name is not null && (captureMode || IsVisibleName(name))) named++;
            else other++;
            pressed.Remove(key);
            heldSince.Remove(key);
        }
        if (pressed.Count == 0)
        {
            // The remaining keys are the only reason for the entire pass-through and submitted segments to remain alive; once they are gone, this press will be a completely new sequence.
            passthroughUntilRelease = false;
            committedShortcutSequence = false;
        }
        // Only two categories are removed: Key names that are not bound cannot leave the Helper.
        emitMessage(new
        {
            type = "key-monitor",
            state = "stale-keys-pruned",
            namedCount = named,
            otherCount = other,
        });
        // The main process engine returns to standby only when all constraints are relaxed, after encountering an unbound key or a pass-through sentinel. It first reports the actual state after elimination.
        // This time, it is determined by pressing a new sequence; otherwise, the oral key after being eliminated will still be rejected.
        Broadcast();
        return (named, other);
    }

    private void BufferKeyDown(KeyIdentity identity, Win32.KbdLlHookStruct value)
    {
        if (bufferedKeyDowns.ContainsKey(identity)) return;
        bufferedKeyDowns[identity] = new BufferedKeyDown(
            identity,
            (ushort)value.VkCode,
            (ushort)value.ScanCode,
            (value.Flags & Win32.LlkhfExtended) != 0);
        bufferedKeyOrder.Add(identity);
    }

    private void CommitBufferedShortcut()
    {
        bindingPrefixTimer.Stop();
        bufferedKeyDowns.Clear();
        bufferedKeyOrder.Clear();
    }

    /// <summary>
    /// Windows' AltGr combines Left Control first, followed by Right Alt. If broadcast immediately
    /// The first key, the upper layer will consider the entire sequence of keys invalid. There is a brief delay for Left Control, and then...
    /// Upon reaching Right Alt, both are normalized to RightAlt; the regular Control combination will still be broadcast immediately.
    /// </summary>
    private void NormalizeAndBroadcast(KeyIdentity current, bool isDown, bool shouldBroadcast = true)
    {
        const uint leftControl = 0xA2;

        if (current.VirtualKey == leftControl && isDown)
        {
            // For the entity Windows, AltGr usually sends Left Control first, then Right Alt;
            // Virtual keyboards like Parallels may also act in the opposite direction. If the latter still starts the 30ms timer,
            // The synthesized Control will be broadcast as an additional key, and the full RightAlt binding will be invalidated immediately.
            if (pressed.Any(IsRightAlt))
            {
                leftControlTimer.Stop();
                leftControlPending = false;
                leftControlBelongsToAltGr = true;
                if (shouldBroadcast) Broadcast();
                return;
            }
            leftControlPending = true;
            leftControlTimer.Stop();
            leftControlTimer.Start();
            return;
        }

        if (IsRightAlt(current) && isDown && pressed.Any(key => key.VirtualKey == leftControl))
        {
            leftControlTimer.Stop();
            leftControlPending = false;
            leftControlBelongsToAltGr = true;
        }
        else if (leftControlPending)
        {
            leftControlTimer.Stop();
            leftControlPending = false;
        }

        if (shouldBroadcast) Broadcast();
        if (current.VirtualKey == leftControl && !isDown) leftControlBelongsToAltGr = false;
    }

    /// <summary>
    /// Eat the keys that have been bound to yourself, to avoid triggering default bindings like RightAlt+Space simultaneously.
    /// Target application or input method; all unkeyed and unbound keys are passed directly to the target application.
    /// </summary>
    private static BindingDisposition DecideBinding(
        HashSet<string> names,
        IReadOnlyList<HashSet<string>> bindings)
    {
        if (bindings.Any(binding => binding.SetEquals(names)))
            return BindingDisposition.Complete;
        if (
            names.Count > 0 &&
            bindings.Any(binding =>
            names.Count < binding.Count &&
            names.IsSubsetOf(binding))
        )
            return BindingDisposition.IncompletePrefix;
        return BindingDisposition.Passthrough;
    }

    private void FlushBufferedAsPassthrough(KeyIdentity? releasedIdentity = null)
    {
        bindingPrefixTimer.Stop();
        if (bufferedKeyOrder.Count == 0) return;

        var replay = new List<Win32.KeyboardReplayEvent>(bufferedKeyOrder.Count + 1);
        foreach (var identity in bufferedKeyOrder)
        {
            if (!bufferedKeyDowns.TryGetValue(identity, out var value)) continue;
            replay.Add(new Win32.KeyboardReplayEvent(
                value.VirtualKey,
                value.ScanCode,
                value.Extended,
                false));
        }
        if (
            releasedIdentity is KeyIdentity released &&
            bufferedKeyDowns.TryGetValue(released, out var releasedValue)
        )
        {
            replay.Add(new Win32.KeyboardReplayEvent(
                releasedValue.VirtualKey,
                releasedValue.ScanCode,
                releasedValue.Extended,
                true));
        }

        Win32.ReplayKeyboardEvents(replay);
        foreach (var identity in bufferedKeyOrder) suppressed.Remove(identity);
        bufferedKeyDowns.Clear();
        bufferedKeyOrder.Clear();
        passthroughUntilRelease = pressed.Count > 0;
        Broadcast();
    }

    private void Broadcast()
    {
        var current = CurrentNames().OrderBy(name => name, StringComparer.Ordinal).ToArray();
        string[] names;
        if (captureMode)
        {
            names = current;
        }
        else if (passthroughUntilRelease && pressed.Count > 0)
        {
            names = [PassthroughSentinel];
        }
        else
        {
            var visible = current.Where(IsVisibleName).ToList();
            if (current.Any(name => !IsVisibleName(name)))
                visible.Add(OtherKeySentinel);
            names = visible.OrderBy(name => name, StringComparer.Ordinal).ToArray();
        }
        if (names.SequenceEqual(lastBroadcast, StringComparer.Ordinal)) return;
        lastBroadcast = names;
        emitMessage(new { type = "keys", pressed = names, at = Environment.TickCount64, clockId = "windows-tick-count-64" });
    }

    private IEnumerable<string> CurrentNames() => pressed
        .Where(key => !(leftControlBelongsToAltGr && key.VirtualKey == 0xA2))
        .Select(KeyName)
        .Where(name => name is not null)
        .Cast<string>()
        .Distinct();

    private static string? KeyName(KeyIdentity key)
    {
        var vk = key.VirtualKey;
        return vk switch
        {
            // Some virtual keyboards send generic VK_*, with left and right distinguished by the extended bit;
            // The result of sending VK_L*/VK_R* directly to the physical keyboard must be exactly consistent.
            0x11 when key.Extended => "RightControl", // VK_CONTROL
            0x11 => "LeftControl",
            0x10 when key.Extended => "RightShift",   // VK_SHIFT
            0x10 => "LeftShift",
            0x12 when key.Extended => "RightAlt",     // VK_MENU
            0x12 => "LeftAlt",
            0xA2 => "LeftControl",   // VK_LCONTROL
            0xA3 => "RightControl",  // VK_RCONTROL
            0xA0 => "LeftShift",     // VK_LSHIFT
            0xA1 => "RightShift",    // VK_RSHIFT
            0xA4 => "LeftAlt",       // VK_LMENU
            0xA5 => "RightAlt",      // VK_RMENU
            0x5B => "LeftWindows",
            0x5C => "RightWindows",
            0x14 => "CapsLock",
            0x20 => "Space",
            0x0D when key.Extended => "KeypadEnter",
            0x0D => "Return",
            0x09 => "Tab",
            0x1B => "Escape",
            0x08 => "Delete",
            0x2E => "ForwardDelete",
            0x25 => "Left",
            0x27 => "Right",
            0x26 => "Up",
            0x28 => "Down",
            0x24 => "Home",
            0x23 => "End",
            0x21 => "PageUp",
            0x22 => "PageDown",
            >= 0x70 and <= 0x83 => $"F{vk - 0x6F}",
            >= 0x41 and <= 0x5A => ((char)vk).ToString(),
            >= 0x30 and <= 0x39 => ((char)vk).ToString(),
            >= 0x60 and <= 0x69 => $"Keypad{vk - 0x60}",
            0x6E => "KeypadDecimal",
            0x6B => "KeypadPlus",
            0x6D => "KeypadMinus",
            0x6A => "KeypadMultiply",
            0x6F => "KeypadDivide",
            0xBA => "Semicolon",
            0xBB => "Equal",
            0xBC => "Comma",
            0xBD => "Minus",
            0xBE => "Period",
            0xBF => "Slash",
            0xC0 => "Grave",
            0xDB => "LeftBracket",
            0xDC => "Backslash",
            0xDD => "RightBracket",
            0xDE => "Quote",
            _ => null,
        };
    }

    private static bool IsRightAlt(KeyIdentity key) =>
        key.VirtualKey == 0xA5 || (key.VirtualKey == 0x12 && key.Extended);

    internal static ModifierSelfTestResult SelfTestModifierNormalization()
    {
        var genericRightAlt = NormalizeIdentity(new Win32.KbdLlHookStruct
        {
            VkCode = 0x12,
            ScanCode = 0x38,
            Flags = Win32.LlkhfExtended,
        });
        var dedicatedRightAlt = NormalizeIdentity(new Win32.KbdLlHookStruct
        {
            VkCode = 0xA5,
            ScanCode = 0x38,
            Flags = Win32.LlkhfExtended,
        });
        var genericLeftControl = NormalizeIdentity(new Win32.KbdLlHookStruct
        {
            VkCode = 0x11,
            ScanCode = 0x1D,
        });
        var dedicatedLeftControl = NormalizeIdentity(new Win32.KbdLlHookStruct
        {
            VkCode = 0xA2,
            ScanCode = 0x1D,
        });
        var genericRightShift = NormalizeIdentity(new Win32.KbdLlHookStruct
        {
            VkCode = 0x10,
            ScanCode = 0x36,
        });

        var monitor = new KeyboardMonitor();
        monitor.pressed.Add(genericRightAlt);
        monitor.NormalizeAndBroadcast(genericRightAlt, true, false);
        monitor.pressed.Add(genericLeftControl);
        monitor.NormalizeAndBroadcast(genericLeftControl, true, false);
        var reverseAltGrNames = monitor.CurrentNames().OrderBy(name => name, StringComparer.Ordinal).ToArray();

        monitor.pressed.Remove(dedicatedRightAlt);
        monitor.NormalizeAndBroadcast(dedicatedRightAlt, false, false);
        var afterMixedRightAltRelease = monitor.CurrentNames().ToArray();
        monitor.pressed.Remove(dedicatedLeftControl);
        monitor.NormalizeAndBroadcast(dedicatedLeftControl, false, false);
        var afterFullRelease = monitor.CurrentNames().ToArray();

        var canonicalPairsMatch =
            genericRightAlt == dedicatedRightAlt &&
            genericLeftControl == dedicatedLeftControl;
        var reverseAltGrFiltered = reverseAltGrNames.SequenceEqual(["RightAlt"], StringComparer.Ordinal);
        var mixedReleaseClears =
            afterMixedRightAltRelease.Length == 0 &&
            afterFullRelease.Length == 0;
        var rightShiftDetected = genericRightShift.VirtualKey == 0xA1;
        var ownSyntheticInputDetected = Win32.IsPressaySyntheticInput(new Win32.KbdLlHookStruct
        {
            VkCode = 0x43,
            ExtraInfo = Win32.PressaySyntheticInputMarker,
        });
        IReadOnlyList<HashSet<string>> defaultBindings =
        [
            ["RightControl", "RightShift"],
        ];
        var shortcutIsolationPolicy =
            DecideBinding(["RightControl"], defaultBindings) == BindingDisposition.IncompletePrefix &&
            DecideBinding(["RightShift"], defaultBindings) == BindingDisposition.IncompletePrefix &&
            DecideBinding(["B"], defaultBindings) == BindingDisposition.Passthrough &&
            DecideBinding(["RightControl", "RightShift"], defaultBindings) == BindingDisposition.Complete;
        var staleKeyPruning = SelfTestStaleKeyPruning();
        return new ModifierSelfTestResult(
            canonicalPairsMatch &&
            reverseAltGrFiltered &&
            mixedReleaseClears &&
            rightShiftDetected &&
            ownSyntheticInputDetected &&
            shortcutIsolationPolicy &&
            staleKeyPruning,
            canonicalPairsMatch,
            reverseAltGrFiltered,
            mixedReleaseClears,
            rightShiftDetected,
            ownSyntheticInputDetected,
            shortcutIsolationPolicy,
            staleKeyPruning);
    }

    /// <summary>
    /// keyup: Remaining keys that have not been released after being held for more than 10 seconds will be removed before the next press. The key will resume its state immediately after being spoken.
    /// Less than 10 seconds, bound inside, modifier key and key swallowed remain unchanged.
    /// </summary>
    private static bool SelfTestStaleKeyPruning()
    {
        var rightAlt = new KeyIdentity(0xA5, false);
        var leftShift = new KeyIdentity(0xA0, false);
        var leftWin = new KeyIdentity(0x5B, true);
        var letterA = new KeyIdentity(0x41, false);
        var space = new KeyIdentity(0x20, false);
        var escape = new KeyIdentity(0x1B, false);
        IReadOnlyList<IReadOnlyList<string>> bindings = [["RightAlt"], ["RightAlt", "Space"]];
        // Eliminate diagnostic and snapshot reports; the self-test stdout must have only one line of results.
        KeyboardMonitor Fresh()
        {
            var created = new KeyboardMonitor();
            created.Configure(bindings);
            created.emitMessage = _ => { };
            return created;
        }

        var monitor = Fresh();
        monitor.RecordKey(letterA, true, 0);
        monitor.passthroughUntilRelease = true;
        monitor.committedShortcutSequence = true;
        var staleOtherPruned =
            monitor.DropStaleKeys(10_500) == (0, 1) &&
            monitor.pressed.Count == 0 &&
            !monitor.passthroughUntilRelease &&
            !monitor.committedShortcutSequence;
        monitor.RecordKey(rightAlt, true, 10_500);
        var rightAltAloneMatches =
            DecideBinding(monitor.CurrentNames().ToHashSet(StringComparer.Ordinal), monitor.capturedBindings)
            == BindingDisposition.Complete;

        monitor = Fresh();
        monitor.RecordKey(letterA, true, 1000);
        var heldOtherStillVetoes = monitor.DropStaleKeys(10_500) == (0, 0) && monitor.pressed.Contains(letterA);

        // Named remnants (Esc) are also removed; swallowed binding keys, keys within bindings, and modifier keys (including Win) remain immobile no matter how long they are held.
        monitor = Fresh();
        monitor.RecordKey(escape, true, 0);
        monitor.RecordKey(rightAlt, true, 0);
        monitor.RecordKey(space, true, 0);
        monitor.RecordKey(leftShift, true, 0);
        monitor.RecordKey(leftWin, true, 0);
        monitor.suppressed.Add(rightAlt);
        monitor.passthroughUntilRelease = true;
        var namedPrunedOthersKept =
            monitor.DropStaleKeys(100_000) == (1, 0) &&
            monitor.pressed.SetEquals([rightAlt, space, leftShift, leftWin]) &&
            monitor.passthroughUntilRelease;

        // The main process engine will exit the "wait for all to release" veto state only after the necessary snapshots are removed.
        // (Testing on macOS Developer Edition on November 5, 2026: The first oral key after removing the time compensation was still overwritten, and the same engine is used for both ends.)
        monitor = Fresh();
        var sent = new List<string>();
        monitor.emitMessage = payload =>
        {
            using var message = JsonDocument.Parse(JsonSerializer.Serialize(payload));
            var root = message.RootElement;
            var detail = root.TryGetProperty("pressed", out var keys)
                ? string.Join("+", keys.EnumerateArray().Select(key => key.GetString()))
                : root.GetProperty("state").GetString();
            sent.Add($"{root.GetProperty("type").GetString()}:{detail}");
        };
        monitor.RecordKey(letterA, true, 0);
        monitor.passthroughUntilRelease = true;
        monitor.Broadcast();
        monitor.DropStaleKeys(10_000);
        monitor.RecordKey(rightAlt, true, 10_000);
        monitor.Broadcast();
        var releaseReportedAfterPrune = sent.SequenceEqual(
            [$"keys:{PassthroughSentinel}", "key-monitor:stale-keys-pruned", "keys:", "keys:RightAlt"],
            StringComparer.Ordinal);

        return staleOtherPruned && rightAltAloneMatches && heldOtherStillVetoes && namedPrunedOthersKept
            && releaseReportedAfterPrune;
    }

    /// <summary>
    /// WH_KEYBOARD_LL is usually directly set to VK_L*/VK_R* on a physical keyboard, but in Parallels and RDP
    /// Use some input methods that provide a general VK_SHIFT/VK_CONTROL/VK_MENU, and then use scan/extended
    /// Express left and right. It must be standardized to the same identity before being put into the pressed set; otherwise, the down of the same key
    /// It may be combined with up, and the combined Control key with AltGr cannot be correctly recognized and filtered.
    /// </summary>
    private static KeyIdentity NormalizeIdentity(Win32.KbdLlHookStruct value)
    {
        var extended = (value.Flags & Win32.LlkhfExtended) != 0;
        return value.VkCode switch
        {
            0x10 => new KeyIdentity(
                value.ScanCode == 0x36 || extended ? 0xA1u : 0xA0u,
                false), // VK_SHIFT -> VK_LSHIFT / VK_RSHIFT
            0x11 => new KeyIdentity(
                extended ? 0xA3u : 0xA2u,
                false), // VK_CONTROL -> VK_LCONTROL / VK_RCONTROL
            0x12 => new KeyIdentity(
                extended ? 0xA5u : 0xA4u,
                false), // VK_MENU -> VK_LMENU / VK_RMENU
            >= 0xA0 and <= 0xA5 => new KeyIdentity(
                value.VkCode,
                false), // The dedicated modifier keys also flatten the extended state, ensuring that the general down state and the dedicated up state are the same.
            _ => new KeyIdentity(value.VkCode, extended),
        };
    }

    private void TraceModifier(
        string stage,
        Win32.KbdLlHookStruct value,
        KeyIdentity identity,
        bool isDown)
    {
        if (!TraceModifiers || !IsModifierVirtualKey(value.VkCode)) return;
        var names = string.Join(",", CurrentNames().OrderBy(name => name, StringComparer.Ordinal));
        HelperProtocol.Log(
            $"key_trace stage={stage} event={(isDown ? "down" : "up")} " +
            $"vk=0x{value.VkCode:X2} scan=0x{value.ScanCode:X2} flags=0x{value.Flags:X2} " +
            $"canonical=0x{identity.VirtualKey:X2} " +
            $"pressed=[{names}] pending={leftControlPending} altgr={leftControlBelongsToAltGr}");
    }

    private static bool IsModifierVirtualKey(uint virtualKey) =>
        virtualKey is 0x10 or 0x11 or 0x12 or >= 0xA0 and <= 0xA5;

    internal readonly record struct ModifierSelfTestResult(
        bool Passed,
        bool CanonicalPairsMatch,
        bool ReverseAltGrFiltered,
        bool MixedReleaseClears,
        bool RightShiftDetected,
        bool OwnSyntheticInputDetected,
        bool ShortcutIsolationPolicy,
        bool StaleKeyPruning);

    private enum BindingDisposition
    {
        Passthrough,
        IncompletePrefix,
        Complete,
    }

    private readonly record struct BufferedKeyDown(
        KeyIdentity Identity,
        ushort VirtualKey,
        ushort ScanCode,
        bool Extended);

    private readonly record struct KeyIdentity(uint VirtualKey, bool Extended);
}
