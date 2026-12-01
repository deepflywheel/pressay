import { AsyncLocalStorage } from 'node:async_hooks';
import path from 'node:path';

import {
  createChildTraceContext,
  createRootTraceContext,
  extractTraceContext,
  formatTraceparent,
  type DevlogAttributes,
  type DevlogEvent,
  type DevlogTraceContext,
} from '@deepflywheel/devlog';
import {
  createNodeDevlogLogger,
  findDevlogProductRoot,
  resolveNodeDevlogDir,
} from '@deepflywheel/devlog/node';
import type { FastifyInstance, FastifyRequest } from 'fastify';

const moduleRoot = import.meta.dirname;
const artifactProductRoot = path.resolve(moduleRoot, '../../../../..');
const productCodeRoot =
  findDevlogProductRoot(moduleRoot) ??
  (moduleRoot === path.join(artifactProductRoot, 'artifacts/server/build/dist/platform')
    ? findDevlogProductRoot(artifactProductRoot)
    : null);

export function resolveServerDevlogDir(): string {
  const explicitDir = process.env.DEV_LOG_DIR;
  if (productCodeRoot && (!explicitDir || explicitDir === 'dev-logs')) {
    return path.resolve(productCodeRoot, 'artifacts/devlogs');
  }
  return resolveNodeDevlogDir(explicitDir);
}

/** The canonical Devlog for Pressay Server; production is disabled by default, and only a shared security model is accepted. */
const devlog = createNodeDevlogLogger({
  appName: 'server',
  runtime: 'server',
  serviceName: process.env.PRESSAY_SERVER_SERVICE_NAME ?? 'pressay-server',
  serviceVersion: '0.6.0',
  defaultAttributes: { 'pressay.app': 'server' },
  env: { ...process.env, DEV_LOG_DIR: resolveServerDevlogDir() },
});

const traceStorage = new AsyncLocalStorage<DevlogTraceContext>();
const requestTraces = new WeakMap<object, DevlogTraceContext>();

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

export interface ServerLogEvent {
  readonly eventName: string;
  readonly attrs?: DevlogAttributes;
  readonly error?: unknown;
  readonly traceContext?: DevlogTraceContext | null;
  readonly entityType?: string;
  readonly entityId?: string;
  readonly operationId?: string;
  readonly decision?: string;
  readonly decisionReason?: string;
  readonly durationMs?: number;
  readonly retryable?: boolean;
}

/** The event name is unique and message-oriented; free text, dynamic error messages, and sensitive fields are not logged. */
export function logServerEvent(level: LogLevel, event: ServerLogEvent): void {
  const { traceContext, ...safeEvent } = event;
  const activeTrace = traceContext ?? traceStorage.getStore();
  devlog.emit({
    ...safeEvent,
    msg: safeEvent.eventName,
    level,
    ...(activeTrace === undefined ? {} : { traceContext: activeTrace }),
  });
}

export function getCurrentServerTrace(): DevlogTraceContext | null {
  return traceStorage.getStore() ?? null;
}

export function getRequestTrace(request: FastifyRequest): DevlogTraceContext | null {
  return requestTraces.get(request) ?? null;
}

export function runWithServerTrace<TResult>(
  trace: DevlogTraceContext | null | undefined,
  operation: () => TResult,
): TResult {
  return trace ? traceStorage.run(trace, operation) : operation();
}

export async function flushServerDevlog(): Promise<void> {
  await devlog.flush();
}

/** Establish a W3C trace for each HTTP/WS handshake, and record stable boundary events for both input and output. */
export function installServerDevlog(app: FastifyInstance): void {
  // Callback-style hook + `run`: The context only covers the subsequent lifecycle of this request, unlike `enterWith`.
  // The next callback that leaks to the same underlying socket.
  app.addHook('onRequest', (request, reply, done) => {
    const incoming = extractTraceContext(
      request.headers as Record<string, string | string[] | undefined>,
    );
    const trace = incoming ? createChildTraceContext(incoming) : createRootTraceContext();
    requestTraces.set(request, trace);
    reply.header('traceparent', formatTraceparent(trace));
    if (trace.tracestate) reply.header('tracestate', trace.tracestate);
    traceStorage.run(trace, () => {
      emitHttpBoundary('http.request.received', 'info', request, undefined, trace);
      done();
    });
  });

  app.addHook('onResponse', async (request, reply) => {
    const trace = getRequestTrace(request);
    emitHttpBoundary(
      reply.statusCode >= 500 ? 'http.request.failed' : 'http.request.completed',
      reply.statusCode >= 500 ? 'error' : 'info',
      request,
      reply.statusCode,
      trace,
    );
  });

  app.addHook('onClose', async () => {
    await flushServerDevlog();
  });
}

function emitHttpBoundary(
  eventName: string,
  level: LogLevel,
  request: FastifyRequest,
  statusCode: number | undefined,
  trace: DevlogTraceContext | null,
): void {
  const event: DevlogEvent = {
    eventName,
    msg: eventName,
    level,
    traceContext: trace,
    http: {
      method: request.method,
      // No matching route found; no template path. Only the pathname is recorded. The query in the full URL may contain credentials such as tickets.
      route: request.routeOptions.url || (request.url.split('?', 1)[0] ?? request.url),
      ...(statusCode === undefined ? {} : { statusCode }),
    },
  };
  devlog.emit(event);
}
