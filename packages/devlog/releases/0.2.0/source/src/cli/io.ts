import fs from 'node:fs';
import path from 'node:path';
import split2 from 'split2';
import {
  decodeDevlogRecord,
  sanitizeDevlogRecord,
  type DevlogRecord,
} from '../index.js';
import { resolveNodeDevlogDir } from '../node/index.js';

export type LoadedDevlogRecord = DevlogRecord & {
  __file: string;
};

export type DevlogReadDiagnostics = {
  accepted: number;
  invalidJson: number;
  invalidRecord: number;
  unsupportedSchema: number;
};

export type DevlogReadResult = {
  diagnostics: DevlogReadDiagnostics;
  entries: LoadedDevlogRecord[];
};

export type DevlogReadOptions = {
  dir?: string;
  predicate?: (record: DevlogRecord) => boolean;
  strict?: boolean;
};

export class DevlogReadError extends Error {
  constructor(readonly diagnostics: DevlogReadDiagnostics) {
    super(`Invalid devlog input: ${formatDevlogReadDiagnostics(diagnostics)}`);
    this.name = 'DevlogReadError';
  }
}

export function resolveDevlogDir(dir?: string): string {
  return resolveNodeDevlogDir(dir ?? process.env.DEV_LOG_DIR);
}

export function resolveDevlogFiles(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.ndjson'))
    .map((entry) => path.join(dir, entry.name))
    .sort();
}

export function parseDevlogLine(
  line: string,
  sourceFile: string
): LoadedDevlogRecord | null {
  const diagnostics = emptyDiagnostics();
  return parseDevlogLineWithDiagnostics(line, sourceFile, diagnostics);
}

export async function readDevlogDataset(
  options: DevlogReadOptions = {}
): Promise<DevlogReadResult> {
  const logDir = resolveDevlogDir(options.dir);
  const files = resolveDevlogFiles(logDir);
  const entries: LoadedDevlogRecord[] = [];
  const diagnostics = emptyDiagnostics();

  for (const file of files) {
    await new Promise<void>((resolve, reject) => {
      fs.createReadStream(file, { encoding: 'utf8' })
        .pipe(split2())
        .on('data', (line: string) => {
          const parsed = parseDevlogLineWithDiagnostics(
            line,
            file,
            diagnostics
          );
          if (parsed && (!options.predicate || options.predicate(parsed))) {
            entries.push(parsed);
          }
        })
        .on('error', reject)
        .on('end', resolve);
    });
  }

  entries.sort((left, right) => left.time.localeCompare(right.time));
  if (options.strict && hasReadErrors(diagnostics)) {
    throw new DevlogReadError(diagnostics);
  }
  return { diagnostics, entries };
}

export async function readDevlogEntries(
  dir?: string
): Promise<LoadedDevlogRecord[]> {
  return (
    await readDevlogDataset({
      ...(dir ? { dir } : {}),
    })
  ).entries;
}

export function formatDevlogReadDiagnostics(
  diagnostics: DevlogReadDiagnostics
): string {
  return [
    `accepted=${diagnostics.accepted}`,
    `invalid_json=${diagnostics.invalidJson}`,
    `invalid_record=${diagnostics.invalidRecord}`,
    `unsupported_schema=${diagnostics.unsupportedSchema}`,
  ].join(', ');
}

export function hasReadErrors(diagnostics: DevlogReadDiagnostics): boolean {
  return (
    diagnostics.invalidJson > 0 ||
    diagnostics.invalidRecord > 0 ||
    diagnostics.unsupportedSchema > 0
  );
}

function parseDevlogLineWithDiagnostics(
  line: string,
  sourceFile: string,
  diagnostics: DevlogReadDiagnostics
): LoadedDevlogRecord | null {
  const trimmed = line.trim();
  if (!trimmed) return null;

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed) as unknown;
  } catch {
    diagnostics.invalidJson += 1;
    return null;
  }

  const decoded = decodeDevlogRecord(parsed);
  if (!decoded.ok) {
    if (decoded.reason === 'unsupported_schema') {
      diagnostics.unsupportedSchema += 1;
    } else {
      diagnostics.invalidRecord += 1;
    }
    return null;
  }

  const safeRecord = sanitizeDevlogRecord(decoded.record);
  const safeDecoded = decodeDevlogRecord(safeRecord);
  if (!safeDecoded.ok) {
    diagnostics.invalidRecord += 1;
    return null;
  }
  diagnostics.accepted += 1;
  return {
    ...safeDecoded.record,
    __file: path.basename(sourceFile),
  };
}

function emptyDiagnostics(): DevlogReadDiagnostics {
  return {
    accepted: 0,
    invalidJson: 0,
    invalidRecord: 0,
    unsupportedSchema: 0,
  };
}
