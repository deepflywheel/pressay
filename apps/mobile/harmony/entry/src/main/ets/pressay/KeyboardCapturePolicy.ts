/**
 * Keyboard capture handoff between the HarmonyOS input method and the main app (pure logic, no system imports).
 *
 * HarmonyOS suspends a hidden input method and kills it if it is still capturing, and only a UIAbility can hold an
 * AUDIO_RECORDING continuous task. So once a keyboard dictation is confirmed, the input method starts the main
 * app's EntryAbility, which captures under that task and appends raw PCM to a file in the shared data group
 * directory. The input method reads the file and feeds the same voice session it always ran (Android records
 * through `PressayAudioForegroundService`; this is the HarmonyOS counterpart).
 *
 * Files, all in `<data group>/pressay/keyboard-capture/`:
 * - `<runId>.pcm`: 16 kHz mono S16LE, appended by the main app only.
 * - `<runId>.host.json`: the main app's state (`HostCaptureStatus`).
 * - `<runId>.ime.json`: the input method's control and heartbeat (`ImeCaptureControl`).
 */

/** Want action the input method starts EntryAbility with. */
export const KEYBOARD_CAPTURE_ACTION = 'pressay.action.KEYBOARD_CAPTURE';
/** Want parameter carrying the run id. */
export const KEYBOARD_CAPTURE_RUN_PARAM = 'pressay.keyboardCapture.runId';
export const KEYBOARD_CAPTURE_DIRECTORY = 'keyboard-capture';

/** 16 kHz mono S16LE. */
export const CAPTURE_BYTES_PER_MS = 32;

/** The input method rewrites its control file this often while a run uses the main app's capture. */
export const IME_HEARTBEAT_MS = 2000;
/** The main app stops capturing when the input method's heartbeat is older than this (it was killed). */
export const IME_HEARTBEAT_STALE_MS = 20_000;
/** How often the input method reads new audio from the file. */
export const HOST_READ_INTERVAL_MS = 100;
/** The input method keeps its own microphone if the main app has not started capturing by then. */
export const HOST_START_TIMEOUT_MS = 4000;
/** Longest wait at stop for the main app to flush the tail and report `ended`. */
export const HOST_FINISH_WAIT_MS = 1000;
/** Leftover files (a crash on either side) older than this are removed by the main app. */
export const CAPTURE_FILE_MAX_AGE_MS = 60 * 60 * 1000;

/**
 * Standby: after its first capture the main app stays in the background with the continuous task and the
 * microphone open, and writes `standby.json` every STANDBY_BEAT_MS. While that heartbeat is fresh the input method
 * only writes its control file and the main app picks the run up, so the Pressay window does not show. The main
 * app leaves standby after STANDBY_IDLE_MS without a run.
 */
export const STANDBY_FILE_NAME = 'standby.json';
export const STANDBY_BEAT_MS = 1000;
/** A heartbeat older than this means the main app is gone (killed, suspended or out of standby). */
export const STANDBY_FRESH_MS = 3000;
/** How often the main app looks for a new run while in standby. */
export const STANDBY_POLL_MS = 100;
export const STANDBY_IDLE_MS = 5 * 60 * 1000;

export interface StandbyBeat {
  at: number;
}

/** True when the main app's standby heartbeat is recent enough to hand a run to it without starting it. */
export function standbyAlive(text: string | null, now: number): boolean {
  if (!text) return false;
  try {
    const value = JSON.parse(text) as Partial<StandbyBeat>;
    return (
      typeof value.at === 'number' &&
      now - value.at >= -STANDBY_FRESH_MS &&
      now - value.at < STANDBY_FRESH_MS
    );
  } catch {
    return false;
  }
}

/**
 * A control file whose last heartbeat is older than this is a leftover (its input method died), not a request.
 * Longer than IME_HEARTBEAT_MS, so a live run always qualifies.
 */
export const STANDBY_REQUEST_FRESH_MS = 5000;

/** True when a standby main app should start capturing for this control file. */
export function standbyServes(control: ImeCaptureControl | null, now: number): boolean {
  return control?.state === 'running' && now - control.at <= STANDBY_REQUEST_FRESH_MS;
}

/** Run id named by a control file (`<runId>.ime.json`), or null for any other file. */
export function runIdOfControlFile(name: string): string | null {
  const suffix = '.ime.json';
  if (!name.endsWith(suffix)) return null;
  const runId = name.slice(0, -suffix.length);
  return validRunId(runId) ? runId : null;
}

export type HostCaptureState = 'capturing' | 'ended' | 'failed';

export interface HostCaptureStatus {
  runId: string;
  state: HostCaptureState;
  /** Wall-clock estimate (ms) of the first captured sample: the first buffer's arrival minus its duration. */
  firstSampleAt: number;
  /** Bytes written to the PCM file; final once `state` is `ended`. */
  bytes: number;
  /** Why capture ended or failed (`interrupted`, `heartbeat`, `limit`, `stopped`, an error message). */
  reason?: string;
}

export interface ImeCaptureControl {
  runId: string;
  /** `stop` asks the main app to end capture; `cancel` also means the audio is no longer wanted. */
  state: 'running' | 'stop' | 'cancel';
  at: number;
}

export function pcmFileName(runId: string): string {
  return `${runId}.pcm`;
}
export function hostStatusFileName(runId: string): string {
  return `${runId}.host.json`;
}
export function imeControlFileName(runId: string): string {
  return `${runId}.ime.json`;
}

/** Run ids are UUIDs generated by the input method; anything else is refused so a want cannot name other files. */
export function validRunId(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-fA-F-]{8,64}$/.test(value);
}

export function parseHostStatus(text: string | null, runId: string): HostCaptureStatus | null {
  if (!text) return null;
  try {
    const value = JSON.parse(text) as Partial<HostCaptureStatus>;
    if (value.runId !== runId) return null;
    if (value.state !== 'capturing' && value.state !== 'ended' && value.state !== 'failed')
      return null;
    return {
      runId,
      state: value.state,
      firstSampleAt: typeof value.firstSampleAt === 'number' ? value.firstSampleAt : 0,
      bytes: typeof value.bytes === 'number' ? value.bytes : 0,
      reason: typeof value.reason === 'string' ? value.reason : undefined,
    };
  } catch {
    return null;
  }
}

export function parseImeControl(text: string | null, runId: string): ImeCaptureControl | null {
  if (!text) return null;
  try {
    const value = JSON.parse(text) as Partial<ImeCaptureControl>;
    if (value.runId !== runId) return null;
    if (value.state !== 'running' && value.state !== 'stop' && value.state !== 'cancel')
      return null;
    return { runId, state: value.state, at: typeof value.at === 'number' ? value.at : 0 };
  } catch {
    return null;
  }
}

/**
 * Why the main app should stop capturing now, or null to keep going. A missing control file counts from the
 * capture start, so an input method that died before its first heartbeat still ends the capture.
 */
export function hostStopReason(
  control: ImeCaptureControl | null,
  capturingSince: number,
  now: number,
  maxDurationMs: number,
): string | null {
  if (control?.state === 'cancel') return 'cancelled';
  if (control?.state === 'stop') return 'stopped';
  const lastSeen = Math.max(control?.at ?? 0, capturingSince);
  if (now - lastSeen > IME_HEARTBEAT_STALE_MS) return 'heartbeat';
  if (now - capturingSince > maxDurationMs) return 'limit';
  return null;
}

/**
 * Where in the main app's PCM the input method continues once it closed its own microphone. Its own audio ran
 * from `localFirstSampleAt` for `localBytes`; the main app's file starts at `hostFirstSampleAt`. Both are
 * estimated the same way on the same clock, so the offset lands within a buffer of the cut. A negative result
 * (the main app started after the input method's last sample) means a short gap: continue from the start.
 */
export function handoffOffset(
  localFirstSampleAt: number,
  localBytes: number,
  hostFirstSampleAt: number,
): number {
  const localEndAt = localFirstSampleAt + localBytes / CAPTURE_BYTES_PER_MS;
  const offset = Math.round((localEndAt - hostFirstSampleAt) * CAPTURE_BYTES_PER_MS);
  if (!Number.isFinite(offset) || offset <= 0) return 0;
  return offset - (offset % 2);
}

/** First-sample estimate from the first buffer: its arrival time minus the audio it holds. */
export function firstSampleAt(arrivedAt: number, bufferBytes: number): number {
  return arrivedAt - bufferBytes / CAPTURE_BYTES_PER_MS;
}
