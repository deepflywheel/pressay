using System.Diagnostics;
using System.IO;
using System.Text;
using System.Text.Json;
using Microsoft.Win32;

namespace Pressay.WindowsHelper;

internal static class Program
{
    private static CommandHost? host;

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
                case "insert-text":
                    {
                        var text = root.TryGetProperty("text", out var value) ? value.GetString() ?? "" : "";
                        var expectedTargetId = root.TryGetProperty("expectedTargetId", out var targetValue)
                            ? targetValue.GetString()
                            : null;
                        var targetMatches =
                            expectedTargetId is null ||
                            string.Equals(
                                expectedTargetId,
                                FocusContext.FocusedTargetIdentity(),
                                StringComparison.Ordinal);
                        if (!targetMatches)
                        {
                            HelperProtocol.Result(id, new { inserted = false, reason = "target_changed" });
                            return;
                        }
                        // Clipboard, delayed rendering messages, and recovery timers all belong to the WinForms STA message loop.
                        // command-reader is a MTA without a message loop; creating a Timer there will never tick.
                        // The transfer text will remain in the user's clipboard permanently. The hidden form thread will be executed uniformly.
                        // The result is not returned until the target reads the text or a timeout occurs, so no waiting is done here.
                        var requireEmptySelection = root.TryGetProperty("requireEmptySelection", out var emptyFlag) && emptyFlag.ValueKind == JsonValueKind.True;
                        var expectedSelection = root.TryGetProperty("expectedSelection", out var selectionValue) &&
                            selectionValue.ValueKind == JsonValueKind.String ? selectionValue.GetString() : null;
                        if (requireEmptySelection || expectedSelection is not null)
                        {
                            var selected = SelectionReader.Snapshot();
                            var hasSelectedText = selected.TryGetValue("selectedText", out var selectedText);
                            var selectionMatches = requireEmptySelection
                                ? selected.TryGetValue("reason", out var reason) && Equals(reason, "empty") && !hasSelectedText
                                : hasSelectedText && string.Equals(selectedText as string, expectedSelection, StringComparison.Ordinal);
                            if (!selectionMatches || expectedTargetId != FocusContext.FocusedTargetIdentity())
                            {
                                HelperProtocol.Result(id, new { inserted = false, reason = "target_changed" });
                                return;
                            }
                        }
                        var captureObservationTarget = root.TryGetProperty("captureObservationTarget", out var observeTarget)
                            && observeTarget.ValueKind == JsonValueKind.True;
                        // UIA remains in the MTA command thread, isolated from the STA's clipboard message loop.
                        var observationTargetId = captureObservationTarget ? FocusContext.FocusedTargetIdentity() : null;
                        var archive = OnHookThread(() => TextInjector.Prepare(host!.Handle));
                        OnHookThread(() => TextInjector.Insert(
                            text,
                            archive,
                            observationTargetId,
                            outcome => HelperProtocol.Result(id, new
                            {
                                inserted = outcome.Inserted,
                                reason = outcome.Reason,
                                readWaitMs = outcome.ReadWaitMs,
                                readerApp = outcome.ReaderApp,
                                skippedReaderApp = outcome.SkippedReaderApp,
                                renderFailures = outcome.RenderFailures,
                                renderError = outcome.RenderError,
                                observationTargetId = outcome.ObservationTargetId,
                            })));
                        return;
                    }
                case "context":
                    HelperProtocol.Result(id, FocusContext.Snapshot());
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
                                Coordinate("height")));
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
