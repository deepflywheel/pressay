using System.IO;

namespace Pressay.WindowsHelper;

/// <summary>
/// Windows Cross-App Text Injection: Temporarily writes to the clipboard and pastes synchronously to the classic editing controls.
/// Other controls are combined using Ctrl+V. After the target reads the main text, the clipboard is restored to its original state. Multiple lines of content are written once, intact.
/// Direct character-by-character processing of SendInput is affected by the current keyboard layout, and Chinese characters and combined characters are particularly susceptible to corruption.
///
/// Delayed Rendering: Hidden form holds clipboard, only declared
/// CF_UNICODETEXT, will only deliver the text when WM_RENDERFORMAT is received—this time the reading is done
/// The only credential for "Pasted Received". The fact that the composite key has been queued does not mean that the target has processed it: The target is busy.
/// The old implementation restores after 400ms, and the target is read only after the restoration. What is shown is the user's original clipboard, which was successfully reported.
/// There is an upper limit for waiting to read. If the timeout occurs, the delivery is considered failed. The main text remains in the clipboard and will not be restored to the original clipboard.
///
/// "Write Only, Read Only": This file has no entry point for reading target application content—0.2 selection read.
/// (UIA election district + combined Ctrl+C) has been removed as part of the overall question/translation mode.
/// </summary>
internal static class TextInjector
{
    private const ushort VkV = 0x56;

    /// <summary>Maximum wait for the target to read the text, shared with macOS. The main process insert-text request must have a longer timeout.</summary>
    private const int ReadTimeoutMs = 3_000;

    /// <summary>Grace period between text consumption and clipboard restoration. Some apps read several text representations during one paste.</summary>
    private const int RestoreGraceAfterReadMs = 400;

    /// <summary>Time limit for retrying clipboard restoration while we still own it. The target process can briefly hold the clipboard open.</summary>
    private const int RestoreRetryMs = 2_000;

    /// <summary>
    /// clipboard history and cloud synchronization exemption marker (Win10+ agreed format);
    /// The transfer content is transient and should not be recorded in the Win+V history.
    /// </summary>
    private const string ExcludeFromHistoryFormat = "CanIncludeInClipboardHistory";
    private const string ExcludeFromMonitorFormat = "ExcludeClipboardContentFromMonitorProcessing";

    private enum PasteState
    {
        Waiting,
        Read,
        Abandoned,
    }

    /// <summary>
    /// A single injection for ending and diagnosis: reading the wait (paste to someone to retrieve the main text) and reading the process name.
    /// Reading the signal only proves that someone has read it. The reader uses this to distinguish between the target and bypass programs that preemptively read the clipboard.
    /// </summary>
    internal sealed record InsertOutcome(
        bool Inserted, string? Reason, long? ReadWaitMs, string? ReaderApp, string? SkippedReaderApp,
        int RenderFailures = 0, int? RenderError = null, string? ObservationTargetId = null, string? Stage = null);

    /// <summary>Pending delivery advertised on the clipboard and awaiting the target read. Access it only on the hidden form’s STA thread.</summary>
    private sealed class DeferredPaste
    {
        private Action<InsertOutcome>? completion;

        internal DeferredPaste(string text, DataObject? archived, string? observationTargetId, Action<InsertOutcome> completion)
        {
            Text = text;
            Archived = archived;
            ObservationTargetId = observationTargetId;
            this.completion = completion;
        }

        internal string Text { get; }
        internal DataObject? Archived { get; }
        internal PasteState State { get; set; } = PasteState.Waiting;
        internal System.Windows.Forms.Timer? Timeout { get; set; }
        /// <summary>Time the paste was dispatched. Wait for a read only after dispatch.</summary>
        internal System.Diagnostics.Stopwatch? KeyPosted { get; set; }
        internal string? ReaderApp { get; set; }
        /// <summary>Target processes at paste dispatch. An empty set means no target could be identified.</summary>
        internal Win32.PasteTarget Target { get; set; }
        internal HashSet<uint> TargetProcessIds { get; set; } = [];
        /// <summary>First blocked non-target reader, for diagnostics.</summary>
        internal string? SkippedReaderApp { get; set; }
        /// <summary>Text handoff in progress inside WM_RENDERFORMAT. Clipboard callbacks during handoff cannot change the delivery outcome.</summary>
        internal bool Rendering { get; set; }
        /// <summary>Failed text handoff count and latest Win32 error code, for diagnostics.</summary>
        internal int RenderFailures { get; set; }
        internal int? RenderError { get; set; }
        internal string? ObservationTargetId { get; }

        /// <summary>Return one result per delivery. A clear triggered by restoration or a late read cannot change it.</summary>
        internal void Settle(bool inserted, string? reason, string? stage = null)
        {
            Timeout?.Stop();
            Timeout?.Dispose();
            Timeout = null;
            var pending = completion;
            if (pending is null) return;
            completion = null;
            pending(new InsertOutcome(
                inserted, reason, KeyPosted?.ElapsedMilliseconds, ReaderApp, SkippedReaderApp, RenderFailures, RenderError,
                inserted ? ObservationTargetId : null, stage));
        }
    }

    /// <summary>
    /// Restored user clipboard. When two deliveries are close in time, if the second delivery archives the current clipboard, what is captured is
    /// First intermediate text, user actual content will be permanently removed; therefore, new deliveries are not yet completed, and restoration and archiving are in progress.
    /// </summary>
    private sealed class PendingRestore(DataObject? archived, System.Windows.Forms.Timer timer)
    {
        internal DataObject? Archived { get; } = archived;
        internal System.Windows.Forms.Timer Timer { get; } = timer;
        internal long HandoffUntil { get; set; }
        internal TaskCompletionSource<uint>? AnonymousRead { get; set; }
    }

    private static IntPtr owner;

    /// <summary>Keep the text after timeout until the clipboard is replaced. A late read may still retrieve it after the delivery has failed.</summary>
    private static DeferredPaste? deferred;

    private static PendingRestore? pendingRestore;

    // Only query on the clipboard STA. Wait on the MTA so rendering, restore,
    // cancellation and the keyboard hook keep running during the grace period.
    internal static Task<uint>? PendingAnonymousRead() =>
        pendingRestore?.AnonymousRead is { } handoff && Win32.GetClipboardOwner() == owner
            ? handoff.Task : null;

    internal sealed record ClipboardArchive(uint Sequence, DataObject? Contents);

    internal static ClipboardArchive? Prepare(IntPtr clipboardOwner)
    {
        owner = clipboardOwner;
        var sequence = Win32.GetClipboardSequenceNumber();
        if (sequence == 0) return null;
        try
        {
            var contents = TakeUserArchive();
            return sequence == Win32.GetClipboardSequenceNumber()
                ? new ClipboardArchive(sequence, contents) : null;
        }
        catch (Exception error)
        {
            HelperProtocol.Log($"clipboard_archive_failed:{error.GetType().Name}");
            return null;
        }
    }

    /// <summary>Return after the target reads the text or the wait times out. Both the call and callback run on the hidden form’s STA thread.</summary>
    internal static void Insert(
        string text, ClipboardArchive? backup, string? observationTargetId, Win32.PasteTarget target,
        Func<bool> active, Action<InsertOutcome> completion)
    {
        if (text.Length == 0)
        {
            completion(new InsertOutcome(true, null, null, null, null));
            return;
        }
        bool CanCommit() => active() && Win32.CurrentPasteTarget() == target;
        if (backup is null || !CanCommit())
        {
            completion(new InsertOutcome(false, "clipboard_protected", null, null, null, Stage: "revalidation"));
            return;
        }
        if (!Win32.IsClassicEdit(target.Focus) && Win32.PasteModifierHeld())
        {
            completion(new InsertOutcome(false, "clipboard_protected", null, null, null, Stage: "modifier_held"));
            return;
        }
        var archived = backup.Contents;
        var paste = new DeferredPaste(text, archived, observationTargetId, completion);
        try
        {
            if (!WriteDeferred(backup.Sequence, CanCommit, out var replaced))
            {
                paste.Settle(false, "clipboard_protected", replaced ? "provider" :
                    !CanCommit() ? "revalidation" :
                    Win32.GetClipboardSequenceNumber() != backup.Sequence ? "clipboard_changed" : "clipboard_write");
                if (replaced) RestoreClipboard(archived);
                return;
            }
            deferred = paste;
            paste.Target = target;
            paste.TargetProcessIds = Win32.ForegroundProcessIds();
            // Timing must start before sending: The WM_PASTE for the classic edit box is synchronous, meaning the reading occurs during the sending process.
            paste.KeyPosted = System.Diagnostics.Stopwatch.StartNew();
            // A timed-out synchronous message can still take effect. Never send a second paste.
            if (!CanCommit() || Win32.GetClipboardOwner() != owner ||
                (Win32.IsClassicEdit(target.Focus)
                    ? !Win32.TrySendClipboardMessage(Win32.WmPaste, target, active)
                    : !CanCommit() || !Win32.SendChord((ushort)Win32.VkControl, VkV)))
            {
                Abandon(paste, "clipboard_protected");
                RestoreClipboard(archived);
                return;
            }
        }
        catch (Exception error)
        {
            HelperProtocol.Log($"insert_text_failed:{error.GetType().Name}");
            Abandon(paste, "clipboard_protected");
            RestoreClipboard(archived);
            return;
        }
        // The WM_PASTE of the classic edit box is synchronous: the data is usually already read and settled when it is returned.
        if (paste.State != PasteState.Waiting) return;
        var timeout = new System.Windows.Forms.Timer { Interval = ReadTimeoutMs };
        timeout.Tick += (_, _) => TimedOut(paste);
        paste.Timeout = timeout;
        timeout.Start();
    }

    /// <summary>Clipboard owner message forwarded by the hidden form. Returns true if handled.</summary>
    internal static bool HandleClipboardMessage(ref Message message)
    {
        switch (message.Msg)
        {
            case Win32.WmRenderFormat:
                if ((uint)message.WParam.ToInt64() != Win32.CfUnicodeText || deferred is not { } paste) return false;
                // The reader is currently opening a clipboard. Only the target's own clipboard synchronization process, such as msrdc of WSLg, is recognized.
                // Pick up the item a few milliseconds after each change, and ignore transient markers. If the target is considered as "written", the text will not be entered into the input box.
                // The bypass reader cannot obtain the main text, so the format is maintained for delayed rendering. The target will receive a WM_RENDERFORMAT when it retrieves it.
                var reader = Reader();
                // Automatic delivery is bound to the dispatch target. After timeout the
                // user may switch to a different foreground editor and paste manually.
                var allowedReaders = paste.State == PasteState.Waiting
                    ? paste.TargetProcessIds
                    : Win32.ForegroundProcessIds();
                // OpenClipboard(NULL) is legal. No window means no reader PID, so
                // require the original foreground process and control to still match.
                if (reader.ProcessId is null && paste.State == PasteState.Waiting &&
                    (Win32.CurrentPasteTarget() != paste.Target || !allowedReaders.Overlaps(Win32.ForegroundProcessIds())))
                {
                    paste.SkippedReaderApp ??= "unknown";
                    message.Result = IntPtr.Zero;
                    return true;
                }
                if (reader.ProcessId is uint readerProcess && !allowedReaders.Contains(readerProcess))
                {
                    paste.SkippedReaderApp ??= reader.Name;
                    message.Result = IntPtr.Zero;
                    return true;
                }
                // The goal is achieved only when the transfer is successful: The clipboard session of the recipient may have ended before we process this message.
                // SetClipboardData reported error 1418 (ERROR_CLIPBOARD_NOT_OPEN); the actual data was not sent at all.
                // Reading the text first will clear the pending content. Subsequent retries by the reader will only result in empty text, while the delivery is considered successful as reported.
                // Rendering during submission period: Synchronous callbacks should not be marked as "replaced".
                bool rendered;
                paste.Rendering = true;
                try
                {
                    rendered = Win32.SetClipboardText(paste.Text);
                }
                finally
                {
                    paste.Rendering = false;
                }
                if (!rendered)
                {
                    paste.RenderFailures += 1;
                    paste.RenderError = Win32.LastClipboardError;
                    HelperProtocol.Log($"clipboard_render_failed:{Win32.LastClipboardError}:owner={(Win32.GetClipboardOwner() == owner ? "self" : "other")}");
                    message.Result = IntPtr.Zero;
                    return true;
                }
                paste.ReaderApp ??= reader.Name;
                Read(paste);
                message.Result = IntPtr.Zero;
                return true;
            case Win32.WmRenderAllFormats:
                MaterializeBeforeExit();
                message.Result = IntPtr.Zero;
                return true;
            case Win32.WmDestroyClipboard:
                if (deferred is { } released) Released(released);
                return false;
            default:
                return false;
        }
    }

    /// <summary>
    /// The process that is opening the clipboard window; the reader side cannot identify the clipboard opened as an empty window (ProcessId is empty, marked none).
    /// Only processed according to the target. Only metadata such as process number and process name is taken, consistent with the delivery pre-checking record front-end application. No actual text is read.
    /// </summary>
    private static (uint? ProcessId, string Name) Reader()
    {
        var window = Win32.GetOpenClipboardWindow();
        if (window == IntPtr.Zero) return (null, "none");
        Win32.GetWindowThreadProcessId(window, out var processId);
        if (processId == 0) return (null, "unknown");
        try
        {
            using var process = System.Diagnostics.Process.GetProcessById((int)processId);
            var name = new string(process.ProcessName.Select(c => char.IsAsciiLetterOrDigit(c) || c is '.' or '_' or '-' ? c : '_').ToArray());
            return (processId, name.Length == 0 ? "unknown" : name);
        }
        catch
        {
            return (processId, "unknown");
        }
    }

    private static bool WriteDeferred(uint sequence, Func<bool> canCommit, out bool replaced)
    {
        replaced = false;
        if (!Win32.OpenClipboardWithRetry(owner)) return false;
        try
        {
            if (!canCommit() || Win32.GetClipboardSequenceNumber() != sequence || !Win32.EmptyClipboard()) return false;
            replaced = true;
            if (pendingRestore is { } inherited)
            {
                pendingRestore = null;
                inherited.AnonymousRead?.TrySetResult(0);
                inherited.Timer.Stop();
                inherited.Timer.Dispose();
            }
            return
                Win32.DeclareDeferredClipboardFormat(Win32.CfUnicodeText) &&
                Win32.SetClipboardBytes(Win32.RegisterClipboardFormat(ExcludeFromHistoryFormat), BitConverter.GetBytes(0)) &&
                Win32.SetClipboardBytes(Win32.RegisterClipboardFormat(ExcludeFromMonitorFormat), BitConverter.GetBytes(0));
        }
        finally
        {
            Win32.CloseClipboard();
        }
    }

    /// <summary>
    /// Obtain the "actual clipboard of the user" before this write operation. If the delayed text from the previous operation is still pending, archiving it will trigger the operation.
    /// Our own WM_RENDERFORMAT, forging a "target read" once; taking over the archive based on the state of the previous transaction or archiving according to the original text.
    /// </summary>
    private static DataObject? TakeUserArchive()
    {
        if (pendingRestore is { } inherited)
        {
            // The grace period clipboard has been replaced by someone else: That's the user's current content, no old archives will be taken over.
            if (Win32.GetClipboardOwner() == owner)
            {
                // The MTA revalidates between Prepare and Insert. Do not let our
                // own timer invalidate that backup mid-check. Keep the timer
                // alive so rejected requests still restore without a new paste.
                inherited.HandoffUntil = Environment.TickCount64 + 200;
                return inherited.Archived;
            }
        }
        if (deferred is { } previous && Win32.GetClipboardOwner() == owner)
        {
            // Preparing a backup must not detach the provider. Revalidation may still
            // reject this delivery, and a manual paste must continue to work.
            if (previous.State != PasteState.Abandoned)
                throw new InvalidOperationException("clipboard_delivery_pending");
            var archive = new DataObject();
            archive.SetData(DataFormats.UnicodeText, true, previous.Text);
            return archive;
        }
        return ArchiveClipboard();
    }

    private static void Read(DeferredPaste paste)
    {
        // Timeout Late Reading: The text remains as it was, but the delivery was already deemed unsuccessful, and it will not be restored.
        if (paste.State != PasteState.Waiting) return;
        paste.State = PasteState.Read;
        if (deferred == paste) deferred = null;
        ScheduleRestore(paste.Archived);
        // An anonymous read cannot identify the target. Do not let the next
        // delivery overwrite this text before a slow editor finishes its paste.
        if (paste.ReaderApp is "none" or "unknown" && pendingRestore is { } pending)
            pending.AnonymousRead = new(TaskCreationOptions.RunContinuationsAsynchronously);
        paste.Settle(true, null);
    }

    private static void Released(DeferredPaste paste)
    {
        if (paste.Rendering) return;
        if (deferred == paste) deferred = null;
        if (paste.State != PasteState.Waiting) return;
        // The clipboard was cleared by someone before reading: The target cannot obtain the main text again, so it is ended without being read; the new content belongs to someone else, and it will not be restored.
        paste.State = PasteState.Abandoned;
        paste.Settle(false, "clipboard_protected");
    }

    private static void TimedOut(DeferredPaste paste)
    {
        if (paste.State != PasteState.Waiting) return;
        if (deferred != paste || Win32.GetClipboardOwner() != owner)
        {
            Released(paste);
            return;
        }
        // Timeout Unread: The original clipboard is not restored. The text remains in the clipboard, and the main process will notify about the delivery failure.
        paste.State = PasteState.Abandoned;
        paste.Settle(false, "paste_not_consumed");
    }

    private static void Abandon(DeferredPaste paste, string reason)
    {
        paste.State = PasteState.Abandoned;
        if (deferred == paste) deferred = null;
        paste.Settle(false, reason);
    }

    /// <summary>
    /// Before the owner window is destroyed (helper exits), the system requires the surrender of all delayed formats; otherwise, the text will disappear with the process.
    /// The clipboard is not open: Open it yourself, confirm that you are still the owner before writing, do not clear it.
    /// </summary>
    private static void MaterializeBeforeExit()
    {
        if (deferred is not { } paste) return;
        deferred = null;
        var materialized = false;
        if (Win32.OpenClipboardWithRetry(owner))
        {
            try
            {
                materialized = Win32.GetClipboardOwner() == owner && Win32.SetClipboardText(paste.Text);
            }
            finally
            {
                Win32.CloseClipboard();
            }
        }
        if (paste.State != PasteState.Waiting) return;
        paste.State = PasteState.Abandoned;
        paste.Settle(false, materialized ? "paste_not_consumed" : "clipboard_protected");
    }

    private static void ScheduleRestore(DataObject? archived)
    {
        var restoreAfter = DateTime.UtcNow.AddMilliseconds(RestoreGraceAfterReadMs);
        var restoreDeadline = restoreAfter.AddMilliseconds(RestoreRetryMs);
        var timer = new System.Windows.Forms.Timer { Interval = 100 };
        var pending = new PendingRestore(archived, timer);
        pendingRestore = pending;
        void Finish(uint restoredSequence = 0)
        {
            pending.AnonymousRead?.TrySetResult(restoredSequence);
            timer.Stop();
            timer.Dispose();
            if (pendingRestore == pending) pendingRestore = null;
        }
        timer.Tick += (_, _) =>
        {
            if (DateTime.UtcNow < restoreAfter) return;
            if (Environment.TickCount64 < pending.HandoffUntil && DateTime.UtcNow < restoreDeadline) return;
            // The grace period clipboard was replaced by a third party: the owner is no longer this form, and the user's new content takes precedence.
            if (Win32.GetClipboardOwner() != owner)
            {
                Finish();
                return;
            }
            // The clipboard may be temporarily occupied by the target process; retry when ownership is still held.
            // Diagnose clearly after a maximum of two seconds, without allowing instantaneous lock competition to lead to permanent leakage of transferred data.
            if (TryRestoreClipboard(archived))
            {
                Finish(Win32.GetClipboardSequenceNumber());
                return;
            }
            if (DateTime.UtcNow < restoreDeadline) return;
            Finish();
            HelperProtocol.Log("clipboard_restore_failed:timeout");
        };
        timer.Start();
    }

    private static DataObject? ArchiveClipboard()
    {
        var source = Clipboard.GetDataObject();
        var formats = source?.GetFormats(false);
        if (source is null || formats is null || formats.Length == 0)
        {
            if (Win32.IsClipboardEmpty(owner)) return null;
            throw new InvalidOperationException("clipboard_unavailable");
        }

        var archive = new DataObject();
        foreach (var format in formats)
        {
            // Do not take ownership unless every advertised value can survive replacing its source.
            var value = source.GetData(format, false)
                ?? throw new InvalidOperationException("clipboard_format_unavailable");
            if (value is Stream stream)
            {
                var copy = new MemoryStream();
                var position = stream.Position;
                try
                {
                    stream.Position = 0;
                    stream.CopyTo(copy);
                }
                finally { stream.Position = position; }
                copy.Position = 0;
                value = copy;
            }
            else if (value is System.Drawing.Image image) value = image.Clone();
            archive.SetData(format, false, value);
        }
        return archive;
    }

    private static bool TryRestoreClipboard(DataObject? archive)
    {
        try
        {
            if (archive is null) Clipboard.Clear();
            else Clipboard.SetDataObject(archive, true);
            return true;
        }
        catch
        {
            return false;
        }
    }

    private static void RestoreClipboard(DataObject? archive)
    {
        if (Win32.GetClipboardOwner() == owner && !TryRestoreClipboard(archive))
            HelperProtocol.Log("clipboard_restore_failed:immediate");
    }
}
