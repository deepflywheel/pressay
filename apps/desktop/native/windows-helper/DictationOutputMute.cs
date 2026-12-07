using System.IO;
using System.Runtime.InteropServices;

namespace Pressay.WindowsHelper;

internal static class DictationOutputMute
{
    private static readonly Guid EndpointVolumeId = new("5CDF2C82-841E-4546-9722-0CF74078229A");
    private static readonly Guid DeviceEnumeratorId = new("BCDE0395-E52F-467C-8E3D-C4579291692E");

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

        var seen = new HashSet<string>(StringComparer.Ordinal);
        var changed = new List<IAudioEndpointVolume>();
        IMMDeviceEnumerator? enumerator = null;
        var failed = false;
        try
        {
            enumerator = (IMMDeviceEnumerator)Activator.CreateInstance(
                Type.GetTypeFromCLSID(DeviceEnumeratorId, throwOnError: true)!)!;
            while (!inputClosed.IsCompleted)
            {
                MuteDefaultOutput(enumerator, seen, changed);
                if (inputClosed.Wait(250)) break;
            }
        }
        catch (COMException) { failed = true; }
        finally
        {
            foreach (var volume in changed)
            {
                try
                {
                    if (volume.GetMute()) volume.SetMute(false, IntPtr.Zero);
                }
                catch (COMException) { failed = true; }
                finally { Marshal.ReleaseComObject(volume); }
            }
            if (enumerator is not null) Marshal.ReleaseComObject(enumerator);
        }
        return failed ? 1 : 0;
    }

    private static void MuteDefaultOutput(
        IMMDeviceEnumerator enumerator, HashSet<string> seen, List<IAudioEndpointVolume> changed)
    {
        IMMDevice? device = null;
        IAudioEndpointVolume? volume = null;
        try
        {
            // eRender, eMultimedia: capture endpoints remain untouched.
            device = enumerator.GetDefaultAudioEndpoint(0, 1);
            if (!seen.Add(device.GetId())) return;
            var iid = EndpointVolumeId;
            volume = (IAudioEndpointVolume)device.Activate(ref iid, 23, IntPtr.Zero);
            if (volume.GetMute()) return;
            volume.SetMute(true, IntPtr.Zero);
            changed.Add(volume);
            volume = null;
        }
        catch (COMException)
        {
            // Some systems have no active rendering endpoint, for example during a device switch.
        }
        finally
        {
            if (volume is not null) Marshal.ReleaseComObject(volume);
            if (device is not null) Marshal.ReleaseComObject(device);
        }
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

    [ComImport, Guid("5CDF2C82-841E-4546-9722-0CF74078229A"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IAudioEndpointVolume
    {
        // Unused vtable slots through GetChannelVolumeLevelScalar.
        void RegisterControlChangeNotify();
        void UnregisterControlChangeNotify();
        void GetChannelCount();
        void SetMasterVolumeLevel();
        void SetMasterVolumeLevelScalar();
        void GetMasterVolumeLevel();
        void GetMasterVolumeLevelScalar();
        void SetChannelVolumeLevel();
        void SetChannelVolumeLevelScalar();
        void GetChannelVolumeLevel();
        void GetChannelVolumeLevelScalar();

        void SetMute([MarshalAs(UnmanagedType.Bool)] bool mute, IntPtr eventContext);
        [return: MarshalAs(UnmanagedType.Bool)]
        bool GetMute();
    }
}
