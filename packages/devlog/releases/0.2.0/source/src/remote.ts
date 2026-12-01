import { sanitizeDevlogRecord } from './event.js';
import {
  decodeDevlogRecord,
  type DevlogRecord,
  type DevlogWriter,
} from './schema.js';

export const LOCAL_DEVLOG_BRIDGE_TOKEN_HEADER =
  'x-deepflywheel-devlog-token';

export type LocalDevlogBridgeFetch = (
  input: string,
  init?: {
    body?: string;
    headers?: Record<string, string>;
    keepalive?: boolean;
    method?: string;
  }
) => Promise<unknown>;

export type LocalDevlogBridgeWriterOptions = {
  batchSize?: number;
  enabled?: boolean;
  fetchImpl?: LocalDevlogBridgeFetch;
  flushDelayMs?: number;
  maxQueueSize?: number;
  maxRetries?: number;
  retryDelayMs?: number;
  token?: string;
  tokenHeaderName?: string;
  url?: string;
};

export type LocalDevlogBridgeWriterStats = {
  accepted: number;
  configurationRejected: number;
  dropped: number;
  rejected: number;
  retried: number;
  safetyRejected: number;
};

export type LocalDevlogBridgeWriter = {
  clear: () => void;
  flush: () => Promise<void>;
  getQueueSize: () => number;
  getStats: () => LocalDevlogBridgeWriterStats;
  writer: DevlogWriter;
};

type QueuedDevlogRecord = {
  attempts: number;
  record: DevlogRecord;
};

export function createCompositeDevlogWriter(
  ...writers: readonly DevlogWriter[]
): DevlogWriter {
  return (record) => {
    for (const writer of writers) {
      try {
        const result = writer(record);
        if (result && typeof result.catch === 'function') {
          void result.catch(() => undefined);
        }
      } catch {
        // Devlog 写入失败不得影响产品行为。
      }
    }
  };
}

export function createLocalDevlogBridgeWriter(
  options: LocalDevlogBridgeWriterOptions = {}
): LocalDevlogBridgeWriter {
  const batchSize = positiveInteger(options.batchSize, 25);
  const flushDelayMs = nonNegativeInteger(options.flushDelayMs, 250);
  const maxQueueSize = positiveInteger(options.maxQueueSize, 500);
  const maxRetries = nonNegativeInteger(options.maxRetries, 3);
  const retryDelayMs = nonNegativeInteger(options.retryDelayMs, 500);
  const enabled = options.enabled === true;
  const destination = normalizeLocalDevlogBridgeDestination(
    options.url,
    options.token
  );
  const tokenHeaderName = normalizeTokenHeaderName(options.tokenHeaderName);
  const configured = Boolean(
    enabled && destination && tokenHeaderName && options.fetchImpl
  );
  let queue: QueuedDevlogRecord[] = [];
  let flushTimer: ReturnType<typeof setTimeout> | null = null;
  let flushPromise: Promise<void> | null = null;
  let inFlight = false;
  const stats: LocalDevlogBridgeWriterStats = {
    accepted: 0,
    configurationRejected: enabled && !configured ? 1 : 0,
    dropped: 0,
    rejected: 0,
    retried: 0,
    safetyRejected: 0,
  };

  const clearFlushTimer = () => {
    if (!flushTimer) return;
    clearTimeout(flushTimer);
    flushTimer = null;
  };

  const scheduleFlush = (delayMs = flushDelayMs) => {
    if (!configured || flushTimer || inFlight) return;
    if (delayMs === 0) {
      void flush();
      return;
    }
    flushTimer = setTimeout(() => {
      flushTimer = null;
      void flush();
    }, delayMs);
  };

  const writer: DevlogWriter = (record) => {
    if (!configured) return;
    const decoded = decodeDevlogRecord(record);
    if (!decoded.ok) {
      stats.safetyRejected += 1;
      return;
    }
    const rebuilt = sanitizeDevlogRecord(decoded.record);
    const safe = decodeDevlogRecord(rebuilt);
    if (!safe.ok) {
      stats.safetyRejected += 1;
      return;
    }
    queue.push({ attempts: 0, record: safe.record });
    if (queue.length > maxQueueSize) {
      stats.dropped += queue.length - maxQueueSize;
      queue = queue.slice(-maxQueueSize);
    }
    if (queue.length >= batchSize) {
      clearFlushTimer();
      void flush();
      return;
    }
    scheduleFlush();
  };

  async function flush(): Promise<void> {
    if (!configured) return;
    if (flushPromise) {
      await flushPromise;
      return;
    }
    flushPromise = flushQueuedBatches().finally(() => {
      flushPromise = null;
    });
    await flushPromise;
  }

  async function flushQueuedBatches(): Promise<void> {
    const fetchImpl = options.fetchImpl;
    if (!configured || !destination || !tokenHeaderName || !fetchImpl) return;
    clearFlushTimer();
    while (queue.length > 0) {
      const batch = queue.splice(0, batchSize);
      inFlight = true;
      try {
        const response = await fetchImpl(destination.url, {
          body: `${batch
            .map(({ record }) => JSON.stringify(record))
            .join('\n')}\n`,
          headers: {
            'content-type': 'application/x-ndjson',
            ...(options.token
              ? { [tokenHeaderName]: options.token }
              : {}),
          },
          keepalive: true,
          method: 'POST',
        });
        if (!isSuccessfulResponse(response)) {
          stats.rejected += batch.length;
          throw new Error('local_devlog_bridge_rejected');
        }
        stats.accepted += batch.length;
      } catch {
        const retryable = batch
          .map((item) => ({ ...item, attempts: item.attempts + 1 }))
          .filter((item) => {
            if (item.attempts <= maxRetries) return true;
            stats.dropped += 1;
            return false;
          });
        stats.retried += retryable.length;
        queue = [...retryable, ...queue];
        if (queue.length > maxQueueSize) {
          stats.dropped += queue.length - maxQueueSize;
          queue = queue.slice(0, maxQueueSize);
        }
        break;
      } finally {
        inFlight = false;
      }
    }
    if (queue.length > 0) scheduleFlush(retryDelayMs);
  }

  return {
    clear: () => {
      clearFlushTimer();
      stats.dropped += queue.length;
      queue = [];
    },
    flush,
    getQueueSize: () => queue.length,
    getStats: () => ({ ...stats }),
    writer,
  };
}

/** @deprecated Use createLocalDevlogBridgeWriter. */
export const createRemoteDevlogWriter = createLocalDevlogBridgeWriter;
/** @deprecated Use LocalDevlogBridgeFetch. */
export type RemoteDevlogFetch = LocalDevlogBridgeFetch;
/** @deprecated Use LocalDevlogBridgeWriter. */
export type RemoteDevlogWriter = LocalDevlogBridgeWriter;
/** @deprecated Use LocalDevlogBridgeWriterOptions. */
export type RemoteDevlogWriterOptions = LocalDevlogBridgeWriterOptions;
/** @deprecated Use LocalDevlogBridgeWriterStats. */
export type RemoteDevlogWriterStats = LocalDevlogBridgeWriterStats;

function normalizeLocalDevlogBridgeDestination(
  value: string | undefined,
  token: string | undefined
): { url: string } | undefined {
  if (!value) return undefined;
  try {
    const url = new URL(value);
    if (
      (url.protocol !== 'http:' && url.protocol !== 'https:') ||
      url.username ||
      url.password ||
      url.search ||
      url.hash
    ) {
      return undefined;
    }
    const hostname = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
    const loopback =
      hostname === 'localhost' ||
      hostname === '::1' ||
      /^127(?:\.\d{1,3}){3}$/.test(hostname);
    const privateLan = isPrivateLanIpv4(hostname);
    if (!loopback && !privateLan) return undefined;
    if (privateLan && !token) return undefined;
    return { url: url.toString() };
  } catch {
    return undefined;
  }
}

function isPrivateLanIpv4(hostname: string): boolean {
  return (
    /^10(?:\.\d{1,3}){3}$/.test(hostname) ||
    /^192\.168(?:\.\d{1,3}){2}$/.test(hostname) ||
    /^172\.(?:1[6-9]|2\d|3[01])(?:\.\d{1,3}){2}$/.test(hostname)
  );
}

function normalizeTokenHeaderName(value: string | undefined): string | undefined {
  const header = (value ?? LOCAL_DEVLOG_BRIDGE_TOKEN_HEADER).toLowerCase();
  return /^x-[a-z0-9][a-z0-9-]{0,62}$/.test(header) ? header : undefined;
}

function isSuccessfulResponse(value: unknown): boolean {
  if (!value || typeof value !== 'object') return true;
  const response = value as { ok?: unknown; status?: unknown };
  if (response.ok === false) return false;
  if (typeof response.status === 'number') {
    return response.status >= 200 && response.status < 300;
  }
  return true;
}

function positiveInteger(value: number | undefined, fallback: number): number {
  return Number.isFinite(value) && (value ?? 0) > 0
    ? Math.floor(value as number)
    : fallback;
}

function nonNegativeInteger(
  value: number | undefined,
  fallback: number
): number {
  return Number.isFinite(value) && (value ?? -1) >= 0
    ? Math.floor(value as number)
    : fallback;
}
