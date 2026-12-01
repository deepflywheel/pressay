import { createDevlogRecord } from './event.js';
import {
  DEVLOG_LEVEL_ORDER,
  type DevlogAttributes,
  type DevlogEvent,
  type DevlogLevel,
  type DevlogRecord,
  type DevlogRuntime,
  type DevlogWriter,
} from './schema.js';
import {
  createChildTraceContext,
  createRootTraceContext,
  type DevlogTraceContext,
} from './trace.js';

export type DevlogLoggerOptions = {
  serviceName: string;
  serviceVersion?: string;
  runtime: DevlogRuntime;
  enabled?: boolean;
  level?: DevlogLevel;
  console?: boolean;
  writer?: DevlogWriter;
  defaultAttributes?: DevlogAttributes;
};

export type DevlogLogger = {
  trace: DevlogEmit;
  debug: DevlogEmit;
  info: DevlogEmit;
  warn: DevlogEmit;
  error: DevlogEmit;
  fatal: DevlogEmit;
  emit: (event: DevlogEvent) => DevlogRecord | null;
  childTrace: (trace?: DevlogTraceContext | null) => DevlogTraceContext;
};

type DevlogEmit = (
  eventName: string,
  message: string,
  attributes?: DevlogAttributes,
  trace?: DevlogTraceContext | null
) => DevlogRecord | null;

export function createDevlogLogger(options: DevlogLoggerOptions): DevlogLogger {
  const minLevel = options.level ?? 'info';
  const enabled = options.enabled ?? true;

  const emit = (event: DevlogEvent): DevlogRecord | null => {
    const level = event.level ?? 'info';
    if (!enabled || DEVLOG_LEVEL_ORDER[level] < DEVLOG_LEVEL_ORDER[minLevel]) {
      return null;
    }

    const record = createDevlogRecord(event, {
      serviceName: options.serviceName,
      serviceVersion: options.serviceVersion,
      runtime: options.runtime,
      defaultAttributes: options.defaultAttributes,
    });

    try {
      const result = options.writer?.(record);
      if (result && typeof result.catch === 'function') {
        void result.catch(() => undefined);
      }
    } catch {
      // Devlog must never affect product behavior.
    }

    if (options.console) writeConsole(record);
    return record;
  };

  const emitLevel =
    (level: DevlogLevel): DevlogEmit =>
    (eventName, message, attributes, trace) =>
      emit({
        eventName,
        msg: message,
        level,
        attrs: attributes,
        traceContext: trace,
      });

  return {
    trace: emitLevel('trace'),
    debug: emitLevel('debug'),
    info: emitLevel('info'),
    warn: emitLevel('warn'),
    error: emitLevel('error'),
    fatal: emitLevel('fatal'),
    emit,
    childTrace: (trace) =>
      trace ? createChildTraceContext(trace) : createRootTraceContext(),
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
