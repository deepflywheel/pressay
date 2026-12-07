/**
 * Main-app side of keyboard capture (see KeyboardCapturePolicy): records a confirmed keyboard dictation under an
 * AUDIO_RECORDING continuous task, so it keeps going while the screen is locked or the keyboard is hidden. The
 * HarmonyOS counterpart of Android `PressayAudioForegroundService`, but the audio goes to a file the input method
 * reads instead of an in-process callback (the input method runs in its own process and sandbox).
 *
 * One capture at a time. It ends when the input method writes `stop` / `cancel`, when its heartbeat goes stale
 * (the input method died), at the recording limit, or when the system interrupts the microphone.
 */
import audio from '@ohos.multimedia.audio';
import backgroundTaskManager from '@ohos.resourceschedule.backgroundTaskManager';
import fs from '@ohos.file.fs';
import hilog from '@ohos.hilog';
import wantAgent from '@ohos.app.ability.wantAgent';
import type common from '@ohos.app.ability.common';
import { PressayStore } from './PressayStore';
import { SPEECH_TIMING } from '../generated/PressayRunPhase.generated';
import {
  CAPTURE_FILE_MAX_AGE_MS,
  HostCaptureStatus,
  KEYBOARD_CAPTURE_DIRECTORY,
  firstSampleAt,
  hostStatusFileName,
  hostStopReason,
  imeControlFileName,
  parseImeControl,
  pcmFileName,
} from './KeyboardCapturePolicy';

const TAG = 'PressayKeyboardCapture';
const CONTROL_POLL_MS = 500;
/** Capture outlives the run limit by this much before the main app ends it on its own. */
const LIMIT_SLACK_MS = 30_000;
const LOG_EVERY_BYTES = 32_000 * 10;
/** A gap between capture buffers longer than this is logged (the main thread was busy, audio may be lost). */
const STALL_LOG_MS = 200;

interface ActiveCapture {
  runId: string;
  directory: string;
  capturer: audio.AudioCapturer | null;
  fd: number;
  bytes: number;
  firstSampleAt: number;
  capturingSince: number;
  poll: number;
  ended: boolean;
  lastArrivalAt: number;
}

export class KeyboardCaptureHost {
  private active: ActiveCapture | null = null;

  /** Start capturing for `runId`. Resolves once capture runs or has failed (the failure is written for the IME). */
  async start(context: common.UIAbilityContext, runId: string): Promise<void> {
    if (this.active?.runId === runId) return;
    this.context = context;
    if (this.active) await this.stop(this.active, 'superseded');
    const store = await PressayStore.open(context);
    const directory = `${store.root}/${KEYBOARD_CAPTURE_DIRECTORY}`;
    try {
      if (!fs.accessSync(directory)) fs.mkdirSync(directory, true);
    } catch (error) {
      hilog.error(0x5052, TAG, 'capture directory unavailable: %{public}s', describe(error));
      return;
    }
    sweepOldFiles(directory);
    const capture: ActiveCapture = {
      runId,
      directory,
      capturer: null,
      fd: -1,
      bytes: 0,
      firstSampleAt: 0,
      capturingSince: Date.now(),
      poll: -1,
      ended: false,
      lastArrivalAt: 0,
    };
    this.active = capture;
    try {
      await this.startContinuousTask(context);
    } catch (error) {
      hilog.error(0x5052, TAG, 'continuous task refused: %{public}s', describe(error));
      this.fail(capture, `task:${describe(error)}`);
      return;
    }
    try {
      capture.fd = fs.openSync(
        `${directory}/${pcmFileName(runId)}`,
        fs.OpenMode.CREATE | fs.OpenMode.WRITE_ONLY | fs.OpenMode.TRUNC | fs.OpenMode.APPEND,
      ).fd;
      const capturer = await audio.createAudioCapturer({
        streamInfo: {
          samplingRate: audio.AudioSamplingRate.SAMPLE_RATE_16000,
          channels: audio.AudioChannel.CHANNEL_1,
          sampleFormat: audio.AudioSampleFormat.SAMPLE_FORMAT_S16LE,
          encodingType: audio.AudioEncodingType.ENCODING_TYPE_RAW,
        },
        capturerInfo: { source: audio.SourceType.SOURCE_TYPE_VOICE_RECOGNITION, capturerFlags: 0 },
      });
      capture.capturer = capturer;
      capturer.on('readData', (buffer: ArrayBuffer) => this.onPcm(capture, buffer));
      capturer.on('audioInterrupt', (event: audio.InterruptEvent) => {
        hilog.info(
          0x5052,
          TAG,
          'capture interrupt: force=%{public}d hint=%{public}d',
          event.forceType,
          event.hintType,
        );
        if (
          event.forceType === audio.InterruptForceType.INTERRUPT_FORCE &&
          event.hintType !== audio.InterruptHint.INTERRUPT_HINT_RESUME
        )
          void this.stop(capture, 'interrupted');
      });
      await capturer.start();
    } catch (error) {
      hilog.error(0x5052, TAG, 'capture failed to start: %{public}s', describe(error));
      this.fail(capture, `microphone:${describe(error)}`);
      await this.release(context, capture);
      return;
    }
    if (capture.ended) return;
    capture.capturingSince = Date.now();
    capture.poll = setInterval(() => this.checkControl(context, capture), CONTROL_POLL_MS);
    hilog.info(0x5052, TAG, 'capture started for run %{public}s', runId);
  }

  private context: common.UIAbilityContext | null = null;

  private async startContinuousTask(context: common.UIAbilityContext): Promise<void> {
    // Tapping the system notification opens Pressay.
    const agent = await wantAgent.getWantAgent({
      wants: [
        { bundleName: context.abilityInfo.bundleName, abilityName: context.abilityInfo.name },
      ],
      actionType: wantAgent.OperationType.START_ABILITY,
      requestCode: 0,
      actionFlags: [wantAgent.WantAgentFlags.UPDATE_PRESENT_FLAG],
    });
    await backgroundTaskManager.startBackgroundRunning(
      context,
      backgroundTaskManager.BackgroundMode.AUDIO_RECORDING,
      agent,
    );
  }

  private onPcm(capture: ActiveCapture, buffer: ArrayBuffer): void {
    if (capture.ended || capture.fd < 0) return;
    const length = buffer.byteLength - (buffer.byteLength % 2);
    if (length === 0) return;
    try {
      fs.writeSync(capture.fd, buffer, { length });
    } catch (error) {
      hilog.error(0x5052, TAG, 'capture write failed: %{public}s', describe(error));
      void this.stop(capture, 'write');
      return;
    }
    const now = Date.now();
    if (capture.lastArrivalAt > 0 && now - capture.lastArrivalAt > STALL_LOG_MS)
      hilog.warn(0x5052, TAG, 'capture stalled %{public}d ms', now - capture.lastArrivalAt);
    capture.lastArrivalAt = now;
    const before = Math.floor(capture.bytes / LOG_EVERY_BYTES);
    if (capture.bytes === 0) {
      capture.firstSampleAt = firstSampleAt(Date.now(), length);
      capture.bytes = length;
      this.writeStatus(capture, 'capturing');
    } else {
      capture.bytes += length;
    }
    // A heartbeat every 10 s of audio: shows in hilog that capture keeps running with the screen locked.
    if (Math.floor(capture.bytes / LOG_EVERY_BYTES) !== before)
      hilog.info(0x5052, TAG, 'capture: %{public}d s', Math.round(capture.bytes / 32_000));
  }

  private checkControl(context: common.UIAbilityContext, capture: ActiveCapture): void {
    if (capture.ended) return;
    const control = parseImeControl(
      readText(`${capture.directory}/${imeControlFileName(capture.runId)}`),
      capture.runId,
    );
    const reason = hostStopReason(
      control,
      capture.capturingSince,
      Date.now(),
      SPEECH_TIMING.maxRunMs + LIMIT_SLACK_MS,
    );
    if (reason) void this.stop(capture, reason, context);
  }

  private async stop(
    capture: ActiveCapture,
    reason: string,
    context: common.UIAbilityContext | null = this.context,
  ): Promise<void> {
    if (capture.ended) return;
    capture.ended = true;
    const capturer = capture.capturer;
    capture.capturer = null;
    if (capturer) {
      await capturer.stop().catch(() => undefined);
      await capturer.release().catch(() => undefined);
    }
    if (capture.fd >= 0) {
      try {
        fs.closeSync(capture.fd);
      } catch {
        /* already closed */
      }
      capture.fd = -1;
    }
    // Nobody will read this audio: the input method dropped the run or is gone (its own safety recording keeps
    // what it received).
    if (reason === 'cancelled' || reason === 'heartbeat') {
      removeQuietly(`${capture.directory}/${pcmFileName(capture.runId)}`);
      removeQuietly(`${capture.directory}/${hostStatusFileName(capture.runId)}`);
    } else {
      this.writeStatus(capture, 'ended', reason);
    }
    hilog.info(
      0x5052,
      TAG,
      'capture ended (%{public}s) after %{public}d s',
      reason,
      Math.round(capture.bytes / 32_000),
    );
    if (context) await this.release(context, capture);
  }

  private fail(capture: ActiveCapture, reason: string): void {
    capture.ended = true;
    if (capture.fd >= 0) {
      try {
        fs.closeSync(capture.fd);
      } catch {
        /* already closed */
      }
      capture.fd = -1;
    }
    removeQuietly(`${capture.directory}/${pcmFileName(capture.runId)}`);
    this.writeStatus(capture, 'failed', reason);
    if (this.active === capture) this.active = null;
  }

  private async release(context: common.UIAbilityContext, capture: ActiveCapture): Promise<void> {
    if (capture.poll >= 0) clearInterval(capture.poll);
    capture.poll = -1;
    if (this.active === capture) this.active = null;
    // Only when no newer capture took over the task.
    if (this.active === null)
      await backgroundTaskManager.stopBackgroundRunning(context).catch((error: Error) => {
        hilog.warn(0x5052, TAG, 'stopBackgroundRunning failed: %{public}s', describe(error));
      });
  }

  private writeStatus(
    capture: ActiveCapture,
    state: HostCaptureStatus['state'],
    reason?: string,
  ): void {
    const status: HostCaptureStatus = {
      runId: capture.runId,
      state,
      firstSampleAt: capture.firstSampleAt,
      bytes: capture.bytes,
      reason,
    };
    writeAtomic(
      `${capture.directory}/${hostStatusFileName(capture.runId)}`,
      JSON.stringify(status),
    );
  }
}

export const keyboardCaptureHost = new KeyboardCaptureHost();

function readText(path: string): string | null {
  try {
    return fs.accessSync(path) ? fs.readTextSync(path) : null;
  } catch {
    return null;
  }
}

function writeAtomic(path: string, text: string): void {
  const temporary = `${path}.tmp`;
  try {
    const file = fs.openSync(
      temporary,
      fs.OpenMode.CREATE | fs.OpenMode.WRITE_ONLY | fs.OpenMode.TRUNC,
    );
    fs.writeSync(file.fd, text);
    fs.closeSync(file);
    fs.renameSync(temporary, path);
  } catch (error) {
    hilog.error(0x5052, TAG, 'status write failed: %{public}s', describe(error));
  }
}

function removeQuietly(path: string): void {
  try {
    if (fs.accessSync(path)) fs.unlinkSync(path);
  } catch {
    /* swept later */
  }
}

/** Leftovers of a crash on either side. */
function sweepOldFiles(directory: string): void {
  const now = Date.now();
  try {
    for (const name of fs.listFileSync(directory)) {
      const path = `${directory}/${name}`;
      // stat mtime is in seconds.
      if (now - fs.statSync(path).mtime * 1000 > CAPTURE_FILE_MAX_AGE_MS) removeQuietly(path);
    }
  } catch {
    /* best effort */
  }
}

function describe(error: unknown): string {
  if (error instanceof Error) return error.message;
  try {
    return JSON.stringify(error);
  } catch {
    return String(error);
  }
}
