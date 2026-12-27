/**
 * Local safety recording of one confirmed run, keyboard or app (Android `PressayRecordingStore`): the
 * audio is Ogg/Opus-encoded with its own encoder and appended to `audio.ogg` as it is captured, so a run whose
 * realtime path fails still leaves its audio for file transcription from History.
 */
import fs from '@ohos.file.fs';
import hilog from '@ohos.hilog';
import * as codec from 'libpressay_codec.so';
import type { RecordingManifest, RecordingInputMode, RecordingStore } from './RecordingStore';

/** SPEECH_RECORDING_MAX_SAMPLES headroom: 10 minutes at 16 kHz. */
const MAX_SAMPLES = 16_000 * 60 * 10;
/** How often the sample count is checkpointed into the manifest while capturing. */
const CHECKPOINT_MS = 5000;

export class LocalRecorder {
  private encoder: number | null;
  private file: fs.File | null;
  private samples = 0;
  private failed = false;
  private revoked = false;

  get discarded(): boolean {
    return this.revoked;
  }

  discard(): void {
    if (this.revoked) return;
    this.revoked = true;
    if (this.encoder !== null) codec.free(this.encoder);
    this.encoder = null;
    if (this.file !== null) {
      try {
        fs.closeSync(this.file);
      } catch {
        /* Removal must still run after a failed close. */
      }
      this.file = null;
    }
    if (this.memoryOnly) this.recordings.discardTransient(this.id);
    else this.recordings.remove(this.ownerId, this.id);
  }

  /** A removed path stays absent for this UUID even if retention was re-enabled between two frames. */
  private writable(): boolean {
    if (this.revoked) return false;
    if (this.memoryOnly) {
      if (this.recordings.read(this.ownerId, this.id)) return true;
      this.discard();
      return false;
    }
    if (
      !fs.accessSync(this.recordings.audioFile(this.ownerId, this.id)) ||
      this.recordings.retention(this.ownerId) === 'none'
    ) {
      this.discard();
      return false;
    }
    return true;
  }
  private lastCheckpoint = Date.now();

  private constructor(
    private readonly recordings: RecordingStore,
    readonly ownerId: string,
    readonly id: string,
    encoder: number,
    file: fs.File | null,
    readonly memoryOnly = false,
  ) {
    this.encoder = encoder;
    this.file = file;
  }

  /** Null when nothing should be recorded (retention unreadable or "none", no room) or the files cannot open. */
  static start(
    recordings: RecordingStore,
    ownerId: string,
    id: string,
    mode: RecordingInputMode,
    memoryOnly = false,
  ): LocalRecorder | null {
    if (memoryOnly) {
      if (!recordings.beginTransient(ownerId, id, mode)) return null;
      const encoder = codec.open();
      if (encoder !== null) return new LocalRecorder(recordings, ownerId, id, encoder, null, true);
      recordings.discardTransient(id);
      return null;
    }
    if (!recordings.begin(ownerId, id, mode)) return null;
    const encoder = codec.open();
    if (encoder === null) {
      recordings.remove(ownerId, id);
      return null;
    }
    try {
      const file = fs.openSync(
        recordings.audioFile(ownerId, id),
        fs.OpenMode.CREATE | fs.OpenMode.WRITE_ONLY | fs.OpenMode.APPEND,
      );
      return new LocalRecorder(recordings, ownerId, id, encoder, file);
    } catch {
      codec.free(encoder);
      recordings.remove(ownerId, id);
      return null;
    }
  }

  get sampleCount(): number {
    return this.samples;
  }

  /** Append 16 kHz mono s16le PCM. A failure stops recording; the run itself goes on. */
  append(pcm: Uint8Array): void {
    if (this.failed || this.encoder === null || pcm.byteLength === 0) return;
    if (!this.writable() || this.samples + pcm.byteLength / 2 > MAX_SAMPLES) return;
    const pages = codec.write(
      this.encoder,
      pcm.buffer.slice(pcm.byteOffset, pcm.byteOffset + pcm.byteLength),
    );
    if (pages === null || !this.writePages(pages)) {
      this.failed = true;
      return;
    }
    this.samples += pcm.byteLength / 2;
    if (Date.now() - this.lastCheckpoint >= CHECKPOINT_MS) {
      this.lastCheckpoint = Date.now();
      const manifest = this.recordings.read(this.ownerId, this.id);
      if (manifest && manifest.state === 'capturing')
        this.recordings.write(this.ownerId, { ...manifest, sampleCount: this.samples });
    }
  }

  /**
   * Seal: "sealed" when the audio is complete (the run reached stop), "incomplete" otherwise. `extra` carries
   * noSpeech / cancelled.
   */
  finish(complete: boolean, extra: Record<string, unknown> = {}): RecordingManifest | null {
    if (this.encoder === null || !this.writable()) return null;
    if (!this.failed && (this.memoryOnly || this.file !== null)) {
      const tail = codec.finish(this.encoder);
      if (tail === null || !this.writePages(tail)) this.failed = true;
    }
    codec.free(this.encoder);
    this.encoder = null;
    if (this.file !== null) {
      try {
        fs.closeSync(this.file);
      } catch {
        /* already closed */
      }
      this.file = null;
    }
    const manifest = this.recordings.seal(
      this.ownerId,
      this.id,
      complete && !this.failed,
      this.samples,
      extra,
    );
    hilog.info(
      0x5052,
      'PressayRecording',
      'recording sealed: %{public}s, %{public}d samples',
      manifest?.state ?? 'none',
      this.samples,
    );
    return manifest;
  }

  private writePages(pages: ArrayBuffer): boolean {
    if (pages.byteLength === 0) return true;
    if (this.memoryOnly) return this.recordings.appendTransient(this.ownerId, this.id, pages);
    try {
      return fs.writeSync(this.file!.fd, pages) === pages.byteLength;
    } catch {
      return false;
    }
  }
}
