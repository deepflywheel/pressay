/**
 * Input-method side of keyboard capture (see KeyboardCapturePolicy): asks the main app to own the microphone for
 * one run, then reads PCM from a same-UID socket. Only control metadata is shared on disk.
 *
 * The voice session keeps its own microphone until the main app reports `capturing` (`onLive`); it then closes it
 * and calls `begin(offset)` with the point where its own audio ended. Audio then arrives through `onPcm` exactly as
 * from a local capturer. If the main app cannot start in time, `onUnavailable` fires and the session keeps its own
 * microphone (the input method then cannot record far past a hidden keyboard).
 */
import * as stream from 'libpressay_codec.so';
import fs from '@ohos.file.fs';
import hilog from '@ohos.hilog';
import type { InputMethodExtensionContext } from '@kit.IMEKit';
import {
  HOST_FINISH_WAIT_MS,
  HOST_READ_INTERVAL_MS,
  HOST_START_TIMEOUT_MS,
  HostCaptureStatus,
  IME_HEARTBEAT_MS,
  ImeCaptureControl,
  KEYBOARD_CAPTURE_ACTION,
  KEYBOARD_CAPTURE_DIRECTORY,
  KEYBOARD_CAPTURE_RUN_PARAM,
  STANDBY_FILE_NAME,
  hostStatusFileName,
  imeControlFileName,
  parseHostStatus,
  WARM_START_WAIT_MS,
  standbyAlive,
} from '../pressay/KeyboardCapturePolicy';

const TAG = 'PressayIme';
/** Read at most this much per tick, so a backlog after a stall is drained in steps the encoder keeps up with. */
const READ_CHUNK_BYTES = 32_000;

export interface HostCaptureListener {
  /** The main app is capturing; its first sample was taken at `firstSampleAt` (wall clock, ms). */
  onLive(firstSampleAt: number): void;
  /** The main app could not take over (refused, no microphone, or too slow): keep the local microphone. */
  onUnavailable(reason: string): void;
  /** Audio from the main app, in order, after `begin`. */
  onPcm(bytes: Uint8Array): void;
  /** Capture ended without being asked to (interrupted, limit): stop the run. */
  onLost(reason: string): void;
}

export class HostCaptureLink {
  private readonly directory: string;
  private warmTimer = -1;
  private first: ArrayBuffer | null = null;
  private readonly statusPath: string;
  private readonly controlPath: string;
  private heartbeat = -1;
  private statusPoll = -1;
  private reader = -1;
  private startTimer = -1;
  private fd = -1;
  private offset = 0;
  private live = false;
  private reading = false;
  private finishing = false;
  private closed = false;

  constructor(
    private readonly context: InputMethodExtensionContext,
    storeRoot: string,
    readonly runId: string,
    private readonly listener: HostCaptureListener,
  ) {
    this.directory = `${storeRoot}/${KEYBOARD_CAPTURE_DIRECTORY}`;
    this.statusPath = `${this.directory}/${hostStatusFileName(runId)}`;
    this.controlPath = `${this.directory}/${imeControlFileName(runId)}`;
  }

  /** True once audio flows from the main app (after `begin`). */
  get active(): boolean {
    return this.reading && !this.closed;
  }

  /** Ask the main app to capture. The keyboard must still be visible: a hidden one cannot start it. */
  request(): void {
    try {
      if (!fs.accessSync(this.directory)) fs.mkdirSync(this.directory, true);
    } catch (error) {
      return this.unavailable(`directory:${String(error)}`);
    }
    const channel = stream.streamOpen(this.runId, true);
    if (channel === null) return this.unavailable('channel');
    this.fd = channel;
    this.writeControl('running');
    this.heartbeat = setInterval(() => this.writeControl('running'), IME_HEARTBEAT_MS);
    this.statusPoll = setInterval(() => this.checkStatus(), HOST_READ_INTERVAL_MS);
    this.startTimer = setTimeout(() => {
      this.startTimer = -1;
      if (!this.live) this.unavailable('timeout');
    }, HOST_START_TIMEOUT_MS);
    // Standby main app: the control file just written is the request; starting the app would show its window.
    let beat: string | null = null;
    try {
      const path = `${this.directory}/${STANDBY_FILE_NAME}`;
      beat = fs.accessSync(path) ? fs.readTextSync(path) : null;
    } catch {
      beat = null;
    }
    if (standbyAlive(beat, Date.now())) {
      this.warmTimer = setTimeout(() => this.launch(), WARM_START_WAIT_MS);
      return;
    }
    this.launch();
  }

  private launch(): void {
    if (this.closed || this.live || this.finishing) return;
    hilog.info(0x5052, TAG, 'host capture: starting the main app');
    const parameters: Record<string, string> = {};
    parameters[KEYBOARD_CAPTURE_RUN_PARAM] = this.runId;
    try {
      this.context
        .startAbility({
          bundleName: this.context.applicationInfo.name,
          abilityName: 'EntryAbility',
          action: KEYBOARD_CAPTURE_ACTION,
          parameters,
        })
        .catch((error: Error) => this.unavailable(`start:${JSON.stringify(error)}`));
    } catch (error) {
      this.unavailable(`start:${JSON.stringify(error)}`);
    }
  }

  /** Skip the overlap even when it spans multiple reads. */
  begin(offset: number): void {
    if (this.closed || this.reading) return;
    this.offset = offset;
    this.reading = true;
    this.reader = setInterval(() => this.read(), HOST_READ_INTERVAL_MS);
    this.read();
  }

  /**
   * The user stopped: ask the main app to end capture, wait (briefly) until it flushed the tail, deliver the rest,
   * then remove the files. The session's own safety recording keeps the audio.
   */
  async finish(): Promise<void> {
    if (this.closed) return;
    this.finishing = true;
    if (this.heartbeat >= 0) clearInterval(this.heartbeat);
    this.heartbeat = -1;
    this.writeControl('stop');
    const deadline = Date.now() + HOST_FINISH_WAIT_MS;
    while (!this.closed && Date.now() < deadline && this.status()?.state === 'capturing') {
      if (this.reading) this.read(Number.MAX_SAFE_INTEGER);
      await new Promise<void>((resolve) => setTimeout(resolve, 25));
    }
    if (this.reading) this.read(Number.MAX_SAFE_INTEGER);
    this.close('stop');
  }

  /** The run ended or was cancelled: end capture without waiting and remove the files. */
  close(state: 'stop' | 'cancel' = 'cancel'): void {
    if (this.closed) return;
    this.closed = true;
    this.writeControl(state);
    for (const timer of [this.heartbeat, this.statusPoll, this.reader])
      if (timer >= 0) clearInterval(timer);
    if (this.startTimer >= 0) clearTimeout(this.startTimer);
    this.heartbeat = this.statusPoll = this.reader = this.startTimer = -1;
    if (this.warmTimer >= 0) clearTimeout(this.warmTimer);
    if (this.fd >= 0) stream.streamClose(this.fd);
    this.fd = -1;
    this.first = null;
    this.removeQuietly(this.statusPath);
    // The control file goes last, after a short delay: the main app reads it to learn that capture should end.
    setTimeout(() => this.removeQuietly(this.controlPath), 3000);
  }

  private checkStatus(): void {
    // While finishing, `ended` is the answer to our own stop (finish() drains and closes).
    if (this.closed || this.finishing) return;
    const status = this.status();
    if (!status) return;
    if (!this.live) {
      if (status.state === 'capturing' && status.firstSampleAt > 0) {
        const first = stream.streamPull(this.fd);
        if (first === null) return this.unavailable('channel');
        if (!first.byteLength) return;
        this.first = first;
        this.live = true;
        if (this.startTimer >= 0) clearTimeout(this.startTimer);
        this.startTimer = -1;
        hilog.info(0x5052, TAG, 'host capture: live');
        this.listener.onLive(status.firstSampleAt);
      } else if (status.state !== 'capturing') {
        this.unavailable(status.reason ?? status.state);
      }
      return;
    }
    if (status.state !== 'capturing') {
      // Drain what was written, then end the run like an interrupted microphone.
      if (this.reading) this.read(Number.MAX_SAFE_INTEGER);
      if (this.closed) return;
      const reason = status.reason ?? status.state;
      hilog.info(0x5052, TAG, 'host capture: ended by the app (%{public}s)', reason);
      this.close('stop');
      this.listener.onLost(reason);
    }
  }

  private read(limit: number = READ_CHUNK_BYTES): void {
    while (!this.closed && limit > 0) {
      const buffer = this.first ?? stream.streamPull(this.fd);
      this.first = null;
      if (buffer === null) {
        if (!this.finishing) {
          const reason = this.status()?.reason ?? 'channel';
          this.close('stop');
          this.listener.onLost(reason);
        }
        return;
      }
      if (!buffer.byteLength) return;
      const skip = Math.min(this.offset, buffer.byteLength);
      this.offset -= skip;
      limit -= buffer.byteLength;
      if (skip < buffer.byteLength) this.listener.onPcm(new Uint8Array(buffer, skip));
    }
  }

  private status(): HostCaptureStatus | null {
    try {
      return parseHostStatus(
        fs.accessSync(this.statusPath) ? fs.readTextSync(this.statusPath) : null,
        this.runId,
      );
    } catch {
      return null;
    }
  }

  private unavailable(reason: string): void {
    if (this.closed || this.live) return;
    hilog.warn(0x5052, TAG, 'host capture unavailable: %{public}s', reason);
    this.close('cancel');
    this.listener.onUnavailable(reason);
  }

  private writeControl(state: ImeCaptureControl['state']): void {
    const control: ImeCaptureControl = { runId: this.runId, state, at: Date.now() };
    const temporary = `${this.controlPath}.tmp`;
    try {
      const file = fs.openSync(
        temporary,
        fs.OpenMode.CREATE | fs.OpenMode.WRITE_ONLY | fs.OpenMode.TRUNC,
      );
      fs.writeSync(file.fd, JSON.stringify(control));
      fs.closeSync(file);
      fs.renameSync(temporary, this.controlPath);
    } catch (error) {
      hilog.warn(0x5052, TAG, 'host capture control write failed: %{public}s', String(error));
    }
  }

  private removeQuietly(path: string): void {
    try {
      if (fs.accessSync(path)) fs.unlinkSync(path);
    } catch {
      /* the main app sweeps leftovers */
    }
  }
}
