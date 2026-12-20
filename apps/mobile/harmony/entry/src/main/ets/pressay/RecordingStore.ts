/**
 * Local safety recordings (shared schema `RECORDING_MANIFEST_SCHEMA`, packages/local-storage/src/recordings.ts):
 * `accounts/<owner>/recordings/<id>/audio.ogg` (Ogg/Opus, written live) + `recording.json` (manifest). Android keeps
 * the manifest in its account database; HarmonyOS has no shared database between the app and the input method
 * process, so the manifest is the file the schema names.
 *
 * Writers: the input method creates and seals the recordings of its own runs; the main app patches recovery
 * fields (taskId, recoveredText, ...) and removes them. The two never write the same recording at the same time:
 * the app only touches a recording once the keyboard has sealed it (or it went stale).
 */
import fs from '@ohos.file.fs';
import cryptoFramework from '@ohos.security.cryptoFramework';
import { PressayStore } from './PressayStore';

export type RecordingMode = 'dictation' | 'command';
export type RecordingState = 'capturing' | 'sealed' | 'incomplete' | 'recovered';

export interface RecordingManifest {
  version: 1;
  id: string;
  createdAt: string;
  mode: RecordingMode;
  state: RecordingState;
  sampleCount: number;
  sha256?: string;
  taskId?: string;
  attemptRequestId?: string;
  abandonRequested?: boolean;
  recoveredText?: string;
  noSpeech?: boolean;
  cancelled?: boolean;
  [key: string]: unknown;
}

const AUDIO = 'audio.ogg';
const MANIFEST = 'recording.json';
const DIRECTORY = 'recordings';
/** RECORDING_CAPACITY_BYTES: all recordings of an account together. */
const CAPACITY_BYTES = 512 * 1024 * 1024;
/** SPEECH_FILE_MAX_BYTES headroom for one new recording. */
const MAX_AUDIO_BYTES = 25 * 1024 * 1024;
/** A "capturing" recording whose files have not moved for this long was left behind by a dead run. */
const STALE_CAPTURE_MS = 2 * 60 * 1000;
/** Zero-sample stubs kept for an abandon intent live a day before they expire. */
const ABANDON_STUB_MS = 24 * 3600 * 1000;
const RETENTION_HOURS: Record<string, number | null> = {
  forever: null,
  '30d': 720,
  '7d': 168,
  '1d': 24,
  none: 0,
};
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Manifest keys the main app may patch (Android `PressayRecordingStore.PATCHABLE`). */
export const PATCHABLE_KEYS = [
  'state',
  'taskId',
  'attemptRequestId',
  'recoveredText',
  'noSpeech',
  'cancelled',
  'abandonRequested',
  'historyId',
];

export class RecordingStore {
  constructor(private readonly store: PressayStore) {}

  directory(ownerId: string, id: string): string {
    return `${this.root(ownerId)}/${id}`;
  }
  audioFile(ownerId: string, id: string): string {
    return `${this.directory(ownerId, id)}/${AUDIO}`;
  }
  private manifestFile(ownerId: string, id: string): string {
    return `${this.directory(ownerId, id)}/${MANIFEST}`;
  }
  private root(ownerId: string): string {
    return `${this.store.accountDirectory(ownerId)}/${DIRECTORY}`;
  }

  /** The account's retention, or null when it cannot be read (then nothing is recorded or deleted). */
  retention(ownerId: string): string | null {
    const value = this.store.preferences(ownerId).historyRetention;
    return typeof value === 'string' && value in RETENTION_HOURS ? value : null;
  }

  /**
   * Start a recording on disk for a confirmed run. False when there should be none: unreadable or "none"
   * retention (nothing on disk), a bad id, or no room left.
   */
  begin(ownerId: string, id: string, mode: RecordingMode): boolean {
    const retention = this.retention(ownerId);
    if (retention === null || retention === 'none' || !UUID.test(id)) return false;
    if (this.totalAudioBytes(ownerId) + MAX_AUDIO_BYTES > CAPACITY_BYTES) return false;
    try {
      fs.mkdirSync(this.directory(ownerId, id), true);
    } catch {
      return false;
    }
    return this.write(ownerId, {
      version: 1,
      id,
      createdAt: new Date().toISOString(),
      mode,
      state: 'capturing',
      sampleCount: 0,
    });
  }

  read(ownerId: string, id: string): RecordingManifest | null {
    if (!UUID.test(id)) return null;
    try {
      const value = JSON.parse(
        this.store.readText(this.manifestFile(ownerId, id)) ?? 'null',
      ) as RecordingManifest | null;
      return value && value.version === 1 && value.id === id ? value : null;
    } catch {
      return null;
    }
  }

  write(ownerId: string, manifest: RecordingManifest): boolean {
    return this.store.writeAtomic(
      this.manifestFile(ownerId, manifest.id),
      JSON.stringify(manifest),
    );
  }

  /** Merge a patch of allowed keys into the manifest. */
  update(ownerId: string, id: string, patch: Record<string, unknown>): RecordingManifest {
    const current = this.read(ownerId, id);
    if (!current) throw new Error('recording_unavailable');
    const next: RecordingManifest = { ...current };
    for (const key of Object.keys(patch)) {
      if (!PATCHABLE_KEYS.includes(key)) throw new Error('recording_unavailable');
      const value = patch[key];
      if (value === null || value === undefined) delete next[key];
      else next[key] = value;
    }
    if (!this.write(ownerId, next)) throw new Error('recording_unavailable');
    return next;
  }

  /** Close the recording: sealed when the audio is complete, incomplete otherwise; with the file's SHA-256. */
  seal(
    ownerId: string,
    id: string,
    complete: boolean,
    sampleCount: number,
    extra: Record<string, unknown> = {},
  ): RecordingManifest | null {
    const current = this.read(ownerId, id);
    if (!current) return null;
    const next: RecordingManifest = {
      ...current,
      ...extra,
      state: complete ? 'sealed' : 'incomplete',
      sampleCount: Math.max(0, Math.round(sampleCount)),
    };
    const hash = sha256File(this.audioFile(ownerId, id));
    if (hash) next.sha256 = hash;
    else delete next.sha256;
    return this.write(ownerId, next) ? next : null;
  }

  /**
   * All recordings of the account, newest first, with the retention applied: expired ones are deleted, and a
   * capture left behind by a run that died becomes "incomplete".
   */
  list(ownerId: string): RecordingManifest[] {
    const root = this.root(ownerId);
    if (!fs.accessSync(root)) return [];
    const retention = this.retention(ownerId);
    const hours = retention === null ? null : RETENTION_HOURS[retention];
    const now = Date.now();
    const rows: RecordingManifest[] = [];
    for (const id of fs.listFileSync(root)) {
      if (!UUID.test(id)) continue;
      let manifest = this.read(ownerId, id);
      if (!manifest) {
        if (retention === 'none') this.deleteDirectory(ownerId, id);
        continue;
      }
      const created = Date.parse(manifest.createdAt);
      const abandonStub = manifest.sampleCount === 0 && manifest.abandonRequested === true;
      const lifetime = abandonStub ? ABANDON_STUB_MS : hours === null ? null : hours * 3600 * 1000;
      // The host can revoke a writer in the IME process. Unlink its open file and manifest immediately.
      if (
        (retention === 'none' && !abandonStub) ||
        (lifetime !== null && manifest.state !== 'capturing' && !(now - created < lifetime))
      ) {
        this.deleteDirectory(ownerId, id);
        continue;
      }
      if (abandonStub && (manifest.recoveredText !== undefined || manifest.sha256 !== undefined)) {
        this.remove(ownerId, id);
        const cleaned = this.read(ownerId, id);
        if (!cleaned) continue;
        manifest = cleaned;
      }
      if (
        manifest.state === 'capturing' &&
        now - this.lastModified(ownerId, id) > STALE_CAPTURE_MS
      ) {
        manifest = this.seal(ownerId, id, false, manifest.sampleCount) ?? manifest;
      }
      rows.push(manifest);
    }
    return rows.sort((left, right) => Date.parse(right.createdAt) - Date.parse(left.createdAt));
  }

  /**
   * Remove a recording. With an abandon intent pending the audio goes but a zero-sample stub stays, so the
   * abandon can still be reported later (Android `remove`).
   */
  remove(ownerId: string, id: string): void {
    const manifest = this.read(ownerId, id);
    if (!manifest) {
      this.deleteDirectory(ownerId, id);
      return;
    }
    if (manifest.abandonRequested === true) {
      this.store.remove(this.audioFile(ownerId, id));
      const stub: RecordingManifest = {
        version: 1,
        id,
        mode: manifest.mode,
        createdAt: manifest.sampleCount === 0 ? manifest.createdAt : new Date().toISOString(),
        state: 'incomplete',
        sampleCount: 0,
        abandonRequested: true,
        attemptRequestId: manifest.attemptRequestId,
        taskId: manifest.taskId,
      };
      if (!this.write(ownerId, stub)) {
        this.deleteDirectory(ownerId, id);
        if (this.read(ownerId, id)) throw new Error('recording_unavailable');
      }
      return;
    }
    this.deleteDirectory(ownerId, id);
  }

  audioBytes(ownerId: string, id: string): number {
    const path = this.audioFile(ownerId, id);
    return fs.accessSync(path) ? fs.statSync(path).size : 0;
  }

  private totalAudioBytes(ownerId: string): number {
    const root = this.root(ownerId);
    if (!fs.accessSync(root)) return 0;
    let total = 0;
    for (const id of fs.listFileSync(root)) {
      if (UUID.test(id)) total += this.audioBytes(ownerId, id);
    }
    return total;
  }

  private lastModified(ownerId: string, id: string): number {
    let latest = 0;
    for (const path of [this.audioFile(ownerId, id), this.manifestFile(ownerId, id)]) {
      try {
        if (fs.accessSync(path)) latest = Math.max(latest, fs.statSync(path).mtime * 1000);
      } catch {
        /* ignore */
      }
    }
    return latest;
  }

  private deleteDirectory(ownerId: string, id: string): void {
    const directory = this.directory(ownerId, id);
    try {
      if (fs.accessSync(directory)) fs.rmdirSync(directory);
    } catch {
      /* next list retries */
    }
  }
}

/** Lower-case hex SHA-256 of a file, or null when it cannot be read. */
export function sha256File(path: string): string | null {
  try {
    if (!fs.accessSync(path)) return null;
    const md = cryptoFramework.createMd('SHA256');
    const file = fs.openSync(path, fs.OpenMode.READ_ONLY);
    try {
      const buffer = new ArrayBuffer(64 * 1024);
      let offset = 0;
      for (;;) {
        const read = fs.readSync(file.fd, buffer, { offset });
        if (read <= 0) break;
        md.updateSync({ data: new Uint8Array(buffer.slice(0, read)) });
        offset += read;
      }
    } finally {
      fs.closeSync(file);
    }
    return Array.from(md.digestSync().data)
      .map((byte) => byte.toString(16).padStart(2, '0'))
      .join('');
  } catch {
    return null;
  }
}
