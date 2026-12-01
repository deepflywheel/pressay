import type { LoadedDevlogRecord } from './io.js';

export type DevlogSummary = {
  total: number;
  traceIds: string[];
  rangeStart: string | null;
  rangeEnd: string | null;
  runtimes: Record<string, number>;
  services: Record<string, number>;
  levels: Record<string, number>;
};

export type TraceReport = {
  summary: DevlogSummary;
  lifecycle: string[];
  keyFailures: string[];
  retryChain: string[];
  finalState: string[];
};

export type DevlogReportSection = {
  title: string;
  lines: string[];
};

export function getDevlogAttribute(
  entry: LoadedDevlogRecord,
  key: string
): unknown {
  return entry.attributes?.[key];
}

export function getDevlogAttributeString(
  entry: LoadedDevlogRecord,
  key: string
): string | undefined {
  const value = getDevlogAttribute(entry, key);
  return typeof value === 'string' ? value : undefined;
}

export function getDevlogAttributeNumber(
  entry: LoadedDevlogRecord,
  key: string
): number | undefined {
  const value = getDevlogAttribute(entry, key);
  return typeof value === 'number' && Number.isFinite(value)
    ? value
    : undefined;
}

export function getDevlogAttributeBoolean(
  entry: LoadedDevlogRecord,
  key: string
): boolean | undefined {
  const value = getDevlogAttribute(entry, key);
  return typeof value === 'boolean' ? value : undefined;
}

export function filterEntriesByTrace(
  entries: LoadedDevlogRecord[],
  traceId: string
): LoadedDevlogRecord[] {
  return entries.filter((entry) => entry.trace_id === traceId);
}

export function filterEntriesByEntity(
  entries: LoadedDevlogRecord[],
  entityType: string,
  entityId: string
): LoadedDevlogRecord[] {
  return entries.filter(
    (entry) =>
      entry['entity.type'] === entityType && entry['entity.id'] === entityId
  );
}

export function buildSummary(entries: LoadedDevlogRecord[]): DevlogSummary {
  const summary: DevlogSummary = {
    total: entries.length,
    traceIds: [],
    rangeStart: entries[0]?.time ?? null,
    rangeEnd: entries.at(-1)?.time ?? null,
    runtimes: {},
    services: {},
    levels: {},
  };
  const traceIds = new Set<string>();
  for (const entry of entries) {
    if (entry.trace_id) traceIds.add(entry.trace_id);
    incrementCounter(summary.runtimes, entry.runtime);
    incrementCounter(summary.services, entry['service.name']);
    incrementCounter(summary.levels, entry.level);
  }
  summary.traceIds = [...traceIds];
  return summary;
}

export function buildTraceReport(entries: LoadedDevlogRecord[]): TraceReport {
  const lifecycle = entries.map(formatLifecycleLine);
  const keyFailures = entries
    .filter(
      (entry) =>
        entry.level === 'error' ||
        entry.level === 'fatal' ||
        entry['event.name'].endsWith('.failed') ||
        typeof entry['exception.type'] === 'string'
    )
    .map(formatLifecycleLine);
  const retryChain = entries
    .filter(
      (entry) =>
        entry.retryable === true ||
        entry.decision === 'retry' ||
        entry['event.name'].includes('.retry')
    )
    .map(formatLifecycleLine);
  const entityLastState = new Map<string, LoadedDevlogRecord>();
  const operationLastState = new Map<string, LoadedDevlogRecord>();
  for (const entry of entries) {
    const entity = formatEntity(entry);
    if (entity) entityLastState.set(entity, entry);
    if (entry['operation.id']) {
      operationLastState.set(entry['operation.id'], entry);
    }
  }
  const finalState: string[] = [];
  const lastEntry = entries.at(-1);
  if (lastEntry) {
    finalState.push(
      `- last_event=${lastEntry['event.name']} @ ${lastEntry.time}`
    );
  }
  entityLastState.forEach((entry, entity) => {
    finalState.push(`- entity ${entity} -> ${entry['event.name']}`);
  });
  operationLastState.forEach((entry, operation) => {
    finalState.push(`- operation ${operation} -> ${entry['event.name']}`);
  });
  return {
    summary: buildSummary(entries),
    lifecycle,
    keyFailures,
    retryChain,
    finalState,
  };
}

export function formatTraceReport(
  report: TraceReport,
  productSections: readonly DevlogReportSection[] = []
): string {
  const summaryLines = [
    `- total=${report.summary.total}`,
    `- trace_ids=${
      report.summary.traceIds.length > 0
        ? report.summary.traceIds.join(', ')
        : 'none'
    }`,
    `- range=${
      report.summary.rangeStart && report.summary.rangeEnd
        ? `${report.summary.rangeStart} -> ${report.summary.rangeEnd}`
        : 'none'
    }`,
    `- runtimes=${formatCounter(report.summary.runtimes)}`,
    `- services=${formatCounter(report.summary.services)}`,
    `- levels=${formatCounter(report.summary.levels)}`,
  ];
  return [
    formatSection('summary', summaryLines),
    ...productSections.map((section) =>
      formatSection(section.title, section.lines)
    ),
    formatSection('lifecycle', report.lifecycle),
    formatSection('key failures', report.keyFailures),
    formatSection('retry chain', report.retryChain),
    formatSection('final state', report.finalState),
  ].join('\n\n');
}

export function formatTraceTimeline(entries: LoadedDevlogRecord[]): string {
  const report = buildTraceReport(entries);
  return [
    formatSection('summary', [
      `- total=${report.summary.total}`,
      `- trace_ids=${
        report.summary.traceIds.length > 0
          ? report.summary.traceIds.join(', ')
          : 'none'
      }`,
      `- range=${
        report.summary.rangeStart && report.summary.rangeEnd
          ? `${report.summary.rangeStart} -> ${report.summary.rangeEnd}`
          : 'none'
      }`,
      `- runtimes=${formatCounter(report.summary.runtimes)}`,
      `- services=${formatCounter(report.summary.services)}`,
      `- levels=${formatCounter(report.summary.levels)}`,
    ]),
    formatSection('timeline', report.lifecycle),
  ].join('\n\n');
}

function formatLifecycleLine(entry: LoadedDevlogRecord): string {
  const parts = [
    entry.time,
    entry.runtime,
    entry['event.name'],
    `level=${entry.level}`,
    formatEntity(entry),
    entry['operation.id'] ? `op=${entry['operation.id']}` : null,
    formatDecision(entry),
  ].filter((value): value is string => Boolean(value));
  return `- ${parts.join(' | ')}`;
}

function formatEntity(entry: LoadedDevlogRecord): string | null {
  return entry['entity.type'] && entry['entity.id']
    ? `${entry['entity.type']}/${entry['entity.id']}`
    : null;
}

function formatDecision(entry: LoadedDevlogRecord): string | null {
  if (!entry.decision) return null;
  return entry['decision.reason']
    ? `decision=${entry.decision}(${entry['decision.reason']})`
    : `decision=${entry.decision}`;
}

function incrementCounter(
  counter: Record<string, number>,
  key: string | undefined
): void {
  if (key) counter[key] = (counter[key] ?? 0) + 1;
}

function formatCounter(counter: Record<string, number>): string {
  const items = Object.entries(counter)
    .sort((left, right) => right[1] - left[1])
    .map(([key, count]) => `${key}=${count}`);
  return items.length > 0 ? items.join(', ') : 'none';
}

function formatSection(title: string, lines: readonly string[]): string {
  return [`${title}:`, ...(lines.length > 0 ? lines : ['- none'])].join('\n');
}
