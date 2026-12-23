/** One continuous task and one microphone per confirmed run. The optional
 * warm listener owns only timers and metadata, never audio resources. */
import * as stream from 'libpressay_codec.so';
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
  HOST_FINISH_WAIT_MS,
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
  runIdOfControlFile,
  standbyServes,
} from './KeyboardCapturePolicy';

const TAG = 'PressayKeyboardCapture';
const CONTROL_POLL_MS = 100;
/** Capture outlives the run limit by this much before the main app ends it on its own. */
const LIMIT_SLACK_MS = 30_000;

interface ActiveCapture {
  runId: string;
  directory: string;
  channel: number;
  bytes: number;
  firstSampleAt: number;
  capturingSince: number;
  poll: number;
  context: common.UIAbilityContext;
  capturer: audio.AudioCapturer | null;
  queued: number;
}

export class KeyboardCaptureHost {
  private active: ActiveCapture | null = null;
  private serial: Promise<void> = Promise.resolve();
  private listener = -1;
  private beat = -1;
  private served = new Set<string>();

  start(context: common.UIAbilityContext, runId: string, warm = false): Promise<void> {
    this.serial = this.serial
      .then(async () => {
        if (this.active?.runId === runId || this.served.has(runId)) return;
        const store = await PressayStore.open(context);
        const directory = `${store.root}/${KEYBOARD_CAPTURE_DIRECTORY}`;
        if (!this.requested(directory, runId)) return;
        if (this.active) {
          if (warm) return;
          this.endRun(this.active, 'superseded');
        }
        await this.releasing;
        this.unwatch(directory);
        if (!this.requested(directory, runId)) return;
        sweepOldFiles(directory);
        const run: ActiveCapture = {
          runId,
          directory,
          context,
          channel: -1,
          bytes: 0,
          firstSampleAt: 0,
          capturingSince: Date.now(),
          poll: -1,
          capturer: null,
          queued: 0,
        };
        this.active = run;
        try {
          await this.startContinuousTask(context);
          if (!this.requested(directory, runId)) return this.endRun(run, 'cancelled');
          const capturer = await audio.createAudioCapturer({
            streamInfo: {
              samplingRate: audio.AudioSamplingRate.SAMPLE_RATE_16000,
              channels: audio.AudioChannel.CHANNEL_1,
              sampleFormat: audio.AudioSampleFormat.SAMPLE_FORMAT_S16LE,
              encodingType: audio.AudioEncodingType.ENCODING_TYPE_RAW,
            },
            capturerInfo: {
              source: audio.SourceType.SOURCE_TYPE_VOICE_RECOGNITION,
              capturerFlags: 0,
            },
          });
          run.capturer = capturer;
          if (!this.requested(directory, runId)) return this.endRun(run, 'cancelled');
          capturer.on('readData', (buffer: ArrayBuffer) => this.onPcm(run, buffer));
          capturer.on('audioInterrupt', (event: audio.InterruptEvent) => {
            if (
              event.forceType === audio.InterruptForceType.INTERRUPT_FORCE &&
              event.hintType !== audio.InterruptHint.INTERRUPT_HINT_RESUME
            )
              this.endRun(run, 'interrupted');
          });
          await capturer.start();
          if (this.active !== run) return;
          run.poll = setInterval(() => this.checkControl(run), CONTROL_POLL_MS);
          this.checkControl(run);
        } catch (error) {
          hilog.warn(0x5052, TAG, 'capture startup failed: %{public}s', describe(error));
          this.endRun(run, warm && !run.bytes ? 'retry' : 'startup');
        }
      })
      .catch((error: Error) => {
        hilog.error(0x5052, TAG, 'capture request failed: %{public}s', describe(error));
      });
    return this.serial;
  }

  private requested(directory: string, id: string): boolean {
    return standbyServes(
      parseImeControl(readText(`${directory}/${imeControlFileName(id)}`), id),
      Date.now(),
    );
  }

  private unwatch(directory: string): void {
    if (this.listener >= 0) clearInterval(this.listener);
    if (this.beat >= 0) clearInterval(this.beat);
    this.listener = this.beat = -1;
    removeQuietly(`${directory}/${STANDBY_FILE_NAME}`);
  }

  // If the OS still schedules this process, try a warm start. A suspended
  // process or denied background task falls back to a foreground request.
  private watch(run: ActiveCapture): void {
    const directory = run.directory;
    const since = Date.now();
    const pulse = (): void =>
      writeAtomic(`${directory}/${STANDBY_FILE_NAME}`, JSON.stringify({ at: Date.now() }));
    pulse();
    this.beat = setInterval(pulse, STANDBY_BEAT_MS);
    this.listener = setInterval(() => {
      if (Date.now() - since > STANDBY_IDLE_MS) {
        this.unwatch(directory);
        this.served.clear();
        return;
      }
      try {
        for (const name of fs.listFileSync(directory)) {
          const id = runIdOfControlFile(name);
          if (!id || this.served.has(id) || !this.requested(directory, id)) continue;
          this.unwatch(directory);
          void this.start(run.context, id, true);
          return;
        }
      } catch {
        this.unwatch(directory);
      }
    }, STANDBY_POLL_MS);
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

  private onPcm(run: ActiveCapture, buffer: ArrayBuffer): void {
    if (this.active !== run || !buffer.byteLength) return;
    if (run.channel < 0) {
      const channel = stream.streamOpen(run.runId, false);
      if (channel === null) return this.endRun(run, 'channel');
      run.channel = channel;
    }
    const queued = stream.streamPush(run.channel, buffer);
    if (queued === null) return this.endRun(run, 'channel');
    run.queued = queued;
    run.bytes += buffer.byteLength;
    if (!run.firstSampleAt) {
      run.firstSampleAt = firstSampleAt(Date.now(), buffer.byteLength);
      this.writeStatus(run, 'capturing');
    }
  }

  private checkControl(capture: ActiveCapture): void {
    if (this.active !== capture) return;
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

  private releasing: Promise<void> = Promise.resolve();

  private endRun(run: ActiveCapture, reason: string): void {
    if (this.active !== run) return;
    this.active = null;
    if (run.poll >= 0) clearInterval(run.poll);
    if (reason !== 'retry') this.served.add(run.runId);
    this.releasing = this.release(run, reason);
  }

  // Release in parallel with socket draining so a stalled reader cannot prolong microphone use.
  private async releaseMicrophone(mic: audio.AudioCapturer | null): Promise<void> {
    if (!mic) return;
    try {
      await mic.stop();
    } catch {
      // An interrupted device can already be stopped.
    }
    try {
      await mic.release();
    } catch (error) {
      hilog.warn(0x5052, TAG, 'capture release failed: %{public}s', describe(error));
    }
  }

  private async release(run: ActiveCapture, reason: string): Promise<void> {
    const mic = run.capturer;
    run.capturer = null;
    const stopping = this.releaseMicrophone(mic);
    // Stop acquisition first. Only already captured samples can be drained.
    const deadline = Date.now() + HOST_FINISH_WAIT_MS * 0.75;
    while (
      run.queued &&
      reason !== 'cancelled' &&
      reason !== 'heartbeat' &&
      Date.now() < deadline
    ) {
      await new Promise<void>((resolve) => setTimeout(resolve, 20));
      const remaining = stream.streamPush(run.channel, new ArrayBuffer(0));
      if (remaining === null) break;
      run.queued = remaining;
    }
    if (run.channel >= 0) stream.streamClose(run.channel);
    if (reason === 'cancelled' || reason === 'heartbeat')
      removeQuietly(`${run.directory}/${hostStatusFileName(run.runId)}`);
    else if (reason !== 'retry') this.writeStatus(run, 'ended', run.queued ? 'channel' : reason);
    await stopping;
    try {
      await backgroundTaskManager.stopBackgroundRunning(run.context);
    } catch (error) {
      hilog.warn(0x5052, TAG, 'task release failed: %{public}s', describe(error));
    }
    if (reason !== 'retry' && reason !== 'superseded') this.watch(run);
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
      // Previous versions could leave raw handoff audio after a crash.
      if (/^[0-9a-fA-F-]{8,64}\.pcm$/.test(name)) {
        removeQuietly(path);
        continue;
      }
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
