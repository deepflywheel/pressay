import path from 'node:path';
import {
  DEVLOG_LEVEL_ORDER,
  createDevlogRecord,
  isDevlogRecord,
  sanitizeDevlogRecord,
  type DevlogAttributes,
  type DevlogEvent,
  type DevlogLevel,
  type DevlogRecord,
  type DevlogRuntime,
  type DevlogTraceContext,
  type DevlogWriter,
} from '../index.js';
import { resolveNodeDevlogDir } from './paths.js';
import {
  createTraceConsistentDevlogWriter,
  type TraceSamplingStats,
} from './sampling.js';
import {
  DEFAULT_NODE_DEVLOG_MAX_AGE_MS,
  DEFAULT_NODE_DEVLOG_MAX_FILE_BYTES,
  DEFAULT_NODE_DEVLOG_MAX_FILES,
  createNodeDevlogWriter,
} from './writer.js';

export type DevlogEnvironment = Record<string, string | undefined>;

export type NodeDevlogLoggerOptions = {
  appName: 'desktop' | 'server';
  runtime: DevlogRuntime;
  serviceName: string;
  serviceVersion?: string;
  defaultAttributes?: DevlogAttributes;
  env?: DevlogEnvironment;
};

export type ResolvedNodeDevlogConfig = {
  enabled: boolean;
  level: DevlogLevel | 'silent';
  dir: string;
  console: boolean;
  filePath: string;
  maxAgeMs: number;
  maxBufferedEvents: number;
  maxFileBytes: number;
  maxFiles: number;
  samplingRate: number;
};

export type NodeDevlogLogger = {
  readonly appName: NodeDevlogLoggerOptions['appName'];
  readonly runtime: DevlogRuntime;
  readonly serviceName: string;
  readonly serviceVersion: string;
  readonly config: ResolvedNodeDevlogConfig;
  emit: (event: DevlogEvent) => DevlogRecord | null;
  trace: NodeDevlogEmit;
  debug: NodeDevlogEmit;
  info: NodeDevlogEmit;
  warn: NodeDevlogEmit;
  error: NodeDevlogEmit;
  fatal: NodeDevlogEmit;
  write: (record: DevlogRecord) => void;
  flush: () => Promise<void>;
  getSamplingStats: () => TraceSamplingStats;
};

type NodeDevlogEmit = (
  eventName: string,
  message: string,
  attributes?: DevlogAttributes,
  trace?: DevlogTraceContext | null
) => DevlogRecord | null;

export function resolveNodeDevlogConfig(
  options: NodeDevlogLoggerOptions
): ResolvedNodeDevlogConfig {
  const env = options.env ?? process.env;
  const nodeEnv = env.NODE_ENV ?? process.env.NODE_ENV;
  const enabled = parseBoolean(env.DEV_LOG_ENABLED, nodeEnv !== 'production');
  const consoleEnabled = parseBoolean(env.DEV_LOG_CONSOLE, false);
  const dir = resolveNodeDevlogDir(env.DEV_LOG_DIR);
  return {
    enabled,
    level: resolveLogLevel(env.DEV_LOG_LEVEL),
    dir,
    console: consoleEnabled,
    filePath: path.join(dir, `${options.appName}.ndjson`),
    maxAgeMs: resolvePositiveInteger(
      env.DEV_LOG_MAX_AGE_DAYS,
      DEFAULT_NODE_DEVLOG_MAX_AGE_MS / (24 * 60 * 60 * 1000)
    ) *
      24 *
      60 *
      60 *
      1000,
    maxBufferedEvents: resolvePositiveInteger(
      env.DEV_LOG_SAMPLING_BUFFER_LIMIT,
      1000
    ),
    maxFileBytes: resolvePositiveInteger(
      env.DEV_LOG_MAX_FILE_BYTES,
      DEFAULT_NODE_DEVLOG_MAX_FILE_BYTES
    ),
    maxFiles: resolvePositiveInteger(
      env.DEV_LOG_MAX_FILES,
      DEFAULT_NODE_DEVLOG_MAX_FILES
    ),
    samplingRate: resolveSamplingRate(
      env.DEV_LOG_SAMPLING_RATE,
      nodeEnv === 'production' ? 0.1 : 1
    ),
  };
}

export function createNodeDevlogLogger(
  options: NodeDevlogLoggerOptions
): NodeDevlogLogger {
  const config = resolveNodeDevlogConfig(options);
  const serviceVersion = options.serviceVersion ?? 'unknown';
  const fileWriter = createNodeDevlogWriter({
    dir: config.dir,
    enabled: config.enabled,
    fileName: `${options.appName}.ndjson`,
    maxAgeMs: config.maxAgeMs,
    maxFileBytes: config.maxFileBytes,
    maxFiles: config.maxFiles,
  });
  const destination: DevlogWriter = (record) => {
    if (config.enabled) fileWriter(record);
    if (config.console) writeConsole(record);
  };
  const sampler = createTraceConsistentDevlogWriter(destination, {
    maxBufferedEvents: config.maxBufferedEvents,
    samplingRate: config.samplingRate,
  });

  const write = (record: DevlogRecord): void => {
    if ((!config.enabled && !config.console) || !isDevlogRecord(record)) return;
    if (!passesLevel(record.level, config.level)) return;
    const safeRecord = sanitizeDevlogRecord(record);
    if (!isDevlogRecord(safeRecord)) return;
    sampler.writer(safeRecord);
  };
  const emit = (event: DevlogEvent): DevlogRecord | null => {
    if (!config.enabled && !config.console) return null;
    const level = event.level ?? 'info';
    if (!passesLevel(level, config.level)) return null;
    const record = createDevlogRecord(event, {
      runtime: options.runtime,
      serviceName: options.serviceName,
      serviceVersion,
      defaultAttributes: options.defaultAttributes,
    });
    write(record);
    return record;
  };
  const emitLevel =
    (level: DevlogLevel): NodeDevlogEmit =>
    (eventName, message, attributes, trace) =>
      emit({
        eventName,
        msg: message,
        level,
        attrs: attributes,
        traceContext: trace,
      });

  return {
    appName: options.appName,
    runtime: options.runtime,
    serviceName: options.serviceName,
    serviceVersion,
    config,
    emit,
    trace: emitLevel('trace'),
    debug: emitLevel('debug'),
    info: emitLevel('info'),
    warn: emitLevel('warn'),
    error: emitLevel('error'),
    fatal: emitLevel('fatal'),
    write,
    async flush() {
      sampler.flush();
    },
    getSamplingStats: sampler.getStats,
  };
}

function writeConsole(record: DevlogRecord): void {
  const payload = JSON.stringify(record);
  if (record.level === 'fatal' || record.level === 'error') {
    console.error(payload);
  } else if (record.level === 'warn') {
    console.warn(payload);
  } else {
    console.info(payload);
  }
}

function passesLevel(
  level: DevlogLevel,
  threshold: DevlogLevel | 'silent'
): boolean {
  return (
    threshold !== 'silent' &&
    DEVLOG_LEVEL_ORDER[level] >= DEVLOG_LEVEL_ORDER[threshold]
  );
}

function parseBoolean(
  value: string | undefined,
  defaultValue: boolean
): boolean {
  if (value == null) return defaultValue;
  const normalized = value.trim().toLowerCase();
  if (['1', 'true', 'yes'].includes(normalized)) return true;
  if (['0', 'false', 'no'].includes(normalized)) return false;
  return defaultValue;
}

function resolveLogLevel(value: string | undefined): DevlogLevel | 'silent' {
  const normalized = value?.trim().toLowerCase();
  if (
    normalized === 'trace' ||
    normalized === 'debug' ||
    normalized === 'info' ||
    normalized === 'warn' ||
    normalized === 'error' ||
    normalized === 'fatal' ||
    normalized === 'silent'
  ) {
    return normalized;
  }
  return 'info';
}

function resolveSamplingRate(
  value: string | undefined,
  defaultValue: number
): number {
  if (value == null) return defaultValue;
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return defaultValue;
  return Math.min(Math.max(parsed, 0), 1);
}

function resolvePositiveInteger(
  value: string | undefined,
  defaultValue: number
): number {
  if (value == null) return defaultValue;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0
    ? Math.floor(parsed)
    : defaultValue;
}
