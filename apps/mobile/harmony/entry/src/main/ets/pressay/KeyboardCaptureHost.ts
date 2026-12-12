/**
 * Main-app side of keyboard capture (see KeyboardCapturePolicy): records a confirmed keyboard dictation under an
 * AUDIO_RECORDING continuous task, so it keeps going while the screen is locked or the keyboard is hidden. The
 * HarmonyOS counterpart of Android `PressayAudioForegroundService`, but the audio goes to a file the input method
 * reads instead of an in-process callback (the input method runs in its own process and sandbox).
 *
 * Standby: the first capture also puts the main app in standby. It keeps the continuous task and one capturer open
 * in the background, drops the audio while no run is active, writes a heartbeat file, and picks up new runs from
 * their control files, so the input method does not start it (and its window does not show) again. The microphone
 * stays open so the AUDIO_RECORDING task matches what the app does, and a run starts on the next buffer. Standby
 * ends after STANDBY_IDLE_MS without a run, or when the system interrupts the microphone.
 *
 * One run at a time. A run ends when the input method writes `stop` / `cancel`, when its heartbeat goes stale
 * (the input method died), at the recording limit, or when the system interrupts the microphone.
 */
import audio from '@ohos.multimedia.audio';
import backgroundTaskManager from '@ohos.resourceschedule.backgroundTaskManager';
import fs from '@ohos.file.fs';
import { AcceptanceMicrophoneFile } from './AcceptanceMicrophoneFile';
import hilog from '@ohos.hilog';
import wantAgent from '@ohos.app.ability.wantAgent';
import type common from '@ohos.app.ability.common';
import { PressayStore } from './PressayStore';
import { SPEECH_TIMING } from '../generated/PressayRunPhase.generated';
import {
  CAPTURE_FILE_MAX_AGE_MS,
  HostCaptureStatus,
  KEYBOARD_CAPTURE_DIRECTORY,
  STANDBY_BEAT_MS,
  STANDBY_FILE_NAME,
  STANDBY_IDLE_MS,
  STANDBY_POLL_MS,
  firstSampleAt,
  hostStatusFileName,
  hostStopReason,
  imeControlFileName,
  parseImeControl,
  pcmFileName,
  runIdOfControlFile,
  standbyServes,
} from './KeyboardCapturePolicy';

const TAG = 'PressayKeyboardCapture';
const CONTROL_POLL_MS = 100;
/** Capture outlives the run limit by this much before the main app ends it on its own. */
const LIMIT_SLACK_MS = 30_000;
const LOG_EVERY_BYTES = 32_000 * 10;
/** A gap between capture buffers longer than this is logged (the main thread was busy, audio may be lost). */
const STALL_LOG_MS = 200;

interface ActiveCapture {
  runId: string;
  directory: string;
  fd: number;
  bytes: number;
  firstSampleAt: number;
  capturingSince: number;
  poll: number;
  ended: boolean;
  lastArrivalAt: number;
  acceptanceMicrophone: AcceptanceMicrophoneFile | null;
}

interface Standby {
  directory: string;
  capturer: audio.AudioCapturer;
  beat: number;
  poll: number;
  since: number;
  /** Last time a run ended (or standby started): the idle timeout counts from here. */
  idleSince: number;
  /** Runs already served, so a leftover control file does not start them again. */
  served: Set<string>;
}

export class KeyboardCaptureHost {
  private active: ActiveCapture | null = null;
  private standby: Standby | null = null;
  private entering: Promise<boolean> | null = null;
  private context: common.UIAbilityContext | null = null;

  /** Started by the input method for `runId`: enter standby if needed, then capture the run. */
  async start(context: common.UIAbilityContext, runId: string): Promise<void> {
    this.context = context;
    if (!(await this.enterStandby(context))) {
      const directory = await this.directoryOf(context);
      if (directory) writeFailed(directory, runId, 'standby');
      return;
    }
    this.startRun(runId);
  }

  get inStandby(): boolean {
    return this.standby !== null;
  }

  private async directoryOf(context: common.UIAbilityContext): Promise<string | null> {
    const store = await PressayStore.open(context);
    const directory = `${store.root}/${KEYBOARD_CAPTURE_DIRECTORY}`;
    try {
      if (!fs.accessSync(directory)) fs.mkdirSync(directory, true);
      return directory;
    } catch (error) {
      hilog.error(0x5052, TAG, 'capture directory unavailable: %{public}s', describe(error));
      return null;
    }
  }

  private enterStandby(context: common.UIAbilityContext): Promise<boolean> {
    if (this.standby) return Promise.resolve(true);
    if (!this.entering)
      this.entering = this.openStandby(context).finally(() => {
        this.entering = null;
      });
    return this.entering;
  }

  private async openStandby(context: common.UIAbilityContext): Promise<boolean> {
    const directory = await this.directoryOf(context);
    if (!directory) return false;
    sweepOldFiles(directory);
    try {
      await this.startContinuousTask(context);
    } catch (error) {
      hilog.error(0x5052, TAG, 'continuous task refused: %{public}s', describe(error));
      return false;
    }
    let capturer: audio.AudioCapturer;
    try {
      capturer = await audio.createAudioCapturer({
        streamInfo: {
          samplingRate: audio.AudioSamplingRate.SAMPLE_RATE_16000,
          channels: audio.AudioChannel.CHANNEL_1,
          sampleFormat: audio.AudioSampleFormat.SAMPLE_FORMAT_S16LE,
          encodingType: audio.AudioEncodingType.ENCODING_TYPE_RAW,
        },
        capturerInfo: { source: audio.SourceType.SOURCE_TYPE_VOICE_RECOGNITION, capturerFlags: 0 },
      });
      capturer.on('readData', (buffer: ArrayBuffer) => {
        const run = this.active;
        if (run) this.onPcm(run, buffer);
      });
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
          void this.leaveStandby('interrupted');
      });
      await capturer.start();
    } catch (error) {
      hilog.error(0x5052, TAG, 'capture failed to start: %{public}s', describe(error));
      await backgroundTaskManager.stopBackgroundRunning(context).catch(() => undefined);
      return false;
    }
    const now = Date.now();
    const standby: Standby = {
      directory,
      capturer,
      beat: -1,
      poll: -1,
      since: now,
      idleSince: now,
      served: new Set<string>(),
    };
    this.standby = standby;
    this.writeBeat(standby);
    standby.beat = setInterval(() => this.writeBeat(standby), STANDBY_BEAT_MS);
    standby.poll = setInterval(() => this.checkStandby(standby), STANDBY_POLL_MS);
    hilog.info(0x5052, TAG, 'standby entered');
    return true;
  }

  private async leaveStandby(reason: string): Promise<void> {
    const standby = this.standby;
    if (!standby) return;
    this.standby = null;
    clearInterval(standby.beat);
    clearInterval(standby.poll);
    removeQuietly(`${standby.directory}/${STANDBY_FILE_NAME}`);
    const run = this.active;
    if (run) this.endRun(run, reason === 'interrupted' ? 'interrupted' : 'standby');
    await standby.capturer.stop().catch(() => undefined);
    await standby.capturer.release().catch(() => undefined);
    const context = this.context;
    if (context)
      await backgroundTaskManager.stopBackgroundRunning(context).catch((error: Error) => {
        hilog.warn(0x5052, TAG, 'stopBackgroundRunning failed: %{public}s', describe(error));
      });
    hilog.info(
      0x5052,
      TAG,
      'standby left (%{public}s) after %{public}d s',
      reason,
      Math.round((Date.now() - standby.since) / 1000),
    );
  }

  private writeBeat(standby: Standby): void {
    writeAtomic(`${standby.directory}/${STANDBY_FILE_NAME}`, JSON.stringify({ at: Date.now() }));
  }

  /** Standby tick: a new control file from the input method starts its run; idle too long ends standby. */
  private checkStandby(standby: Standby): void {
    if (this.standby !== standby) return;
    const now = Date.now();
    if (!this.active) {
      let names: string[] = [];
      try {
        names = fs.listFileSync(standby.directory);
      } catch {
        names = [];
      }
      for (const name of names) {
        const runId = runIdOfControlFile(name);
        if (!runId || standby.served.has(runId)) continue;
        if (!standbyServes(parseImeControl(readText(`${standby.directory}/${name}`), runId), now))
          continue;
        hilog.info(0x5052, TAG, 'standby: run %{public}s requested', runId);
        this.startRun(runId);
        return;
      }
      if (now - standby.idleSince > STANDBY_IDLE_MS) void this.leaveStandby('idle');
    }
  }

  private startRun(runId: string): void {
    const standby = this.standby;
    if (!standby) return;
    if (this.active?.runId === runId) return;
    if (this.active) this.endRun(this.active, 'superseded');
    standby.served.add(runId);
    const capture: ActiveCapture = {
      runId,
      directory: standby.directory,
      fd: -1,
      bytes: 0,
      firstSampleAt: 0,
      capturingSince: Date.now(),
      poll: -1,
      ended: false,
      lastArrivalAt: 0,
      acceptanceMicrophone: this.context
        ? AcceptanceMicrophoneFile.open(this.context.filesDir)
        : null,
    };
    try {
      capture.fd = fs.openSync(
        `${standby.directory}/${pcmFileName(runId)}`,
        fs.OpenMode.CREATE | fs.OpenMode.WRITE_ONLY | fs.OpenMode.TRUNC | fs.OpenMode.APPEND,
      ).fd;
    } catch (error) {
      writeFailed(standby.directory, runId, `file:${describe(error)}`);
      return;
    }
    this.active = capture;
    capture.poll = setInterval(() => this.checkControl(capture), CONTROL_POLL_MS);
    hilog.info(0x5052, TAG, 'capture started for run %{public}s', runId);
  }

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
    capture.acceptanceMicrophone?.fill(buffer);
    try {
      fs.writeSync(capture.fd, buffer, { length });
    } catch (error) {
      hilog.error(0x5052, TAG, 'capture write failed: %{public}s', describe(error));
      this.endRun(capture, 'write');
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

  private checkControl(capture: ActiveCapture): void {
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
    if (reason) this.endRun(capture, reason);
  }

  /** End one run; standby (task and microphone) stays for the next one. */
  private endRun(capture: ActiveCapture, reason: string): void {
    if (capture.ended) return;
    capture.ended = true;
    capture.acceptanceMicrophone?.close();
    if (capture.poll >= 0) clearInterval(capture.poll);
    capture.poll = -1;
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
    if (this.active === capture) this.active = null;
    if (this.standby) this.standby.idleSince = Date.now();
    hilog.info(
      0x5052,
      TAG,
      'capture ended (%{public}s) after %{public}d s',
      reason,
      Math.round(capture.bytes / 32_000),
    );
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

function writeFailed(directory: string, runId: string, reason: string): void {
  const status: HostCaptureStatus = { runId, state: 'failed', firstSampleAt: 0, bytes: 0, reason };
  writeAtomic(`${directory}/${hostStatusFileName(runId)}`, JSON.stringify(status));
}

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
