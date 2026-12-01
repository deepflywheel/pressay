import fs from 'node:fs';
import path from 'node:path';

export const DEFAULT_NDJSON_MAX_FILE_BYTES = 10 * 1024 * 1024;
export const DEFAULT_NDJSON_MAX_FILES = 5;
export const DEFAULT_NDJSON_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
export const DEFAULT_DIAGNOSTICS_DIR_MODE = 0o700;
export const DEFAULT_DIAGNOSTICS_FILE_MODE = 0o600;
/** 长驻进程里保留期照样生效：写入按该节流间隔重跑一次过期清理。 */
export const DEFAULT_NDJSON_PRUNE_INTERVAL_MS = 60 * 60 * 1000;

export type BoundedNdjsonFileWriterOptions = {
  /** 绝对目录；Dev 与 Prod 的目录选择分别归 devlog-node 与 prodlog-electron。 */
  dir: string;
  fileName: string;
  maxAgeMs?: number;
  maxFileBytes?: number;
  maxFiles?: number;
  dirMode?: number;
  fileMode?: number;
  pruneIntervalMs?: number;
  /** strict decode + canonical rebuild 钩子；返回 null 表示整条拒绝。 */
  sanitize: (record: unknown) => object | null;
};

export type BoundedNdjsonFileWriter = {
  write: (record: unknown) => void;
  pruneNow: () => void;
  readonly filePath: string;
};

export function createBoundedNdjsonFileWriter(
  options: BoundedNdjsonFileWriterOptions
): BoundedNdjsonFileWriter {
  const dir = path.resolve(options.dir);
  const filePath = path.join(dir, options.fileName);
  const maxAgeMs = positiveInteger(options.maxAgeMs, DEFAULT_NDJSON_MAX_AGE_MS);
  const maxFileBytes = positiveInteger(
    options.maxFileBytes,
    DEFAULT_NDJSON_MAX_FILE_BYTES
  );
  const maxFiles = positiveInteger(options.maxFiles, DEFAULT_NDJSON_MAX_FILES);
  const dirMode = options.dirMode ?? DEFAULT_DIAGNOSTICS_DIR_MODE;
  const fileMode = options.fileMode ?? DEFAULT_DIAGNOSTICS_FILE_MODE;
  const pruneIntervalMs = positiveInteger(
    options.pruneIntervalMs,
    DEFAULT_NDJSON_PRUNE_INTERVAL_MS
  );
  let lastPruneAt = 0;

  const pruneNow = (): void => {
    lastPruneAt = Date.now();
    pruneDirectoryFiles(dir, {
      maxAgeMs,
      filter: (name) => isNdjsonFamilyFile(name, options.fileName),
    });
  };
  pruneNow();

  const write = (record: unknown): void => {
    try {
      const safeRecord = options.sanitize(record);
      if (!safeRecord) return;
      const line = `${JSON.stringify(safeRecord)}\n`;
      fs.mkdirSync(dir, { recursive: true, mode: dirMode });
      rotateNdjsonFileIfNeeded(
        filePath,
        options.fileName,
        Buffer.byteLength(line, 'utf8'),
        maxFileBytes,
        maxFiles
      );
      fs.appendFileSync(filePath, line, { encoding: 'utf8', mode: fileMode });
      if (Date.now() - lastPruneAt >= pruneIntervalMs) pruneNow();
    } catch {
      // 诊断写入永远不得影响产品行为。
    }
  };

  return { write, pruneNow, filePath };
}

export type PruneDirectoryOptions = {
  maxAgeMs?: number;
  /** 超过份数时删最旧；不设则只按时间清理。 */
  maxFiles?: number;
  filter?: (fileName: string) => boolean;
};

/** 通用目录清理：Support Log、DevLog 与 crash dump 的保留都走同一机制。 */
export function pruneDirectoryFiles(
  dir: string,
  options: PruneDirectoryOptions
): void {
  try {
    if (!fs.existsSync(dir)) return;
    const filter = options.filter ?? (() => true);
    const entries = fs
      .readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isFile() && filter(entry.name))
      .map((entry) => {
        const target = path.join(dir, entry.name);
        return { target, mtimeMs: fs.statSync(target).mtimeMs };
      })
      .sort((a, b) => b.mtimeMs - a.mtimeMs);

    const cutoff =
      options.maxAgeMs !== undefined ? Date.now() - options.maxAgeMs : null;
    entries.forEach((entry, index) => {
      const expired = cutoff !== null && entry.mtimeMs < cutoff;
      const overflow =
        options.maxFiles !== undefined && index >= options.maxFiles;
      if (expired || overflow) fs.rmSync(entry.target, { force: true });
    });
  } catch {
    // 诊断清理永远不得影响产品行为。
  }
}

function rotateNdjsonFileIfNeeded(
  filePath: string,
  fileName: string,
  nextBytes: number,
  maxFileBytes: number,
  maxFiles: number
): void {
  const currentBytes = fs.existsSync(filePath) ? fs.statSync(filePath).size : 0;
  if (currentBytes === 0 || currentBytes + nextBytes <= maxFileBytes) return;

  if (maxFiles <= 1) {
    fs.rmSync(filePath, { force: true });
    return;
  }

  for (let index = maxFiles - 1; index >= 1; index -= 1) {
    const target = rotatedNdjsonPath(filePath, fileName, index);
    const source =
      index === 1 ? filePath : rotatedNdjsonPath(filePath, fileName, index - 1);
    if (!fs.existsSync(source)) continue;
    fs.rmSync(target, { force: true });
    fs.renameSync(source, target);
  }
}

export function isNdjsonFamilyFile(
  candidate: string,
  fileName: string
): boolean {
  const extension = path.extname(fileName);
  const base = path.basename(fileName, extension);
  return (
    candidate === fileName ||
    new RegExp(`^${escapeRegExp(base)}\\.\\d+${escapeRegExp(extension)}$`).test(
      candidate
    )
  );
}

function rotatedNdjsonPath(
  filePath: string,
  fileName: string,
  index: number
): string {
  const extension = path.extname(fileName);
  const base = path.basename(fileName, extension);
  return path.join(path.dirname(filePath), `${base}.${index}${extension}`);
}

function positiveInteger(value: number | undefined, fallback: number): number {
  return Number.isFinite(value) && (value ?? 0) > 0
    ? Math.floor(value as number)
    : fallback;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
