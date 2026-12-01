import {
  decodeDevlogRecord,
  isDevlogRecord,
  sanitizeDevlogRecord,
  type DevlogRecord,
  type DevlogWriter,
} from '../index.js';
import {
  DEFAULT_NDJSON_MAX_AGE_MS,
  DEFAULT_NDJSON_MAX_FILE_BYTES,
  DEFAULT_NDJSON_MAX_FILES,
  createBoundedNdjsonFileWriter,
} from '@deepflywheel/diagnostics/node';

import { resolveNodeDevlogDir } from './paths.js';

export const DEFAULT_NODE_DEVLOG_INGEST_MAX_BODY_BYTES = 1024 * 1024;
export const DEFAULT_NODE_DEVLOG_MAX_FILE_BYTES = DEFAULT_NDJSON_MAX_FILE_BYTES;
export const DEFAULT_NODE_DEVLOG_MAX_FILES = DEFAULT_NDJSON_MAX_FILES;
export const DEFAULT_NODE_DEVLOG_MAX_AGE_MS = DEFAULT_NDJSON_MAX_AGE_MS;

export type NodeDevlogWriterOptions = {
  dir?: string;
  fileName: string;
  enabled?: boolean;
  maxAgeMs?: number;
  maxFileBytes?: number;
  maxFiles?: number;
};

export type NodeDevlogIngestHeaders = Record<
  string,
  string | readonly string[] | undefined
>;

export type NodeDevlogIngestRequest = {
  body: string;
  headers?: NodeDevlogIngestHeaders;
  method: string;
};

export type NodeDevlogIngestOptions = NodeDevlogWriterOptions & {
  allowedRuntimePrefix?: string;
  maxBodyBytes?: number;
  requiredAttribute?: {
    key: string;
    value: string;
  };
  token?: string;
  tokenHeaderName?: string;
};

export type NodeDevlogIngestResult =
  | {
      accepted: number;
      ok: true;
      status: 202;
    }
  | {
      accepted?: number;
      error: string;
      ok: false;
      status: 400 | 401 | 405 | 413;
    };

/** Dev 信任域的 strict decode + canonical rebuild 钩子；坏记录整条拒绝。 */
function sanitizeForSink(record: unknown): DevlogRecord | null {
  if (!isDevlogRecord(record)) return null;
  const safeRecord = sanitizeDevlogRecord(record);
  return isDevlogRecord(safeRecord) ? safeRecord : null;
}

export function createNodeDevlogWriter(
  options: NodeDevlogWriterOptions
): DevlogWriter {
  const enabled = options.enabled ?? true;
  const sink = createBoundedNdjsonFileWriter({
    dir: resolveNodeDevlogDir(options.dir ?? 'dev-logs'),
    fileName: options.fileName,
    maxAgeMs: options.maxAgeMs,
    maxFileBytes: options.maxFileBytes,
    maxFiles: options.maxFiles,
    sanitize: sanitizeForSink,
  });

  return (record: DevlogRecord) => {
    if (!enabled) return;
    sink.write(record);
  };
}

export function ingestNodeDevlogRequest(
  request: NodeDevlogIngestRequest,
  options: NodeDevlogIngestOptions
): NodeDevlogIngestResult {
  if (request.method !== 'POST') {
    return { ok: false, status: 405, error: 'method_not_allowed' };
  }

  if (!isAuthorizedNodeDevlogIngestRequest(request, options)) {
    return { ok: false, status: 401, error: 'unauthorized' };
  }

  const maxBodyBytes =
    options.maxBodyBytes ?? DEFAULT_NODE_DEVLOG_INGEST_MAX_BODY_BYTES;
  if (Buffer.byteLength(request.body, 'utf8') > maxBodyBytes) {
    return { ok: false, status: 413, error: 'payload_too_large' };
  }

  const records = parseNodeDevlogRecords(request.body, options);
  if (!records.ok) {
    return records;
  }

  if (records.records.length === 0) {
    return { ok: true, status: 202, accepted: 0 };
  }

  const writer = createNodeDevlogWriter(options);
  for (const record of records.records) {
    writer(record);
  }

  return { ok: true, status: 202, accepted: records.records.length };
}

function isAuthorizedNodeDevlogIngestRequest(
  request: NodeDevlogIngestRequest,
  options: NodeDevlogIngestOptions
): boolean {
  if (!options.token) return false;

  return (
    getNodeDevlogIngestHeader(
      request.headers,
      options.tokenHeaderName ?? 'x-deepflywheel-devlog-token'
    ) === options.token
  );
}

function getNodeDevlogIngestHeader(
  headers: NodeDevlogIngestHeaders | undefined,
  name: string
): string | undefined {
  const normalizedName = name.toLowerCase();
  for (const [key, value] of Object.entries(headers ?? {})) {
    if (key.toLowerCase() !== normalizedName) {
      continue;
    }
    if (typeof value === 'string') {
      return value;
    }
    return value?.[0];
  }
  return undefined;
}

function parseNodeDevlogRecords(
  body: string,
  options: NodeDevlogIngestOptions
):
  | { ok: true; records: DevlogRecord[] }
  | { ok: false; status: 400; error: string } {
  const lines = body
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
  const records: DevlogRecord[] = [];

  for (const line of lines) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      return { ok: false, status: 400, error: 'invalid_ndjson' };
    }

    const decoded = decodeDevlogRecord(parsed);
    if (!decoded.ok || !isAllowedNodeDevlogRecord(decoded.record, options)) {
      return { ok: false, status: 400, error: 'invalid_devlog_event' };
    }
    const rebuilt = sanitizeDevlogRecord(decoded.record);
    if (!isDevlogRecord(rebuilt)) {
      return { ok: false, status: 400, error: 'invalid_devlog_event' };
    }
    records.push(rebuilt);
  }

  return { ok: true, records };
}

function isAllowedNodeDevlogRecord(
  record: DevlogRecord,
  options: NodeDevlogIngestOptions
): boolean {
  if (
    options.requiredAttribute &&
    record.attributes?.[options.requiredAttribute.key] !==
      options.requiredAttribute.value
  ) {
    return false;
  }
  if (
    options.allowedRuntimePrefix &&
    !record.runtime.startsWith(options.allowedRuntimePrefix)
  ) {
    return false;
  }
  return true;
}
