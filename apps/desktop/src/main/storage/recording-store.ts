import { createHash, randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import {
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeSync,
  truncateSync,
  renameSync,
} from 'node:fs';
import path from 'node:path';
import {
  LOCAL_DIRECTORY,
  LOCAL_FILE,
  historyRetentionCutoff,
  RECORDING_FILE,
  RECORDING_MANIFEST_SCHEMA,
  RECORDING_CAPACITY_BYTES,
  RECORDING_MAX_PCM_BYTES,
  RECORDING_MAX_AUDIO_BYTES,
  type RecordingManifest,
  type OwnerGuard,
} from '@pressay/local-storage';
import { MY_PREFERENCES_SCHEMA, type HistoryRetention } from '@pressay/contracts';
import { localData, ownerEpoch } from './local-data.js';
import type { PlayableRecording, RecordingPlaybackAudio } from '../../shared/ipc-contract.js';
import { logger } from '../diagnostics/logger.js';
import { excludeRecordingDirectoryFromBackup } from '../system/native-helper.js';
import {
  createRecordingEncoder,
  inspectRecordingAudio,
  inspectStoredRecording,
} from '../audio/recording-audio.js';
import { RUNTIME_PROFILE_DEFINITION } from '@runtime-profile-definition';
import { withAccountDatabase } from './account-sqlite.js';
import { accountStore } from '../account/account-store.js';

interface Writer {
  fd: number;
  manifest: RecordingManifest;
  directory: string;
  guard: OwnerGuard;
  sequence: number;
  syncedBytes: number;
  encoder: ReturnType<typeof createRecordingEncoder>;
}
interface TransientRecording {
  manifest: RecordingManifest;
  guard: OwnerGuard;
  encoder: ReturnType<typeof createRecordingEncoder> | null;
  frames: Buffer[];
  byteLength: number;
  sequence: number;
}
interface RecordingScope {
  directory: string | null;
  directories?(): string[];
  guard(): OwnerGuard;
  protectDirectory?(directory: string): void;
  migrateLegacy?: boolean;
}
const defaultScope: RecordingScope = {
  get directory() {
    return localData.directory;
  },
  directories: () => localData.directories(),
  guard: () => ownerEpoch.guard(),
  protectDirectory: excludeRecordingDirectoryFromBackup,
  migrateLegacy: RUNTIME_PROFILE_DEFINITION.kind === 'development',
};

/** Remove the explicit option in the only account directory; do not use the default values of fields in the schema to guess the deletion period. */
function readRetention(directory: string): HistoryRetention | null {
  try {
    const file = JSON.parse(readFileSync(path.join(directory, LOCAL_FILE.account), 'utf8'));
    const value = file?.pendingPatch?.historyRetention ?? file?.preferences?.historyRetention;
    const parsed = MY_PREFERENCES_SCHEMA.shape.historyRetention.safeParse(value);
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}
function expiry(createdAt: number, retention: HistoryRetention | null): string | null {
  if (retention === null || retention === 'forever') return null;
  return new Date(
    retention === 'none' ? createdAt : createdAt - historyRetentionCutoff(retention, 0)!,
  ).toISOString();
}
function expired(expiresAt: string | null, now: number): boolean {
  return expiresAt !== null && Date.parse(expiresAt) <= now;
}

/** The “Main” process is the only one who can write data. The sequence in which these small chunks of data are added, along with the process of sealing them, forms the boundary for maintaining integrity. No hole can be sealed without proper procedures being followed. */
export class RecordingStore extends EventEmitter {
  private readonly writers = new Map<string, Writer>();
  private readonly transient = new Map<string, TransientRecording>();
  private readonly discarded = new Map<string, OwnerGuard>();
  // Sealed files consume their on-disk size. Active writers reserve one complete recording.
  private reservedBytes: number | null = null;
  private readonly protectedDirectories = new Map<string, string>();
  constructor(
    private readonly scope: RecordingScope = defaultScope,
    private readonly now: () => number = Date.now,
  ) {
    super();
  }
  private root(): string | null {
    return this.scope.directory
      ? path.join(this.scope.directory, LOCAL_DIRECTORY.recordings)
      : null;
  }
  private directory(id: string): string {
    if (!RECORDING_MANIFEST_SCHEMA.shape.id.safeParse(id).success)
      throw new Error('Invalid recording identity');
    const root = this.root();
    if (!root) throw new Error('Recording owner unavailable');
    return path.join(root, id);
  }
  private save(directory: string, manifest: RecordingManifest): void {
    withAccountDatabase(path.dirname(path.dirname(directory)), (store) =>
      store.putRecording(manifest),
    );
  }
  isRetentionDisabled(id?: string): boolean {
    if (id && this.discarded.get(id)?.valid()) return true;
    return this.scope.directory !== null && readRetention(this.scope.directory) === 'none';
  }
  private measureCapacity(): number {
    const roots = new Set(
      (this.scope.directories?.() ?? []).map((owner) =>
        path.join(owner, LOCAL_DIRECTORY.recordings),
      ),
    );
    const root = this.root();
    if (root) roots.add(root);
    let bytes = this.writers.size * RECORDING_MAX_AUDIO_BYTES;
    for (const directory of roots) {
      if (!existsSync(directory)) continue;
      for (const id of readdirSync(directory)) {
        const folder = path.join(directory, id);
        if (this.writers.get(id)?.directory === folder) continue;
        const audio = path.join(folder, RECORDING_FILE.audio);
        if (existsSync(audio)) bytes += statSync(audio).size;
      }
    }
    this.reservedBytes = bytes;
    return bytes;
  }

  /** Prime on owner binding and reconcile during idle maintenance. A failed scan must not admit a writer. */
  reconcileCapacity(): void {
    if (this.writers.size || !this.scope.directory) return;
    try {
      this.measureCapacity();
    } catch {
      this.reservedBytes = null;
    }
  }

  private checkCapacity(): void {
    const used = this.reservedBytes ?? this.measureCapacity();
    if (used + RECORDING_MAX_AUDIO_BYTES <= RECORDING_CAPACITY_BYTES) return;
    this.sweepExpired();
    if (this.measureCapacity() + RECORDING_MAX_AUDIO_BYTES > RECORDING_CAPACITY_BYTES)
      throw new Error('Recording capacity exhausted');
  }

  begin(
    id: string,
    inputMode: NonNullable<RecordingManifest['inputMode']>,
    storage: 'persistent' | 'allow-transient' | 'memory-only' = 'persistent',
  ): void {
    if (this.writers.has(id) || this.transient.has(id)) return;
    const guard = this.scope.guard();
    if (!guard.ownerId || !guard.valid()) throw new Error('Recording owner unavailable');
    const manifest: RecordingManifest = {
      version: 1,
      id,
      mode: inputMode === 'translation' ? 'dictation' : inputMode,
      inputMode,
      state: 'capturing',
      sampleCount: 0,
      createdAt: new Date(this.now()).toISOString(),
    };
    // Practice uses the full recovery pipeline without creating an account file or a history row.
    if (storage === 'memory-only' || this.isRetentionDisabled()) {
      if (storage !== 'persistent') {
        this.transient.set(id, {
          manifest,
          guard,
          encoder: createRecordingEncoder(),
          sequence: 0,
          frames: [],
          byteLength: 0,
        });
      } else this.discarded.set(id, guard);
      return;
    }
    const root = this.root()!;
    this.checkCapacity();
    mkdirSync(root, { recursive: true, mode: 0o700 });
    if (this.scope.protectDirectory) {
      const stats = statSync(root);
      const identity = `${stats.dev}:${stats.ino}`;
      if (this.protectedDirectories.get(root) !== identity) {
        this.scope.protectDirectory(root);
        this.protectedDirectories.set(root, identity);
      }
    }
    const directory = this.directory(id);
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    const fd = openSync(path.join(directory, RECORDING_FILE.audio), 'wx', 0o600);
    let encoder: ReturnType<typeof createRecordingEncoder> | undefined;
    try {
      encoder = createRecordingEncoder();
      this.save(directory, manifest);
    } catch (error) {
      encoder?.free();
      closeSync(fd);
      throw error;
    }
    if (this.reservedBytes !== null) this.reservedBytes += RECORDING_MAX_AUDIO_BYTES;
    this.writers.set(id, { fd, manifest, directory, guard, sequence: 0, syncedBytes: 0, encoder });
  }
  append(id: string, sequence: number, pcm: Uint8Array): void {
    const memory = this.transient.get(id);
    if (memory) {
      if (
        !memory.guard.valid() ||
        !memory.encoder ||
        sequence !== memory.sequence ||
        pcm.byteLength % 2 ||
        pcm.byteLength > 64 * 1024 ||
        memory.manifest.sampleCount * 2 + pcm.byteLength > RECORDING_MAX_PCM_BYTES
      ) {
        this.discardTransient(id);
        throw new Error('Recording continuity lost');
      }
      this.appendTransientPage(memory, memory.encoder.encode(pcm));
      memory.manifest.sampleCount += pcm.byteLength / 2;
      memory.sequence += 1;
      return;
    }
    const writer = this.writers.get(id);
    if (!writer && this.isRetentionDisabled(id)) return;
    if (!writer || !writer.guard.valid()) throw new Error('Recording ownership ended');
    if (
      sequence !== writer.sequence ||
      pcm.byteLength % 2 ||
      pcm.byteLength > 64 * 1_024 ||
      writer.manifest.sampleCount * 2 + pcm.byteLength > RECORDING_MAX_PCM_BYTES
    ) {
      this.seal(id, false);
      throw new Error('Recording continuity lost');
    }
    try {
      const encoded = writer.encoder.encode(pcm);
      let offset = 0;
      while (offset < encoded.byteLength) {
        const written = writeSync(writer.fd, encoded, offset, encoded.byteLength - offset);
        if (written <= 0) throw new Error('Recording write made no progress');
        offset += written;
      }
      writer.manifest.sampleCount += pcm.byteLength / 2;
      writer.sequence += 1;
      if (writer.manifest.sampleCount * 2 - writer.syncedBytes >= 32_000) {
        fsyncSync(writer.fd);
        writer.syncedBytes = writer.manifest.sampleCount * 2;
      }
    } catch (error) {
      this.seal(id, false);
      throw error;
    }
  }
  private appendTransientPage(memory: TransientRecording, page: Uint8Array): void {
    if (memory.byteLength + page.byteLength > RECORDING_MAX_AUDIO_BYTES)
      throw new Error('Recording capacity exhausted');
    if (page.byteLength) memory.frames.push(Buffer.from(page));
    memory.byteLength += page.byteLength;
  }
  discardTransient(id: string): void {
    const memory = this.transient.get(id);
    if (memory) {
      this.transient.delete(id);
      memory.encoder?.free();
    }
  }
  seal(
    id: string,
    complete: boolean,
    expected?: { frames: number; samples: number },
  ): RecordingManifest | null {
    const memory = this.transient.get(id);
    if (memory) {
      if (
        !complete ||
        !memory.guard.valid() ||
        (expected &&
          (expected.frames !== memory.sequence || expected.samples !== memory.manifest.sampleCount))
      ) {
        this.discardTransient(id);
        return null;
      }
      if (memory.encoder) {
        try {
          this.appendTransientPage(memory, memory.encoder.finish());
          const audio = Buffer.concat(memory.frames, memory.byteLength);
          if (
            memory.manifest.sampleCount > 0 &&
            inspectRecordingAudio(audio).sampleCount !== memory.manifest.sampleCount
          ) {
            throw new Error('Recording continuity lost');
          }
          memory.manifest = {
            ...memory.manifest,
            state: 'sealed',
            sha256: createHash('sha256').update(audio).digest('hex'),
          };
          memory.frames = [audio];
        } catch (error) {
          this.discardTransient(id);
          throw error;
        }
        memory.encoder.free();
        memory.encoder = null;
      }
      return memory.manifest;
    }
    const discarded = this.discarded.get(id);
    this.discarded.delete(id);
    if (discarded?.valid()) return null;
    const writer = this.writers.get(id);
    const ownerDirectory = writer
      ? path.dirname(path.dirname(writer.directory))
      : this.scope.directory;
    const retention = ownerDirectory ? readRetention(ownerDirectory) : null;
    if (retention === 'none') {
      this.remove(id);
      return null;
    }
    if (!writer) return this.get(id);
    this.writers.delete(id);
    complete &&=
      expected === undefined ||
      (expected.frames === writer.sequence && expected.samples === writer.manifest.sampleCount);
    try {
      const tail = writer.encoder.finish();
      let offset = 0;
      while (offset < tail.length) {
        const written = writeSync(writer.fd, tail, offset, tail.length - offset);
        if (written <= 0) throw new Error('Recording write made no progress');
        offset += written;
      }
      fsyncSync(writer.fd);
    } finally {
      writer.encoder.free();
      closeSync(writer.fd);
    }
    const audio = readFileSync(path.join(writer.directory, RECORDING_FILE.audio));
    if (this.reservedBytes !== null) this.reservedBytes += audio.length - RECORDING_MAX_AUDIO_BYTES;
    if (
      writer.manifest.sampleCount > 0 &&
      inspectRecordingAudio(audio).sampleCount !== writer.manifest.sampleCount
    )
      complete = false;
    const manifest: RecordingManifest = {
      ...writer.manifest,
      state: complete ? 'sealed' : 'incomplete',
      sha256: createHash('sha256').update(audio).digest('hex'),
    };
    this.save(writer.directory, manifest);
    this.emit('changed');
    return manifest;
  }
  interrupt(id: string): void {
    if (!this.writers.has(id)) return;
    try {
      this.seal(id, false);
    } catch {
      logger.log('voice', '录音未完成封口；保留原始字节供下次启动恢复');
    }
  }
  closeAll(): void {
    for (const id of this.writers.keys()) this.interrupt(id);
    for (const id of this.transient.keys()) this.discardTransient(id);
    this.discarded.clear();
    this.reservedBytes = null;
    this.emit('changed');
  }
  /** Do not switch accounts, do not play audio, clean up based on the historical retention options of each account. */
  sweepExpired(): void {
    const directories =
      this.scope.directories?.() ?? (this.scope.directory ? [this.scope.directory] : []);
    let removed = false;
    for (const ownerDirectory of directories) {
      const retention = readRetention(ownerDirectory);
      if (retention === null || retention === 'forever') continue;
      try {
        const metadata = withAccountDatabase(ownerDirectory, (store) => store.recordings());
        if (this.pruneOwner(ownerDirectory, metadata, retention)) removed = true;
      } catch {
        // One unreadable account must not block cleanup for the rest of the device.
      }
    }
    if (removed) this.emit('changed');
  }

  /** Delete metadata in one transaction per owner. Only remove files after it commits. */
  private pruneOwner(
    ownerDirectory: string,
    metadata: Map<string, RecordingManifest | null>,
    retention: HistoryRetention | null,
  ): boolean {
    if (retention === null || retention === 'forever') return false;
    const root = path.join(ownerDirectory, LOCAL_DIRECTORY.recordings);
    const ids = new Set([...metadata.keys(), ...(existsSync(root) ? readdirSync(root) : [])]);
    const expiredIds: string[] = [];
    for (const id of ids) {
      if (!RECORDING_MANIFEST_SCHEMA.shape.id.safeParse(id).success) continue;
      const directory = path.join(root, id);
      const writer = this.writers.get(id);
      const active = writer?.directory === directory ? writer : undefined;
      if (active && retention !== 'none') continue;
      try {
        const date = RECORDING_MANIFEST_SCHEMA.shape.createdAt.safeParse(
          metadata.get(id)?.createdAt,
        );
        const createdAt = date.success
          ? Date.parse(date.data)
          : Math.max(
              0,
              ...[
                directory,
                path.join(directory, RECORDING_FILE.audio),
                path.join(directory, RECORDING_FILE.manifest),
              ]
                .filter((file) => existsSync(file))
                .map((file) => statSync(file).mtimeMs),
            );
        if (!createdAt && retention !== 'none') continue;
        if (retention === 'none' || expired(expiry(createdAt, retention), this.now())) {
          if (active) {
            this.discarded.set(id, active.guard);
            this.writers.delete(id);
            active.encoder.free();
            closeSync(active.fd);
          }
          expiredIds.push(id);
        }
      } catch {
        // Leave unreadable files for a later sweep.
      }
    }
    if (!expiredIds.length) return false;
    withAccountDatabase(ownerDirectory, (store) => {
      for (const id of expiredIds) store.deleteRecording(id);
    });
    this.reservedBytes = null;
    for (const id of expiredIds) {
      metadata.delete(id);
      try {
        rmSync(path.join(root, id), { recursive: true, force: true });
      } catch {
        // Unlinked files are still counted against capacity and retried by the next sweep.
      }
    }
    return true;
  }
  get(id: string): RecordingManifest | null {
    const memory = this.transient.get(id);
    if (memory) return memory.guard.valid() ? memory.manifest : null;
    const directory = this.directory(id);
    try {
      const manifest = RECORDING_MANIFEST_SCHEMA.parse(
        withAccountDatabase(path.dirname(path.dirname(directory)), (store) => store.recording(id)),
      );
      const retention = readRetention(this.scope.directory!);
      const expiresAt = expiry(Date.parse(manifest.createdAt), retention);
      if (retention === 'none' || expired(expiresAt, this.now())) {
        this.remove(id);
        return null;
      }
      return manifest;
    } catch {
      return null;
    }
  }
  /** The diagnostic only reads the container duration of sealed files, without using manifest or wall clock for estimation. */
  audioDurationMs(id: string): number | null {
    const guard = this.scope.guard();
    if (!guard.ownerId || !guard.valid() || this.writers.has(id)) return null;
    try {
      const manifest = this.get(id);
      if (!manifest || manifest.state === 'capturing') return null;
      const info = inspectRecordingAudio(this.readAudio(id), true);
      return guard.valid() ? Math.round(info.durationSamples48k / 48) : null;
    } catch {
      return null;
    }
  }
  list(): RecordingManifest[] {
    const root = this.root();
    const owner = this.scope.directory;
    if (!root || !owner) return [];
    const result: RecordingManifest[] = [];
    const recordings = withAccountDatabase(owner, (store) => store.recordings());
    if (this.pruneOwner(owner, recordings, readRetention(owner))) this.emit('changed');
    if (owner !== this.scope.directory) return [];
    for (const [id, raw] of recordings) {
      if (this.writers.has(id)) continue;
      const parsed = RECORDING_MANIFEST_SCHEMA.safeParse(raw);
      if (!parsed.success || parsed.data.id !== id) continue;
      let manifest = parsed.data;
      if (this.scope.migrateLegacy && existsSync(path.join(root, id, 'audio.wav'))) {
        try {
          manifest = this.migrateLegacy(path.join(root, id), manifest);
        } catch {
          continue;
        }
      }
      if (manifest.state === 'capturing') {
        const audio = path.join(root, id, RECORDING_FILE.audio);
        if (!existsSync(audio)) {
          result.push(manifest);
          continue;
        }
        try {
          const info = inspectRecordingAudio(readFileSync(audio), true);
          truncateSync(audio, info.byteLength);
          manifest = {
            ...manifest,
            state: 'incomplete',
            sampleCount: info.sampleCount,
            sha256: createHash('sha256').update(readFileSync(audio)).digest('hex'),
          };
        } catch {
          manifest = { ...manifest, state: 'incomplete', sampleCount: 0 };
          delete manifest.sha256;
        }
        this.save(path.join(root, id), manifest);
      }
      result.push(manifest);
    }
    return result.sort((left, right) => right.createdAt.localeCompare(left.createdAt));
  }
  private migrateLegacy(directory: string, manifest: RecordingManifest): RecordingManifest {
    const legacy = path.join(directory, 'audio.wav');
    const bytes = readFileSync(legacy);
    if (
      bytes.length < 44 ||
      bytes.toString('ascii', 0, 4) !== 'RIFF' ||
      bytes.toString('ascii', 8, 16) !== 'WAVEfmt ' ||
      bytes.readUInt16LE(20) !== 1 ||
      bytes.readUInt16LE(22) !== 1 ||
      bytes.readUInt32LE(24) !== 16_000 ||
      bytes.readUInt16LE(34) !== 16 ||
      bytes.toString('ascii', 36, 40) !== 'data' ||
      (bytes.length - 44) % 2 ||
      bytes.length - 44 > RECORDING_MAX_PCM_BYTES
    )
      throw new Error('Invalid development recording');
    const encoder = createRecordingEncoder();
    const temporary = path.join(directory, 'audio.ogg.tmp');
    let fd: number | undefined;
    try {
      fd = openSync(temporary, 'w', 0o600);
      for (let offset = 44; offset < bytes.length; offset += 32_000)
        writeSync(fd, encoder.encode(bytes.subarray(offset, offset + 32_000)));
      writeSync(fd, encoder.finish());
      fsyncSync(fd);
    } finally {
      encoder.free();
      if (fd !== undefined) closeSync(fd);
    }
    const audio = readFileSync(temporary);
    const info = inspectRecordingAudio(audio);
    if (info.sampleCount !== (bytes.length - 44) / 2)
      throw new Error('Development conversion lost samples');
    renameSync(temporary, path.join(directory, RECORDING_FILE.audio));
    this.reservedBytes = null;
    const next = {
      ...manifest,
      state: manifest.state === 'capturing' ? ('incomplete' as const) : manifest.state,
      sampleCount: info.sampleCount,
      sha256: createHash('sha256').update(audio).digest('hex'),
      attemptRequestId: randomUUID(),
    };
    delete next.taskId;
    delete next.abandonRequested;
    this.save(directory, next);
    rmSync(legacy);
    return next;
  }
  private playable(
    id: string,
    known?: RecordingManifest,
    retention?: HistoryRetention | null,
  ): PlayableRecording | null {
    const guard = this.scope.guard();
    if (!guard.ownerId || !guard.valid() || !this.root() || this.writers.has(id)) return null;
    try {
      const manifest = known ?? this.get(id);
      if (!manifest || manifest.id !== id || manifest.state === 'capturing') return null;
      const policy = retention === undefined ? readRetention(this.scope.directory!) : retention;
      if (policy === 'none') return null;
      const expiresAt = expiry(Date.parse(manifest.createdAt), policy);
      if (expired(expiresAt, this.now())) {
        this.remove(id);
        return null;
      }
      const stats = statSync(path.join(this.directory(id), RECORDING_FILE.audio));
      if (
        !stats.isFile() ||
        stats.size < 1 ||
        stats.size > RECORDING_MAX_AUDIO_BYTES ||
        manifest.sampleCount < 1
      )
        return null;
      return guard.valid() ? { id, expiresAt } : null;
    } catch {
      return null;
    }
  }
  /** Only accept recordings that are currently available in the account and have not yet been restored to the final version; no upload will be triggered. */
  isTransient(id: string): boolean {
    return this.transient.has(id);
  }
  canRecover(id: string): boolean {
    if (!this.scope.guard().valid() || !this.scope.directory) return false;
    try {
      const manifest = this.get(id);
      return Boolean(
        manifest && !manifest.noSpeech && !manifest.recoveredText?.trim() && this.playable(id),
      );
    } catch {
      return false;
    }
  }
  listPlayable(): PlayableRecording[] {
    const guard = this.scope.guard();
    const owner = this.scope.directory;
    if (!owner || !guard.valid()) return [];
    const manifests = this.list();
    if (!guard.valid() || owner !== this.scope.directory) return [];
    const retention = readRetention(owner);
    return manifests.flatMap((manifest) => {
      const playable = this.playable(manifest.id, manifest, retention);
      return playable ? [playable] : [];
    });
  }
  readPlaybackAudio(id: string): RecordingPlaybackAudio | null {
    const guard = this.scope.guard();
    const playable = this.playable(id);
    if (!playable) return null;
    try {
      const bytes = this.readAudio(id);
      const manifest = this.get(id);
      if (!manifest) return null;
      const info = inspectStoredRecording(bytes, manifest);
      if (
        !info.sealed ||
        info.sampleCount !== manifest.sampleCount ||
        info.byteLength !== bytes.length ||
        createHash('sha256').update(bytes).digest('hex') !== manifest.sha256
      )
        return null;
      if (
        !guard.valid() ||
        expired(playable.expiresAt, this.now()) ||
        bytes.byteLength < 1 ||
        bytes.byteLength > RECORDING_MAX_AUDIO_BYTES
      )
        return null;
      return { bytes: new Uint8Array(bytes), expiresAt: playable.expiresAt };
    } catch {
      return null;
    }
  }
  readAudio(id: string): Buffer {
    const memory = this.transient.get(id);
    if (memory) {
      if (!memory.guard.valid() || memory.encoder) throw new Error('Recording unavailable');
      return Buffer.concat(memory.frames, memory.byteLength);
    }
    return readFileSync(path.join(this.directory(id), RECORDING_FILE.audio));
  }
  update(
    id: string,
    patch: Partial<
      Pick<
        RecordingManifest,
        | 'taskId'
        | 'recoveredText'
        | 'noSpeech'
        | 'cancelled'
        | 'state'
        | 'attemptRequestId'
        | 'abandonRequested'
        | 'diagnostics'
      >
    >,
  ): RecordingManifest {
    const manifest = this.get(id);
    if (!manifest) throw new Error('Recording unavailable');
    const next = RECORDING_MANIFEST_SCHEMA.parse({ ...manifest, ...patch });
    const memory = this.transient.get(id);
    if (memory) memory.manifest = next;
    else {
      this.save(this.directory(id), next);
      this.emit('changed');
    }
    return next;
  }
  recovered(id: string, text: string): void {
    // Transcription does not append an Ogg end page to an interrupted stream.
    const state = this.get(id)?.state === 'incomplete' ? 'incomplete' : 'recovered';
    this.update(id, { recoveredText: text, state, noSpeech: false, cancelled: false });
  }
  markCancelled(id: string): void {
    this.interrupt(id);
    try {
      if (this.get(id)) this.update(id, { cancelled: true });
    } catch {
      logger.log('voice', '录音取消状态未能保存；保留录音供手动恢复');
    }
  }
  markNoSpeech(id: string): void {
    const manifest = this.get(id);
    if (manifest && !manifest.recoveredText?.trim())
      this.update(id, { noSpeech: true, cancelled: false });
  }
  remove(id: string): void {
    if (this.transient.has(id)) {
      this.discardTransient(id);
      return;
    }
    this.discarded.delete(id);
    const writer = this.writers.get(id);
    if (writer) {
      this.writers.delete(id);
      writer.encoder.free();
      closeSync(writer.fd);
    }
    this.reservedBytes = null;
    const directory = writer?.directory ?? this.directory(id);
    withAccountDatabase(path.dirname(path.dirname(directory)), (store) =>
      store.deleteRecording(id),
    );
    rmSync(directory, { recursive: true, force: true });
    this.emit('changed');
  }
}
export const recordingStore = new RecordingStore();
localData.on('changed', () => {
  recordingStore.closeAll();
  recordingStore.reconcileCapacity();
});
accountStore.on('changed', () => {
  recordingStore.sweepExpired();
  recordingStore.emit('changed');
});
