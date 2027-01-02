using System.Collections.Concurrent;
using System.Diagnostics;
using System.IO;
using System.Text;
using System.Text.Json;
using Microsoft.Win32;

namespace Pressay.WindowsHelper;

internal static class Program
{
    private static CommandHost? host;
    private static readonly ConcurrentDictionary<string, byte> PendingInserts = new();

    [STAThread]
    private static void Main(string[] args)
    {
        if (args.Contains("--mute-during-dictation", StringComparer.Ordinal))
        {
            Environment.ExitCode = DictationOutputMute.Run();
            return;
        }

        if (args.Contains("--self-test-keyboard", StringComparer.Ordinal))
        {
            var result = KeyboardMonitor.SelfTestModifierNormalization();
            HelperProtocol.EmitAndWait(new { type = "self-test", name = "keyboard", result });
            Environment.ExitCode = result.Passed ? 0 : 1;
            return;
        }

        // WinExe does not attach a console, and stdout exists only as an anonymous pipeline; in this case, Windows may
        // Reject SetConsoleOutputCP. System.Text.Json defaults to escaping non-ASCII output, so it fails.
        // It can still be safely downgraded. The stdin must explicitly specify UTF-8 at the reading point; do not rely on the console code page.
        try
        {
            Console.OutputEncoding = new UTF8Encoding(false);
        }
        catch (IOException) { }
        ApplicationConfiguration.Initialize();

        host = new CommandHost();
        _ = host.Handle;
        StartCommandReader();
        HelperProtocol.Emit(new { type = "hello", pid = Environment.ProcessId, platform = "windows" });
        Application.Run(host);
    }

    private static void StartCommandReader()
    {
        var thread = new Thread(() =>
        {
            using var input = new StreamReader(
                Console.OpenStandardInput(),
                new UTF8Encoding(false),
                detectEncodingFromByteOrderMarks: false,
                bufferSize: 4_096,
                leaveOpen: false);
            string? line;
            while ((line = input.ReadLine()) is not null)
            {
                Dispatch(line);
            }

            PendingInserts.Clear();
            try { host?.BeginInvoke(Application.ExitThread); }
            catch (InvalidOperationException) { }
        })
        {
            IsBackground = true,
            Name = "pressay-command-reader",
        };
        // The UI Automation client must be located in a windowless MTA:stdin blocking period and does not rely on STA callback pumps.
        thread.SetApartmentState(ApartmentState.MTA);
        thread.Start();
    }

    private static void Dispatch(string line)
    {
        string id = "";
        try
        {
            using var document = JsonDocument.Parse(line);
            var root = document.RootElement;
            id = root.TryGetProperty("id", out var idValue) ? idValue.GetString() ?? "" : "";
            var command = root.TryGetProperty("cmd", out var commandValue)
                ? commandValue.GetString() ?? ""
                : "";

            switch (command)
            {
                case "permissions":
                    HelperProtocol.Result(id, PermissionSnapshot());
                    return;
                case "request-accessibility":
                    HelperProtocol.Result(id, new { accessibility = true });
                    return;
                case "request-microphone":
                    HelperProtocol.Result(id, new { microphone = MicrophonePermission() });
                    return;
                case "open-privacy-settings":
                    OpenPrivacySettings(root);
                    HelperProtocol.Result(id);
                    return;
                case "capture-clock":
                    // Take the timestamp on the hook thread, after any earlier key transitions.
                    var ticks = OnHookThread(() => Environment.TickCount64);
                    HelperProtocol.Result(id, new { atTicks = ticks, clockId = "windows-tick-count-64" });
                    return;
                case "watch-keys":
                    HelperProtocol.Result(id, new { running = OnHookThread(KeyboardMonitor.Shared.Start) });
                    return;
                case "stop-keys":
                    OnHookThread(KeyboardMonitor.Shared.Stop);
                    HelperProtocol.Result(id, new { running = false });
                    return;
                case "reset-keys":
                    OnHookThread(KeyboardMonitor.Shared.Reset);
                    HelperProtocol.Result(id);
                    return;
                case "configure-key-monitor":
                    var bindings = ReadBindings(root);
                    OnHookThread(() => KeyboardMonitor.Shared.Configure(bindings));
                    HelperProtocol.Result(id);
                    return;
                case "set-key-capture-mode":
                    var captureEnabled =
                        root.TryGetProperty("enabled", out var enabled) && enabled.GetBoolean();
                    OnHookThread(() => KeyboardMonitor.Shared.SetCaptureMode(captureEnabled));
                    HelperProtocol.Result(id);
                    return;
                case "check-key-binding":
                    {
                        var binding = ReadBinding(root);
                        HelperProtocol.Result(id, Win32.ProbeHotKey(binding));
                        return;
                    }
                case "cancel-insert":
                    PendingInserts.TryRemove(id, out _);
                    return;
                case "insert-text":
                    {
                        var commandData = root.Clone();
                        var target = Win32.CurrentPasteTarget();
                        if (!PendingInserts.TryAdd(id, 0)) return;
                        // Keep stdin responsive to cancellation while the STA archives the clipboard.
                        _ = Task.Run(() =>
                        {
                            try { InsertText(id, commandData, target); }
                            catch (Exception error)
                            {
                                HelperProtocol.Log($"insert_failed:{error.GetType().Name}");
                                HelperProtocol.Result(id, new { inserted = false, reason = "clipboard_protected" });
                            }
                            finally { PendingInserts.TryRemove(id, out _); }
                        });
                        return;
                    }
                case "context":
                    HelperProtocol.Result(id, FocusContext.Snapshot(settleChromium: true));
                    return;
                case "selection":
                    // Called only once in `T_press`; not readable for empty objects.
                    HelperProtocol.Result(id, SelectionReader.Snapshot());
                    return;
                case "dictation-context":
                    {
                        HelperProtocol.Result(id, DictationContextReader.Snapshot(
                            root.TryGetProperty("phase", out var phaseValue) ? phaseValue.GetString() ?? "input" : "input",
                            root.TryGetProperty("expectedTargetId", out var contextTargetValue) ? contextTargetValue.GetString() ?? "" : ""));
                        return;
                    }
                case "field-context":
                    // Open and poll the direct-delivery observation window. Return readable=false when the content is unavailable.
                    HelperProtocol.Result(id, FieldReader.Snapshot(
                        root.TryGetProperty("expectedTargetId", out var fieldTarget) && fieldTarget.ValueKind == JsonValueKind.String
                            ? fieldTarget.GetString() ?? "" : ""));
                    return;
                case "set-return-observation":
                    {
                        var observeReturn =
                            root.TryGetProperty("enabled", out var observeValue) && observeValue.GetBoolean();
                        OnHookThread(() => KeyboardMonitor.Shared.SetReturnObservation(observeReturn));
                        HelperProtocol.Result(id, new { observing = observeReturn });
                        return;
                    }
                case "anchor-bounds":
                    {
                        int? pid = root.TryGetProperty("pid", out var pidValue) && pidValue.TryGetInt32(out var pidNumber)
                            ? pidNumber
                            : null;
                        int? excludePid =
                            root.TryGetProperty("excludePid", out var excludeValue) && excludeValue.TryGetInt32(out var excludeNumber)
                                ? excludeNumber
                                : null;
                        // Pure Win32 read-only query, no hooking of thread: hot paths never trigger system timeout.
                        HelperProtocol.Result(id, WindowAnchor.Query(pid, excludePid));
                        return;
                    }
                case "watch-system-bar":
                    {
                        // The bottom edge of the bottom surface depends on whether the taskbar is currently displayed on this screen;
                        // The system available area only specifies the retention width, and the visibility cannot be deduced from it. Immediately return to the current value.
                        // The system-bar event is only triggered when the conclusion is flipped. It is a purely read-only query, without entering hook threads.
                        int Coordinate(string name) =>
                            root.TryGetProperty(name, out var value) && value.TryGetInt32(out var number)
                                ? number
                                : 0;
                        HelperProtocol.Result(
                            id,
                            SystemBar.Watch(
                                Coordinate("x"),
                                Coordinate("y"),
                                Coordinate("width"),
                                Coordinate("height"), Coordinate("watchId")));
                        return;
                    }
                case "ping":
                    HelperProtocol.Result(id, new
                    {
                        pong = true,
                        commandApartment = Thread.CurrentThread.GetApartmentState().ToString(),
                        clipboardApartment = OnHookThread(() => Thread.CurrentThread.GetApartmentState().ToString()),
                    });
                    return;
                default:
                    HelperProtocol.Failure(id, $"unknown_command:{command}");
                    return;
            }
        }
        catch (Exception error)
        {
            HelperProtocol.Log($"command_failed:{error.GetType().Name}:{error.Message}");
            HelperProtocol.Failure(id, "command_failed");
        }
    }

    private static void InsertText(string id, JsonElement root, Win32.PasteTarget? target)
    {
        var text = root.TryGetProperty("text", out var value) ? value.GetString() ?? "" : "";
        var expectedWindow = root.TryGetProperty("expectedWindowId", out var window) ? window.GetString() : null;
        var expectedTargetId = root.TryGetProperty("expectedTargetId", out var focus) ? focus.GetString() : null;
        var requireEmptySelection = root.TryGetProperty("requireEmptySelection", out var empty) && empty.ValueKind == JsonValueKind.True;
        var expectedSelection = root.TryGetProperty("expectedSelection", out var selectedValue) ? selectedValue.GetString() : null;
        var observe = root.TryGetProperty("captureObservationTarget", out var capture) && capture.ValueKind == JsonValueKind.True;
        var now = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        var deadline = root.TryGetProperty("deadlineMs", out var deadlineValue) ? deadlineValue.GetInt64() : now + 5_750;
        var start = Stopwatch.StartNew();
        bool Active() => PendingInserts.ContainsKey(id) && start.ElapsedMilliseconds < deadline - now &&
            DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() < deadline;
        bool ValidWindow() => target is not null && Win32.CurrentPasteTarget() == target &&
            (expectedWindow is null || expectedWindow == target.Value.Foreground.ToInt64().ToString());

        if (!Active())
        {
            HelperProtocol.Result(id, new { inserted = false, reason = "clipboard_protected" });
            return;
        }
        if (!ValidWindow() || (expectedTargetId is not null && expectedTargetId != FocusContext.FocusedTargetIdentity()))
        {
            HelperProtocol.Result(id, new { inserted = false, reason = "target_changed" });
            return;
        }
        var priorRead = OnHookThread(TextInjector.PendingAnonymousRead);
        if (priorRead is not null &&
            (!priorRead.Wait(800) || priorRead.Result == 0 || !Active() || !ValidWindow() ||
                priorRead.Result != Win32.GetClipboardSequenceNumber()))
        {
            HelperProtocol.Result(id, new { inserted = false, reason = "clipboard_protected", stage = "prior_restore", waited = true });
            return;
        }
        var originalSequence = priorRead?.Result ?? Win32.GetClipboardSequenceNumber();
        var archive = OnHookThread(() => TextInjector.Prepare(host!.Handle));
        if (archive is null && originalSequence != 0 && expectedTargetId is not null && expectedWindow is not null &&
            !requireEmptySelection && expectedSelection is null && Active() && ValidWindow() &&
            Win32.IsClassicEdit(target!.Value.Focus) && Win32.HasProtectionMarker())
        {
            var current = FocusContext.Snapshot();
            bool StillActive() => Active() && ValidWindow() && Win32.GetClipboardSequenceNumber() == originalSequence;
            var inserted = Equals(current.GetValueOrDefault("focusTargetId"), expectedTargetId) &&
                Equals(current.GetValueOrDefault("editable"), true) && Equals(current.GetValueOrDefault("secure"), false) &&
                StillActive() && Win32.InsertAtRichEditCaret(target.Value, text, StillActive);
            HelperProtocol.Result(id, new
            {
                inserted, stage = "direct", reason = inserted ? null : "clipboard_protected",
                observationTargetId = inserted && observe ? expectedTargetId : null,
            });
            return;
        }
        if (priorRead is not null && archive?.Sequence != originalSequence)
        {
            HelperProtocol.Result(id, new { inserted = false, reason = "clipboard_protected", stage = "clipboard_changed", waited = true });
            return;
        }
        if (archive is null || !Active() || !ValidWindow())
        {
            var refusal = archive is null || !Active() ? "clipboard_protected" : "target_changed";
            HelperProtocol.Result(id, new { inserted = false, reason = refusal, stage = archive is null ? "archive" : "revalidation" });
            return;
        }

        // Never sleep on the STA or after dispatch. A held key can be the tail of
        // the dictation shortcut. Preserve the original window, UIA identity and backup.
        var waited = priorRead is not null;
        if (!Win32.IsClassicEdit(target!.Value.Focus) && Win32.PasteModifierHeld())
        {
            if (expectedTargetId is not null)
            {
                waited = true;
                Thread.Sleep(60);
            }
            if (!Active() || !ValidWindow() || Win32.GetClipboardSequenceNumber() != archive.Sequence ||
                Win32.PasteModifierHeld())
            {
                HelperProtocol.Result(id, new { inserted = false, reason = "clipboard_protected", stage = "modifier_held", waited });
                return;
            }
        }

        // UI Automation runs on the MTA worker only, after potentially slow clipboard reads.
        // A bare host request may target a busy custom editor. Avoid blocking
        // on UIA when there was no identity, observation or wait to validate.
        var evidence = expectedTargetId is not null || observe || waited || expectedWindow is not null
            ? FocusContext.Snapshot() : new Dictionary<string, object>();
        if (evidence.TryGetValue("secure", out var secure) && Equals(secure, true) ||
            evidence.TryGetValue("editable", out var editable) && Equals(editable, false))
        {
            HelperProtocol.Result(id, new { inserted = false, reason = "injection_failed", stage = "unsafe_focus", waited });
            return;
        }
        var currentTargetId = evidence.GetValueOrDefault("focusTargetId") as string;
        var matches = expectedTargetId is null || expectedTargetId == currentTargetId;
        if (matches && (requireEmptySelection || expectedSelection is not null))
        {
            var selected = SelectionReader.Snapshot();
            var hasText = selected.TryGetValue("selectedText", out var selectedText);
            matches = expectedTargetId is not null && (requireEmptySelection
                ? selected.TryGetValue("reason", out var reason) && Equals(reason, "empty") && !hasText
                : hasText && string.Equals(selectedText as string, expectedSelection, StringComparison.Ordinal))
                && expectedTargetId == FocusContext.FocusedTargetIdentity();
        }
        if (!matches || !ValidWindow() || !Active())
        {
            HelperProtocol.Result(id, new { inserted = false, reason = Active() ? "target_changed" : "clipboard_protected" });
            return;
        }

        OnHookThread(() => TextInjector.Insert(
            text, archive, observe ? currentTargetId : null, target!.Value, Active,
                outcome => HelperProtocol.Result(id, new
                {
                    inserted = outcome.Inserted,
                    waited,
                    stage = outcome.Stage ?? (outcome.ReadWaitMs is null ? "clipboard_write" :
                        outcome.RenderFailures > 0 && !outcome.Inserted ? "render_failed" :
                        outcome.ReaderApp is "none" or "unknown" ? "reader_unknown" :
                        outcome.Inserted ? "target_read" :
                        outcome.Reason == "paste_not_consumed" ? "read_timeout" : "dispatch_interrupted"),
                    reason = outcome.Reason,
                    clipboardCopied = outcome.Reason == "paste_not_consumed",
                    readWaitMs = outcome.ReadWaitMs,
                    readerApp = outcome.ReaderApp,
                    skippedReaderApp = outcome.SkippedReaderApp,
                    renderFailures = outcome.RenderFailures,
                    renderError = outcome.RenderError,
                    observationTargetId = outcome.ObservationTargetId,
                })));
    }

    private static object PermissionSnapshot() => new
    {
        // Windows' low-level keyboard hookers, UI Automation, and SendInput do not require a separate
        // Accessibility permission; can be activated within the same user session.
        accessibility = true,
        microphone = MicrophonePermission(),
        keyMonitorRunning = OnHookThread(() => KeyboardMonitor.Shared.IsRunning),
    };

    private static void OnHookThread(Action action)
    {
        var current = host ?? throw new InvalidOperationException("hook_host_unavailable");
        if (current.InvokeRequired) current.Invoke(action);
        else action();
    }

    private static T OnHookThread<T>(Func<T> action)
    {
        var current = host ?? throw new InvalidOperationException("hook_host_unavailable");
        return current.InvokeRequired ? (T)current.Invoke(action) : action();
    }

    private static string MicrophonePermission()
    {
        try
        {
            using var key = Registry.CurrentUser.OpenSubKey(
                @"Software\Microsoft\Windows\CurrentVersion\CapabilityAccessManager\ConsentStore\microphone");
            var value = key?.GetValue("Value") as string;
            return string.Equals(value, "Deny", StringComparison.OrdinalIgnoreCase) ? "denied" : "granted";
        }
        catch
        {
            // The final decision on real device authorization is still made by Chromium's getUserMedia function; no action is taken at this stage.
            // If the registry read fails and a false positive occurs, it is marked as "rejected"; otherwise, the login page will permanently block the user.
            return "granted";
        }
    }

    private static void OpenPrivacySettings(JsonElement root)
    {
        var pane = root.TryGetProperty("pane", out var value) ? value.GetString() ?? "" : "";
        var uri = pane.Contains("Microphone", StringComparison.OrdinalIgnoreCase)
            ? "ms-settings:privacy-microphone"
            : "ms-settings:easeofaccess-keyboard";
        Process.Start(new ProcessStartInfo(uri) { UseShellExecute = true });
    }

    private static IReadOnlyList<IReadOnlyList<string>> ReadBindings(JsonElement root)
    {
        if (!root.TryGetProperty("capturedBindings", out var bindings) || bindings.ValueKind != JsonValueKind.Array)
            return Array.Empty<IReadOnlyList<string>>();

        return bindings.EnumerateArray()
            .Where(item => item.ValueKind == JsonValueKind.Array)
            .Select(item => (IReadOnlyList<string>)item.EnumerateArray()
                .Select(key => key.GetString())
                .Where(key => !string.IsNullOrEmpty(key))
                .Cast<string>()
                .ToArray())
            .ToArray();
    }

    private static IReadOnlyList<string> ReadBinding(JsonElement root)
    {
        if (!root.TryGetProperty("binding", out var binding) || binding.ValueKind != JsonValueKind.Array)
            return Array.Empty<string>();
        return binding.EnumerateArray()
            .Select(key => key.GetString())
            .Where(key => !string.IsNullOrEmpty(key))
            .Cast<string>()
            .ToArray();
    }

    private sealed class CommandHost : Form
    {
        internal CommandHost()
        {
            ShowInTaskbar = false;
            FormBorderStyle = FormBorderStyle.None;
            WindowState = FormWindowState.Minimized;
            StartPosition = FormStartPosition.Manual;
            Location = new Point(-32_000, -32_000);
            Size = new Size(1, 1);
            Opacity = 0;
        }

        protected override void SetVisibleCore(bool value) => base.SetVisibleCore(false);

        /// <summary>This form owns the clipboard while delivering text. It receives delayed rendering and clear notifications.</summary>
        protected override void WndProc(ref Message m)
        {
            if (TextInjector.HandleClipboardMessage(ref m)) return;
            base.WndProc(ref m);
        }

        protected override void Dispose(bool disposing)
        {
            if (disposing)
            {
                KeyboardMonitor.Shared.Stop();
            }
            base.Dispose(disposing);
        }
    }
}
