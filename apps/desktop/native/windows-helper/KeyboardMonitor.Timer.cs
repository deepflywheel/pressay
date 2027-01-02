namespace Pressay.WindowsHelper;

internal sealed partial class KeyboardMonitor
{
    // Run on the hook message loop so timer expiry cannot race a physical key.
    private System.Windows.Forms.Timer? altTimer;

    partial void SetAltTimer(bool enabled)
    {
        if (enabled && altTimer is null)
        {
            altTimer = new System.Windows.Forms.Timer { Interval = AltGrPairMs };
            altTimer.Tick += (_, _) => ResolveAlt();
        }
        if (altTimer is not null) altTimer.Enabled = enabled;
    }
}
