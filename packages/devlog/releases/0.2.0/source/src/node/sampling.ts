import type { DevlogRecord, DevlogWriter } from '../index.js';

export type TraceSamplingStats = {
  buffered: number;
  dropped: number;
  promotedTraces: number;
  sampledTraces: number;
};

export type TraceConsistentDevlogWriter = {
  clear: () => void;
  flush: () => void;
  getStats: () => TraceSamplingStats;
  writer: DevlogWriter;
};

export function createTraceConsistentDevlogWriter(
  destination: DevlogWriter,
  options: {
    maxBufferedEvents?: number;
    samplingRate: number;
  }
): TraceConsistentDevlogWriter {
  const samplingRate = Math.min(Math.max(options.samplingRate, 0), 1);
  const maxBufferedEvents = Math.max(
    1,
    Math.floor(options.maxBufferedEvents ?? 1000)
  );
  const traces = new Map<
    string,
    { buffered: DevlogRecord[]; sampled: boolean }
  >();
  let buffered = 0;
  let dropped = 0;
  let promotedTraces = 0;
  let sampledTraces = 0;

  const writer: DevlogWriter = (record) => {
    const traceId = record.trace_id;
    if (!traceId || samplingRate >= 1) {
      writeSafely(destination, record);
      return;
    }

    let state = traces.get(traceId);
    if (!state) {
      const sampled = isTraceSampled(traceId, samplingRate);
      state = { buffered: [], sampled };
      traces.set(traceId, state);
      if (sampled) sampledTraces += 1;
    }

    if (state.sampled) {
      writeSafely(destination, record);
      if (isTerminalEvent(record)) traces.delete(traceId);
      return;
    }

    if (isPromotingLevel(record.level)) {
      promotedTraces += 1;
      state.sampled = true;
      for (const pending of state.buffered) writeSafely(destination, pending);
      buffered -= state.buffered.length;
      state.buffered = [];
      writeSafely(destination, record);
      if (isTerminalEvent(record)) traces.delete(traceId);
      return;
    }

    if (isTerminalEvent(record)) {
      dropped += state.buffered.length + 1;
      buffered -= state.buffered.length;
      traces.delete(traceId);
      return;
    }

    state.buffered.push(record);
    buffered += 1;
    while (buffered > maxBufferedEvents) evictOldestTrace();
  };

  function evictOldestTrace(): void {
    const oldest = traces.entries().next().value as
      | [string, { buffered: DevlogRecord[]; sampled: boolean }]
      | undefined;
    if (!oldest) return;
    const [traceId, state] = oldest;
    dropped += state.buffered.length;
    buffered -= state.buffered.length;
    traces.delete(traceId);
  }

  return {
    clear() {
      traces.clear();
      buffered = 0;
    },
    flush() {
      for (const state of traces.values()) {
        dropped += state.buffered.length;
      }
      traces.clear();
      buffered = 0;
    },
    getStats: () => ({ buffered, dropped, promotedTraces, sampledTraces }),
    writer,
  };
}

function isTraceSampled(traceId: string, samplingRate: number): boolean {
  if (samplingRate <= 0) return false;
  let hash = 2166136261;
  for (const character of traceId) {
    hash ^= character.charCodeAt(0);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0) / 0x1_0000_0000 < samplingRate;
}

function isPromotingLevel(level: DevlogRecord['level']): boolean {
  return level === 'warn' || level === 'error' || level === 'fatal';
}

function isTerminalEvent(record: DevlogRecord): boolean {
  return /\.(completed|failed|cancelled|canceled|aborted|rejected)$/.test(
    record['event.name']
  );
}

function writeSafely(writer: DevlogWriter, record: DevlogRecord): void {
  try {
    const result = writer(record);
    if (result && typeof result.catch === 'function') {
      void result.catch(() => undefined);
    }
  } catch {
    // Sampling and diagnostics must never affect product behavior.
  }
}
