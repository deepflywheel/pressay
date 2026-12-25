import { EventEmitter } from 'node:events';
import {
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeSync,
} from 'node:fs';
import path from 'node:path';

import {
  accountDirectoryName,
  corruptFileName,
  createOwnerEpoch,
  LOCAL_DIRECTORY,
  readLocalContainer,
  temporaryFileName,
  type LOCAL_FILE,
  type LocalContainerKind,
  type LocalFileRead,
} from '@pressay/local-storage';
import { app } from 'electron';
import type { z } from 'zod';

import { logger } from '../diagnostics/logger.js';

/**
 * Ownership of local data and file reading/writing.
 *
 * Two decisions are made here; consumption is only allowed here:
 *
 * 1. **Ownership is indicated by the directory.** Account-level files exist only in `userData/accounts/<userId>/`.
 *    Device-level files are kept in the `userData` root. The path is retrieved from here, so it's "forgotten to filter by account".
 *    This defect is not structural; logging out only unlinks the directory, while deleting the number actually removes the directory.
 *
 * 2. **Container-level damage is not null.** "Read succeeded / Does not exist / Container damaged" is only specified by contract `readLocalContainer`
 *    Ruling: The corruption lies not in illegal JSON or incorrect top-level types, but in field errors that are handled by each schema according to default rules for individual fields.
 *    The desktop main process is the only writer to all files, so any damage is isolated here (renamed to retain the original bytes, started in a null state).
 *    Never write back empty values—this will cause thousands of words to disappear silently for the user.
 */

export type JsonFileRead<T> = LocalFileRead<T>;

/**
 * Process-level owner level (Contract `createOwnerEpoch`, storage).
 *
 * Asynchronous execution is stored in temporary storage at the moment `guard()`. Before writing to disk or returning to memory, `valid()` rechecking—only compared with ownerId.
 * Unable to prevent logging out and relogging in with the same account; only after a certain number of attempts can it be prevented. Session renewal does not change the owner, and does not advance the level.
 */
export const ownerEpoch = createOwnerEpoch();

function readText(filePath: string): string | null {
  if (!existsSync(filePath)) return null;
  try {
    return readFileSync(filePath, 'utf8');
  } catch {
    return null;
  }
}

/**
 * Read a JSON file. `kind` is the top-level container type; the passed-in schema must handle field-level/line-level errors itself.
 * (Both the contract `local/files.ts` and `DICTIONARY_ROWS_SCHEMA` are written this way.) The only part that still fails at this point is the structure.
 * Main process is for the writer: container damage is isolated on the spot.
 */
export function readJsonFile<TSchema extends z.ZodTypeAny>(
  filePath: string,
  kind: LocalContainerKind,
  schema: TSchema,
): JsonFileRead<z.infer<TSchema>> {
  const read = readLocalContainer(readText(filePath), kind, schema);
  if (read.kind === 'corrupt') quarantine(filePath);
  return read;
}

/** Damaged files are renamed and retained. If the renaming fails (on read-only disks), the original files remain in their original location, and the caller still starts in an empty state. */
function quarantine(filePath: string): void {
  const name = path.basename(filePath);
  try {
    renameSync(filePath, path.join(path.dirname(filePath), corruptFileName(name)));
  } catch {
    // The next write will overwrite it using tmp + rename; the original bytes will not be preserved, but this is an extreme case on a read-only disk.
  }
  logger.event('warn', {
    eventName: 'storage.file.quarantined',
    attrs: { 'storage.file': name },
  });
}

/**
 * Temporary file → fsync → rename.
 *
 * fsync cannot be omitted: rename only ensures the atomicity of directory entries, not the data has been written to disk; a power failure will result in a problem.
 * Files with correct names but empty content—which would be read as "entirely damaged" and sent for isolation. Users would see that their settings had been cleared.
 * These files are in kilobytes, and the cost of fsync can be ignored.
 */
export function writeJsonFileAtomic(
  filePath: string,
  value: unknown,
  options: { readonly mode?: number; readonly pretty?: boolean } = {},
): void {
  writeBytesAtomic(
    filePath,
    options.pretty ? JSON.stringify(value, null, 2) : JSON.stringify(value),
    options.mode,
  );
}

export function writeBytesAtomic(
  filePath: string,
  bytes: string | Uint8Array,
  mode?: number,
): void {
  mkdirSync(path.dirname(filePath), { recursive: true });
  const temporaryPath = path.join(
    path.dirname(filePath),
    temporaryFileName(path.basename(filePath)),
  );
  // If temporary files remain after an exception, `w` will truncate and rewrite them, but will retain the old permission bits. It is necessary to delete them first to ensure that the mode takes effect from the first byte.
  rmSync(temporaryPath, { force: true });
  const descriptor = openSync(temporaryPath, 'w', mode);
  try {
    const data = typeof bytes === 'string' ? Buffer.from(bytes, 'utf8') : bytes;
    for (let offset = 0; offset < data.length; ) {
      const written = writeSync(descriptor, data, offset, data.length - offset);
      if (!written) throw Error('本地文件写入未完成');
      offset += written;
    }
    fsyncSync(descriptor);
  } finally {
    closeSync(descriptor);
  }
  // Windows 上扫描程序可能短暂占用刚关闭的文件。只重试原子替换，始终保留原文件直到替换成功。
  for (let attempt = 0; ; attempt++) {
    try {
      renameSync(temporaryPath, filePath);
      return;
    } catch (error) {
      if (
        process.platform !== 'win32' ||
        attempt >= 5 ||
        !['EPERM', 'EBUSY', 'EACCES'].includes((error as NodeJS.ErrnoException).code ?? '')
      )
        throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5 * 2 ** attempt);
    }
  }
}

/** Log appending: Write to memory in lines, then fsync; the process must not interrupt to avoid damaging previous records. */
export function appendLineDurable(filePath: string, line: string): void {
  mkdirSync(path.dirname(filePath), { recursive: true });
  const descriptor = openSync(filePath, 'a');
  try {
    writeSync(descriptor, Buffer.from(line.endsWith('\n') ? line : `${line}\n`, 'utf8'));
    fsyncSync(descriptor);
  } finally {
    closeSync(descriptor);
  }
}

/**
 * Old Layout Remains: Pressay's own files not included in this list, located in the root directory
 * A copy of the text that bypasses the retention period, deleted once when the writer starts; also clears any residual temporary files from the writer's own file.
 * `prodlog/` is a disabled local diagnostic: The entry for deletion is no longer present in the settings, and deletion can only be performed by the startup cleanup.
 * The root directory history.jsonl lacks account ownership, preserved in place.
 */
const LEGACY_ROOT_ENTRIES = [
  'dictionary.json',
  'settings.json',
  'window-bounds.json',
  'logs',
  'prodlog',
] as const;

export function sweepLegacyRootFiles(root: string = app.getPath('userData')): void {
  for (const name of LEGACY_ROOT_ENTRIES) {
    rmSync(path.join(root, name), { recursive: true, force: true });
  }
  sweepTemporaryFiles(root);
  // Residual temporary files (`.draft.json.tmp`, etc.) under the account directory are copies of the text that bypass the retention period.
  // The desktop main process is the only writer to all files, so the startup cleanup extends to each account directory.
  const accountsRoot = path.join(root, LOCAL_DIRECTORY.accounts);
  let owners: string[];
  try {
    owners = readdirSync(accountsRoot);
  } catch {
    return;
  }
  for (const owner of owners) sweepTemporaryFiles(path.join(accountsRoot, owner));
}

/** Delete the remaining temporary files written by the writer in one directory (`.<name>.tmp`); if the directory cannot be read, skip it. */
function sweepTemporaryFiles(directory: string): void {
  let entries: string[];
  try {
    entries = readdirSync(directory);
  } catch {
    return;
  }
  for (const name of entries) {
    if (/^\..+\.tmp$/u.test(name)) rmSync(path.join(directory, name), { force: true });
  }
}

/** Absolute path to device-level files: Only names registered in the contract are recognized. */
export function deviceFilePath(name: (typeof LOCAL_FILE)['auth' | 'device']): string {
  return path.join(app.getPath('userData'), name);
}

/**
 * Account directory binding.
 *
 * Only authStore calls `bind`, `unbind`, or `deleteOwner`. The signed-in account determines who owns the data
 * The only fact source is the binding, which is a direct consequence of it. The store subscribes to `changed`, clears the cache, and re-broadcasts to the outside.
 */
class LocalDataScope extends EventEmitter<{ changed: [ownerId: string | null] }> {
  private ownerId: string | null = null;

  get currentOwnerId(): string | null {
    return this.ownerId;
  }

  /** Current account directory; null if not logged in. */
  get directory(): string | null {
    return this.ownerId === null ? null : this.directoryFor(this.ownerId);
  }

  directoryFor(ownerId: string): string {
    // Directory names should be percent-encoded (conform to `accountDirectoryName`), with all three ends being the same; this also prevents path traversal.
    return path.join(
      app.getPath('userData'),
      LOCAL_DIRECTORY.accounts,
      accountDirectoryName(ownerId),
    );
  }

  /** Only used for cleaning up the local account directory when it expires; no accounts are bound, and no business data is loaded. */
  directories(): string[] {
    const root = path.join(app.getPath('userData'), LOCAL_DIRECTORY.accounts);
    try {
      return readdirSync(root, { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry) => path.join(root, entry.name));
    } catch {
      return [];
    }
  }

  /** Path to a file in the current account directory; null if not logged in. */
  accountFilePath(name: (typeof LOCAL_FILE)[keyof typeof LOCAL_FILE]): string | null {
    const directory = this.directory;
    return directory === null ? null : path.join(directory, name);
  }

  bind(ownerId: string): void {
    if (this.ownerId === ownerId) return;
    this.ownerId = ownerId;
    // Progressive advancement and re-broadcasting: The guard obtained by subscribers in "changed" must already belong to the new generation.
    ownerEpoch.bind(ownerId);
    this.emit('changed', ownerId);
  }

  unbind(): void {
    if (this.ownerId === null) return;
    this.ownerId = null;
    ownerEpoch.bind(null);
    this.emit('changed', null);
  }

  private get deletionDirectory(): string {
    return path.join(app.getPath('userData'), LOCAL_DIRECTORY.accountDeletions);
  }

  listPendingDeletions(): string[] {
    try {
      return readdirSync(this.deletionDirectory, { withFileTypes: true })
        .filter((entry) => entry.isFile() && !entry.name.startsWith('.'))
        .flatMap((entry) => {
          try {
            const ownerId = decodeURIComponent(entry.name);
            return accountDirectoryName(ownerId) === entry.name ? [ownerId] : [];
          } catch {
            return [];
          }
        });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw error;
    }
  }

  markPendingDeletion(ownerId: string): void {
    writeBytesAtomic(path.join(this.deletionDirectory, accountDirectoryName(ownerId)), '{}', 0o600);
  }

  deleteOwner(ownerId: string): void {
    if (this.ownerId === ownerId) throw new Error('当前账户仍在使用');
    rmSync(this.directoryFor(ownerId), { recursive: true, force: true });
    rmSync(path.join(this.deletionDirectory, accountDirectoryName(ownerId)), { force: true });
  }
}

export const localData = new LocalDataScope();
