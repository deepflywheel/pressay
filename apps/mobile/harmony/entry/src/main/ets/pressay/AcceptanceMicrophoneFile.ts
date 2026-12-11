/**
 * Acceptance-only microphone substitute; port of the Android `AcceptanceMicrophoneFile`.
 *
 * Only a debuggable installation opens it (release and store packages never do). When
 * `files/acceptance-microphone.wav` (16 kHz, mono, 16-bit PCM) exists in the app's private storage, every
 * block the capturer delivers is overwritten with the next stretch of that file, starting from the file
 * head on each capture and continuing with silence once it ends. The capturer, the continuous task, and
 * everything downstream run unchanged, so scripted acceptance can dictate without a loudspeaker. Without
 * the file the microphone is used as usual.
 */
import bundleManager from '@ohos.bundle.bundleManager';
import fs from '@ohos.file.fs';

const WAV_HEADER_BYTES = 44;

function debuggableInstallation(): boolean {
  try {
    return bundleManager.getBundleInfoForSelfSync(
      bundleManager.BundleFlag.GET_BUNDLE_INFO_WITH_APPLICATION,
    ).appInfo.debug;
  } catch {
    return false;
  }
}

export class AcceptanceMicrophoneFile {
  private offset = WAV_HEADER_BYTES;

  private constructor(private fd: number) {}

  static open(filesDir: string): AcceptanceMicrophoneFile | null {
    if (!debuggableInstallation()) return null;
    const path = `${filesDir}/acceptance-microphone.wav`;
    try {
      if (!fs.accessSync(path) || fs.statSync(path).size <= WAV_HEADER_BYTES) return null;
      return new AcceptanceMicrophoneFile(fs.openSync(path, fs.OpenMode.READ_ONLY).fd);
    } catch {
      return null;
    }
  }

  /** Overwrites the captured block in place. */
  fill(buffer: ArrayBuffer): void {
    let read = 0;
    if (this.fd >= 0) {
      try {
        read = fs.readSync(this.fd, buffer, { offset: this.offset, length: buffer.byteLength });
      } catch {
        read = 0;
      }
      this.offset += read;
    }
    if (read < buffer.byteLength) new Uint8Array(buffer, read).fill(0);
  }

  close(): void {
    if (this.fd < 0) return;
    try {
      fs.closeSync(this.fd);
    } catch {
      /* already closed */
    }
    this.fd = -1;
  }
}
