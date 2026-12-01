import type { AudioInputDevice } from '../../shared/ipc-contract.js';

/**
 * Main process-side cache of the audio input device list.
 *
 * The main process does not have a media device enumeration API; the list can only come from the renderer. The audio rendering component is permanently integrated with the process.
 * It reports during startup and device change. The tray menu is rebuilt before each pop-up, and the latest report is used.
 * When the cache is empty (not reported, no permission, no device), the tray only displays "Automatic Selection".
 */

const MAX_DEVICES = 32;

let inputs: readonly AudioInputDevice[] = [];

/** The input parameters come from IPC, and the shape is verified item by item; invalid batches are discarded, and the last available list is retained. */
export function reportAudioInputs(devices: unknown): void {
  if (!Array.isArray(devices)) return;
  const sanitized: AudioInputDevice[] = [];
  for (const device of devices.slice(0, MAX_DEVICES)) {
    if (typeof device !== 'object' || device === null) return;
    const { deviceId, label } = device as { deviceId?: unknown; label?: unknown };
    if (typeof deviceId !== 'string' || typeof label !== 'string') return;
    if (!deviceId || !label) continue;
    sanitized.push({ deviceId, label });
  }
  inputs = sanitized;
}

export function listAudioInputs(): readonly AudioInputDevice[] {
  return inputs;
}
