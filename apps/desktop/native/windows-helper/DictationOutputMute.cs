using System.IO;
using System.Runtime.InteropServices;

namespace Pressay.WindowsHelper;

internal sealed class DictationOutputMute
{
    private static readonly Guid EndpointVolumeId = new("5CDF2C82-841E-4546-9722-0CF74078229A");
    private static readonly Guid DeviceEnumeratorId = new("BCDE0395-E52F-467C-8E3D-C4579291692E");
    private readonly Dictionary<string, OutputMuteObserver> outputs = new(StringComparer.Ordinal);

    internal static int Run()
    {
        var inputClosed = Task.Run(() =>
        {
            try
            {
                using var input = Console.OpenStandardInput();
                input.ReadByte();
            }
            catch (IOException) { }
        });

        // The main thread is STA and has no message pump in this mode. Keep Core Audio on the MTA.
        return Task.Run(() => new DictationOutputMute().Watch(inputClosed)).GetAwaiter().GetResult();
    }

    private int Watch(Task inputClosed)
    {
        IMMDeviceEnumerator? enumerator = null;
        var failed = false;
        try
        {
            while (!inputClosed.IsCompleted)
            {
                IMMDevice? device = null;
                try
                {
                    enumerator ??= (IMMDeviceEnumerator)Activator.CreateInstance(
                        Type.GetTypeFromCLSID(DeviceEnumeratorId, throwOnError: true)!)!;
                    // eRender, eMultimedia: capture endpoints remain untouched.
                    device = enumerator.GetDefaultAudioEndpoint(0, 1);
                    Visit(device.GetId(), () =>
                    {
                        var iid = EndpointVolumeId;
                        return (IAudioEndpointVolume)device.Activate(ref iid, 23, IntPtr.Zero);
                    });
                }
                catch (COMException)
                {
                    // Endpoint discovery or activation can fail transiently during a device switch.
                }
                finally
                {
                    if (device is not null) Marshal.ReleaseComObject(device);
                }
                if (inputClosed.Wait(250)) break;
            }
        }
        finally
        {
            failed = !Restore();
            if (enumerator is not null) Marshal.ReleaseComObject(enumerator);
        }
        return failed ? 1 : 0;
    }

    internal void Visit(string id, Func<IAudioEndpointVolume> activate)
    {
        if (!outputs.TryGetValue(id, out var output))
            outputs.Add(id, output = new OutputMuteObserver());
        output.TryMute(activate);
    }

    internal bool Restore()
    {
        var restored = true;
        foreach (var output in outputs.Values)
        {
            try { restored &= output.Restore(); }
            catch (COMException) { restored = false; }
        }
        outputs.Clear();
        return restored;
    }

    [ComImport, Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IMMDeviceEnumerator
    {
        void EnumAudioEndpoints();
        IMMDevice GetDefaultAudioEndpoint(int dataFlow, int role);
    }

    [ComImport, Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IMMDevice
    {
        [return: MarshalAs(UnmanagedType.IUnknown)]
        object Activate(ref Guid iid, uint context, IntPtr parameters);
        void OpenPropertyStore();
        [return: MarshalAs(UnmanagedType.LPWStr)]
        string GetId();
    }
}

[ComImport, Guid("5CDF2C82-841E-4546-9722-0CF74078229A"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
internal interface IAudioEndpointVolume
{
    void RegisterControlChangeNotify(IAudioEndpointVolumeCallback callback);
    void UnregisterControlChangeNotify(IAudioEndpointVolumeCallback callback);
    // Unused vtable slots through GetChannelVolumeLevelScalar.
    void GetChannelCount();
    void SetMasterVolumeLevel();
    void SetMasterVolumeLevelScalar();
    void GetMasterVolumeLevel();
    void GetMasterVolumeLevelScalar();
    void SetChannelVolumeLevel();
    void SetChannelVolumeLevelScalar();
    void GetChannelVolumeLevel();
    void GetChannelVolumeLevelScalar();

    [PreserveSig]
    int SetMute([MarshalAs(UnmanagedType.Bool)] bool mute, in Guid eventContext);
    [return: MarshalAs(UnmanagedType.Bool)]
    bool GetMute();
}

// Only the fixed prefix of AUDIO_VOLUME_NOTIFICATION_DATA is needed.
[StructLayout(LayoutKind.Sequential)]
public struct VolumeNotification
{
    public Guid Context;
    public int Muted;
}

[ComVisible(true), Guid("657804FA-D6AD-4496-8A60-352752AF4F89"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface IAudioEndpointVolumeCallback
{
    [PreserveSig]
    int OnNotify(in VolumeNotification notification);
}

[ComVisible(true), ClassInterface(ClassInterfaceType.None)]
public sealed class OutputMuteObserver : IAudioEndpointVolumeCallback
{
    private readonly Guid context = Guid.NewGuid();
    private IAudioEndpointVolume? volume;
    private bool ownsMute;
    private volatile bool alreadyMuted;
    private volatile bool manuallyUnmuted;

    public int OnNotify(in VolumeNotification notification)
    {
        // Never call back into Core Audio from the notification thread. A volume-only change
        // while muted must not cancel restoration; an unmute followed by a mute must.
        if (notification.Context != context)
        {
            if (notification.Muted == 0) manuallyUnmuted = true;
            else alreadyMuted = true;
        }
        return 0;
    }

    internal void TryMute(Func<IAudioEndpointVolume> activate)
    {
        if (ownsMute || alreadyMuted) return;
        // After a failed attempt, keep observing until the next poll, then obtain a fresh
        // endpoint in case the previous handle was invalidated during a device switch.
        Disconnect();
        var next = activate();
        try { next.RegisterControlChangeNotify(this); }
        catch
        {
            Release(next);
            throw;
        }
        volume = next;
        if (volume.GetMute())
        {
            alreadyMuted = true;
            return;
        }
        manuallyUnmuted = false;
        if (alreadyMuted) return;
        var result = volume.SetMute(true, context);
        // S_FALSE means another client muted first. A failed HRESULT remains retryable.
        if (result == 0) ownsMute = true;
        else if (result > 0) alreadyMuted = true;
    }

    internal bool Restore()
    {
        try
        {
            if (!ownsMute || volume is null || !volume.GetMute() || manuallyUnmuted) return true;
            return volume.SetMute(false, context) >= 0;
        }
        finally { Disconnect(); }
    }

    private void Disconnect()
    {
        if (volume is null) return;
        var previous = volume;
        volume = null;
        try { previous.UnregisterControlChangeNotify(this); }
        finally { Release(previous); }
    }

    private static void Release(IAudioEndpointVolume endpoint)
    {
        if (Marshal.IsComObject(endpoint)) Marshal.ReleaseComObject(endpoint);
    }
}
