using System.Runtime.InteropServices;
using System.Text;

namespace Pressay.WindowsHelper;

/// <summary>
/// Is the system bar (taskbar) currently displayed at the bottom of a screen?
/// The same product rule as macOS: The criterion is where the taskbar is currently displayed, not which mode it is in.
/// Therefore, the three causes of automatic hiding, full-screen replacement, and hover activation converge into one fact.
///
/// Both sources are indispensable: the automatically hidden taskbar hides itself off the screen, leaving only one or two pixels, which are still discernible as a rectangle.
/// When covered by a full-screen window, its rectangle remains unchanged; it simply moves behind that window. It is necessary to check whether the foreground window covers the entire screen.
///
/// All read-only Win32, no hooking of threads: The animation is triggered in just a few milliseconds, and this sampling must keep up.
/// Receive physical pixel coordinates, same origin as anchor-bounds.
/// </summary>
internal static class SystemBar
{
    /// <summary>Use the nearest display when the rectangle falls outside all displays.</summary>
    private const uint MonitorDefaultToNearest = 2;
    /// <summary>The reveal animation takes about 300 ms. This polling interval tracks the top edge before the difference becomes visible.</summary>
    private static readonly TimeSpan SampleInterval = TimeSpan.FromMilliseconds(33);
    /// <summary>When auto-hide is active, the shell leaves only this much of the taskbar on screen to catch the pointer.</summary>
    private const int AutoHideSliverPixels = 4;
    /// <summary>Start fast polling when the pointer enters this strip. A pointer can reveal the system bar only near the bottom edge.</summary>
    private const int HotBandPixels = 200;
    /// <summary>Keep polling quickly for this duration after the last geometry change to capture the second half of the hide animation.</summary>
    private static readonly TimeSpan HotTail = TimeSpan.FromMilliseconds(500);
    /// <summary>Still poll the inactive area at this interval. Resizing the taskbar or entering or leaving fullscreen can happen without pointer movement near the bottom edge.</summary>
    private const int ColdSampleEvery = 15;

    private static readonly object Gate = new();
    private static NativeRect watched;
    private static int watchId;
    private static bool watching;
    private static Occupancy? lastState;
    private static int tick;
    private static DateTime lastChangeAt = DateTime.MinValue;

    /// <summary>
    /// The system bar is currently occupying the space at the bottom of this screen.
    /// Top cannot be simplified into a boolean: When the taskbar is automatically hidden, the system frees up the entire strip, allowing for a smaller usable area at the bottom.
    /// It's the physical bottom edge. Just knowing that it's there doesn't allow us to calculate where it is. The upper edge can only be measured from the native layer and then passed on.
    /// </summary>
    private readonly record struct Occupancy(bool Occupied, int? Top)
    {
        internal object Payload => Occupied && Top is int top
            ? new { occupied = true, top }
            : (object)new { occupied = Occupied };
    }

    /// <summary>Subscribe to system bar state for this display and emit the current value immediately. Emit subsequent events only when the state changes.</summary>
    internal static object Watch(int x, int y, int width, int height, int subscription)
    {
        var approximateDisplay = new NativeRect
        {
            Left = x,
            Top = y,
            Right = x + width,
            Bottom = y + height,
        };
        var display = NativeDisplayRect(approximateDisplay);
        Occupancy state;
        lock (Gate)
        {
            watched = display;
            watchId = subscription;
            state = Occupies(display);
            lastState = state;
            if (!watching)
            {
                watching = true;
                var thread = new Thread(SampleLoop)
                {
                    IsBackground = true,
                    Name = "pressay-system-bar",
                };
                thread.Start();
            }
        }
        return state.Payload;
    }

    /// <summary>
    /// Electron's DIP → Physical pixel rectangles will round up the right and bottom edges when scaled down to non-integer values;
    /// Testing shows that a resolution of 2560×1440 will be reported as 2562×1442. If using this approximate frame to determine whether the front-end window is...
    /// Fills the screen; a true full-screen window will be misjudged by two pixels, and the interface continues to stay above the hidden taskbar.
    ///
    /// MonitorFromRect first selects the target screen based on the maximum overlap, then GetMonitorInfo is called to return the information to Win32.
    /// Virtual screen coordinates; subsequent taskbars and full-screen windows all originate from the same coordinate source. Supports high DPI and multi-screen scaling.
    /// No longer relying on fixed tolerances for luck. Only retain the approximate range provided by the caller if the native query fails.
    /// </summary>
    private static NativeRect NativeDisplayRect(NativeRect approximate)
    {
        var monitor = MonitorFromRect(ref approximate, MonitorDefaultToNearest);
        if (monitor == IntPtr.Zero) return approximate;
        var information = new MonitorInformation
        {
            Size = Marshal.SizeOf<MonitorInformation>(),
        };
        return GetMonitorInfo(monitor, ref information)
            ? information.Monitor
            : approximate;
    }

    private static void SampleLoop()
    {
        while (true)
        {
            Thread.Sleep(SampleInterval);
            NativeRect display;
            int subscription;
            lock (Gate) { display = watched; subscription = watchId; }
            tick = unchecked(tick + 1);
            if (!IsHot(display) && tick % ColdSampleEvery != 0) continue;
            var state = Occupies(display);
            lock (Gate)
            {
                if (subscription != watchId || state.Equals(lastState)) continue;
                lastState = state;
                lastChangeAt = DateTime.UtcNow;
            }
            // Report only when the conclusion flips, this channel is completely quiet under steady-state conditions.
            HelperProtocol.Emit(state.Occupied && state.Top is int top
                ? new { type = "system-bar", watchId = subscription, occupied = true, top }
                : (object)new { type = "system-bar", watchId = subscription, occupied = state.Occupied });
        }
    }

    /// <summary>
    /// Should we really measure the geometry this time? It only happens when the pointer is close to the bottom. Cold area pressing.
    /// ColdSampleEvery avoids changes that affect the bottom edge (such as adjusting the taskbar size or entering and exiting the full screen).
    ///
    /// The pointer here only determines the <b>speed of sampling</b>. The location of drops is determined by a measurable system column geometry throughout the process.
    /// When the pointer skips the bottom edge and the system bar does not rise, the conclusion remains unchanged, with no movement on the surface.
    /// </summary>
    private static bool IsHot(NativeRect display)
    {
        DateTime changedAt;
        lock (Gate) changedAt = lastChangeAt;
        if (DateTime.UtcNow - changedAt < HotTail) return true;
        if (!GetCursorPos(out var pointer)) return true;
        return pointer.Y >= display.Bottom - HotBandPixels && pointer.Y <= display.Bottom
            && pointer.X >= display.Left && pointer.X <= display.Right;
    }

    private static Occupancy Occupies(NativeRect display)
    {
        if (ForegroundWindowCovers(display)) return new Occupancy(false, null);
        var taskbar = TaskbarRect(display, out var hiddenOnDisplay);
        // A hidden shell window can retain its full bounds. Only fall back to the work area
        // when no taskbar on this display could be measured at all.
        if (taskbar is not NativeRect bar) return new Occupancy(!hiddenOnDisplay, null);
        var visibleWidth = Math.Min(bar.Right, display.Right) - Math.Max(bar.Left, display.Left);
        var visibleHeight = Math.Min(bar.Bottom, display.Bottom) - Math.Max(bar.Top, display.Top);
        if (visibleWidth <= 0 || visibleHeight <= 0) return new Occupancy(false, null);
        // The one or two pixels revealed when automatically hidden are not considered part of the field: it is the trigger bar that is summoned, not a placeholder.
        if (visibleHeight <= AutoHideSliverPixels || visibleWidth <= AutoHideSliverPixels)
            return new Occupancy(false, null);
        // Side-mounted or top-mounted taskbar that does not occupy the bottom edge: Only when it falls below the bottom edge of this screen can it be considered a real obstruction.
        if (bar.Bottom < display.Bottom - AutoHideSliverPixels) return new Occupancy(false, null);
        return new Occupancy(true, bar.Top);
    }

    /// <summary>
    /// The task bar on this screen.
    ///
    /// Each screen has one instance: the main screen is Shell_TrayWnd, and the others are Shell_SecondaryTrayWnd.
    /// Only the main screen is considered; the surface on the secondary screen will be judged as not present due to the "read rectangle not on this screen".
    /// So it gets stuck at the bottom and covered by the taskbar on this screen—this is the kind of obstruction that needs to be fixed.
    /// Use a real-time rectangle instead of ABM_GETTASKBARPOS: The latter provides a docking position, which cannot be animated when summoned.
    /// </summary>
    private static NativeRect? TaskbarRect(NativeRect display, out bool hiddenOnDisplay)
    {
        hiddenOnDisplay = false;
        NativeRect? best = null;
        var bestOverlap = 0L;
        foreach (var window in TaskbarWindows())
        {
            if (!GetWindowRect(window, out var rect)) continue;
            var width = Math.Min(rect.Right, display.Right) - Math.Max(rect.Left, display.Left);
            var height = Math.Min(rect.Bottom, display.Bottom) - Math.Max(rect.Top, display.Top);
            if (width <= 0 || height <= 0) continue;
            if (!IsWindowVisible(window))
            {
                hiddenOnDisplay = true;
                continue;
            }
            var overlap = (long)width * height;
            if (overlap <= bestOverlap) continue;
            bestOverlap = overlap;
            best = rect;
        }
        return best;
    }

    private static IEnumerable<IntPtr> TaskbarWindows()
    {
        var primary = FindWindow("Shell_TrayWnd", null);
        if (primary != IntPtr.Zero) yield return primary;
        var secondary = IntPtr.Zero;
        while (true)
        {
            secondary = FindWindowEx(IntPtr.Zero, secondary, "Shell_SecondaryTrayWnd", null);
            if (secondary == IntPtr.Zero) yield break;
            yield return secondary;
        }
    }

    /// <summary>
    /// Windows only removes the taskbar when the full-screen window is in front of it. Therefore, the criterion is that the front window fills the screen.
    /// The desktop and Shell's own windows fill the entire screen, but they never cover the taskbar, so they must be excluded first.
    /// </summary>
    private static bool ForegroundWindowCovers(NativeRect display)
    {
        var foreground = GetForegroundWindow();
        if (foreground == IntPtr.Zero) return false;
        if (foreground == GetShellWindow() || foreground == GetDesktopWindow()) return false;

        var className = new StringBuilder(256);
        if (GetClassName(foreground, className, className.Capacity) > 0)
        {
            var name = className.ToString();
            if (name is "Progman" or "WorkerW" or "Shell_TrayWnd" or "Shell_SecondaryTrayWnd")
                return false;
        }

        if (!GetWindowRect(foreground, out var rect)) return false;
        // Relax by one pixel: The rounding difference between the window and the display border should not be referred to as "not fully covered".
        return rect.Left <= display.Left + 1 && rect.Top <= display.Top + 1 &&
            rect.Right >= display.Right - 1 && rect.Bottom >= display.Bottom - 1;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct NativePoint
    {
        internal int X;
        internal int Y;
    }

    [DllImport("user32.dll")]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool GetCursorPos(out NativePoint point);

    [StructLayout(LayoutKind.Sequential)]
    private struct NativeRect
    {
        internal int Left;
        internal int Top;
        internal int Right;
        internal int Bottom;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct MonitorInformation
    {
        internal int Size;
        internal NativeRect Monitor;
        internal NativeRect WorkArea;
        internal uint Flags;
    }

    [DllImport("user32.dll")]
    private static extern IntPtr MonitorFromRect(
        ref NativeRect rectangle,
        uint flags);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool GetMonitorInfo(
        IntPtr monitor,
        ref MonitorInformation information);

    [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern IntPtr FindWindow(string className, string? windowName);

    [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern IntPtr FindWindowEx(
        IntPtr parent,
        IntPtr childAfter,
        string className,
        string? windowName);

    [DllImport("user32.dll")]
    private static extern IntPtr GetForegroundWindow();

    [DllImport("user32.dll")]
    private static extern IntPtr GetShellWindow();

    [DllImport("user32.dll")]
    private static extern IntPtr GetDesktopWindow();

    [DllImport("user32.dll")]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool IsWindowVisible(IntPtr window);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern int GetClassName(IntPtr window, StringBuilder className, int maximum);

    [DllImport("user32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool GetWindowRect(IntPtr window, out NativeRect rect);
}
