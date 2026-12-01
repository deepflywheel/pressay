import { bridge } from '../shared/bridge.js';

/**
 * Report the list of audio input devices to the main process, with the microphone submenu in the tray relying on it.
 *
 * Hanging audio renderer: It is permanently resident with the process and is inherently the host of the audio channel.
 * Report an error upon startup, then follow devicechange for plug-and-play operations; when no permission is granted, the label is empty.
 * After filtering, the list is empty, and the tray only displays "Automatic Selection".
 */
export function startAudioInputReporting(): void {
  const report = async (): Promise<void> => {
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      bridge().audio.reportInputs(
        devices
          .filter(
            (device) =>
              device.kind === 'audioinput' &&
              // default/communications is an alias entry; each actual device has its own entry.
              device.deviceId !== 'default' &&
              device.deviceId !== 'communications' &&
              device.deviceId !== '' &&
              device.label !== '',
          )
          .map((device) => ({ deviceId: device.deviceId, label: device.label })),
      );
    } catch {
      // Enumeration failed, no retry: The next devicechange will occur again.
    }
  };
  void report();
  navigator.mediaDevices.addEventListener('devicechange', () => void report());
}
