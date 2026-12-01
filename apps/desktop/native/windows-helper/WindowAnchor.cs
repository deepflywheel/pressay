using System.Runtime.InteropServices;

namespace Pressay.WindowsHelper;

/// <summary>
/// Surface-anchored window position fact (The anchor is the delivery target, not the cursor).
/// Obtains geometry only through Win32 window enumeration, not through UI Automation:
/// This query should not be delayed by the message loop of the target application on the 500ms polling hot path.
/// Return physical pixel coordinates; the main process scales and converts to DIP according to the display.
/// </summary>
internal static class WindowAnchor
{
    /// <summary>
    /// pid: The target to be frozen upon given. By default, it checks the foreground window. excludePid: Exclude Pressay from the list.
    /// Anchor point – When the user touches the capsule or Hub, the surface must remain in place. Minimization means the anchor point is unresolvable.
    /// </summary>
    internal static object Query(int? pid, int? excludePid)
    {
        if (pid is int targetPid) return QueryByProcess((uint)targetPid);

        var foreground = GetForegroundWindow();
        if (foreground == IntPtr.Zero) return NotFound("no_frontmost");
        GetWindowThreadProcessId(foreground, out var foregroundPid);
        if (excludePid is int self && foregroundPid == (uint)self) return NotFound("self");
        // The front window is where the user is currently located, without considering size preferences.
        return Describe(foreground)?.Payload ?? NotFound("no_window");
    }

    private static object QueryByProcess(uint targetPid)
    {
        // EnumWindows enumerates from top to bottom in Z-order; the first sufficiently large window in this process is the anchor point.
        // The application often comes with miniature auxiliary windows like toolbars, which are anchored to the wrong display, so they should be prioritized.
        // The dimensions are clearly those of a "real window"; all return to the first visible window only when they are too small.
        object? preferred = null;
        object? fallback = null;
        EnumWindows((window, _) =>
        {
            GetWindowThreadProcessId(window, out var ownerPid);
            if (ownerPid != targetPid) return true;
            var described = Describe(window);
            if (described is null) return true;
            if (described.Value.Preferred)
            {
                preferred = described.Value.Payload;
                return false;
            }
            fallback ??= described.Value.Payload;
            return true;
        }, IntPtr.Zero);
        return preferred ?? fallback ?? NotFound("no_window");
    }

    private static (object Payload, bool Preferred)? Describe(IntPtr window)
    {
        if (!IsWindowVisible(window) || IsIconic(window)) return null;
        if (!GetWindowRect(window, out var rect)) return null;
        var width = rect.Right - rect.Left;
        var height = rect.Bottom - rect.Top;
        if (width < 2 || height < 2) return null;
        return (
            new { found = true, x = rect.Left, y = rect.Top, width, height },
            width >= 64 && height >= 64);
    }

    private static object NotFound(string reason) => new { found = false, reason };

    private delegate bool EnumWindowsProc(IntPtr window, IntPtr data);

    [DllImport("user32.dll")]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool EnumWindows(EnumWindowsProc callback, IntPtr data);

    [DllImport("user32.dll")]
    private static extern IntPtr GetForegroundWindow();

    [DllImport("user32.dll")]
    private static extern uint GetWindowThreadProcessId(IntPtr window, out uint processId);

    [DllImport("user32.dll")]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool IsWindowVisible(IntPtr window);

    [DllImport("user32.dll")]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool IsIconic(IntPtr window);

    [DllImport("user32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool GetWindowRect(IntPtr window, out NativeRect rect);

    [StructLayout(LayoutKind.Sequential)]
    private struct NativeRect
    {
        internal int Left;
        internal int Top;
        internal int Right;
        internal int Bottom;
    }
}
