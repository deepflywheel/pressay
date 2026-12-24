import { AsyncLocalStorage } from 'node:async_hooks';
import { channel } from 'node:diagnostics_channel';
import { errorMonitor, type EventEmitter } from 'node:events';
import type { ClientRequest, IncomingMessage } from 'node:http';
import type { Socket } from 'node:net';
import { performance } from 'node:perf_hooks';
import {
  SPEECH_ATTEMPT_SCHEMA,
  CLIENT_ASR_DIAGNOSTICS_SCHEMA,
  type ClientAsrDiagnostics,
} from '@pressay/contracts';

type Row = NonNullable<ClientAsrDiagnostics['speechTrace']>[number];
type Failure = NonNullable<Row['error']>;
type Kind = Row['kind'];
const elapsed = (start: number) =>
  Math.max(0, Math.min(2147483647, Math.round(performance.now() - start)));

function failure(error: unknown): Failure {
  const e = error as { name?: string; code?: string; cause?: { code?: string } };
  if (e?.name === 'TimeoutError') return 'timeout';
  if (e?.name === 'AbortError') return 'cancelled';
  const code = e?.cause?.code ?? e?.code;
  if (typeof code !== 'string') return 'unknown';
  if (/^(ERR_TLS_|ERR_SSL_|CERT_|UNABLE_TO_VERIFY_|DEPTH_ZERO_|SELF_SIGNED_)/u.test(code))
    return 'tls_error';
  // Never serialize untrusted error codes, messages or causes.
  const parsed = SPEECH_ATTEMPT_SCHEMA.shape.error.safeParse(code);
  return parsed.success ? (parsed.data ?? 'unknown') : 'unknown';
}

export class SpeechAttempt {
  readonly start = performance.now();
  readonly row: Row;
  ended = false;
  constructor(kind: Kind, origin: number, provider?: Row['provider']) {
    this.row = {
      kind,
      startMs: elapsed(origin),
      durationMs: 0,
      stage: 'start',
      ...(provider ? { provider } : {}),
    };
  }
  mark(values: Partial<Row>) {
    if (!this.ended) Object.assign(this.row, values);
  }
  ms() {
    return elapsed(this.start);
  }
  failed(error: unknown) {
    if (!this.row.error || this.row.error === 'unknown') this.mark({ error: failure(error) });
  }
  end(error?: Failure) {
    if (this.ended) return;
    const reason =
      error &&
      (this.row.error === 'unknown' || (this.row.error === 'cancelled' && error === 'timeout'))
        ? error
        : (this.row.error ?? error);
    this.mark({
      durationMs: this.ms(),
      ...(reason ? { error: reason } : { stage: 'done' as const }),
    });
    this.ended = true;
  }
  run<T>(fn: () => T): T {
    return attemptContext.run(this, fn);
  }
}

const attemptContext = new AsyncLocalStorage<SpeechAttempt>();
const scope = new AsyncLocalStorage<{ runId: string; kind: Kind }>();
let active: { id: string; origin: number; attempts: SpeechAttempt[] } | undefined;
export function beginSpeechTrace(id: string) {
  active = { id, origin: performance.now(), attempts: [] };
}
export function startAttempt(id: string, kind: Kind, provider?: Row['provider']) {
  if (!active || active.id !== id) return;
  const attempt = new SpeechAttempt(kind, active.origin, provider);
  if (kind === 'file_grant') latestAttempt(id, 'file_prepare')?.end();
  const list = active.attempts;
  if (list.length === 16) {
    list.splice(1, 1);
    list[0]!.row.truncated = true;
  }
  list.push(attempt);
  return attempt;
}
export function latestAttempt(id: string, kind: Kind) {
  return active?.id === id ? active.attempts.findLast((a) => a.row.kind === kind) : undefined;
}
export function freezeSpeechTrace(id: string): ClientAsrDiagnostics {
  if (active?.id !== id) return {};
  const { attempts } = active;
  active = undefined;
  const rows = attempts.map((a) => {
    if (!a.ended) a.end('cancelled');
    return { ...a.row };
  });
  if (!rows.length) return {};
  const parsed = CLIENT_ASR_DIAGNOSTICS_SCHEMA.safeParse({ speechTrace: rows });
  return parsed.success ? parsed.data : {};
}

export function withTicketTrace<T>(runId: string | null, kind: Kind, fn: () => T) {
  return runId ? scope.run({ runId, kind }, fn) : fn();
}

export async function traceRequest<T>(
  attempt: SpeechAttempt | undefined,
  fn: () => Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  if (!attempt) return fn();
  try {
    const result = await attempt.run(fn);
    attempt.end();
    return result;
  } catch (error) {
    attempt.failed(signal?.aborted ? signal.reason : error);
    attempt.end('unknown');
    throw error;
  }
}

export function ticketAttemptFactory() {
  // Capture the run once, before the hedge scheduler can switch async contexts.
  const current = scope.getStore();
  return () => current && startAttempt(current.runId, current.kind);
}

// Observe only the sockets belonging to these operations. No probe traffic, URL parsing,
// replacement agents or changes to the transport's error handling.
const requests = new WeakMap<object, SpeechAttempt>();
const usedConnections = new WeakSet<Socket>();
function observe<T>(name: string, handler: (msg: T) => void) {
  channel(name).subscribe((message) => {
    try {
      handler(message as T);
    } catch {
      /* Observability must not affect delivery. */
    }
  });
}
observe<{ socket: Socket }>('net.client.socket', ({ socket }) => {
  const a = attemptContext.getStore();
  if (!a || a.ended) return;
  a.mark({ socketMs: a.ms(), stage: 'dns' });
  socket.once('lookup', (error) => {
    if (error) {
      a.failed(error);
      return;
    }
    a.mark({ lookupMs: a.ms(), stage: 'tcp' });
  });
  socket.once('connect', () => a.mark({ connectMs: a.ms(), stage: 'tls' }));
  socket.once('secureConnect', () =>
    a.mark({ secureMs: a.ms(), stage: a.row.kind === 'realtime' ? 'upgrade' : 'send' }),
  );
  (socket as EventEmitter).once(errorMonitor, (error: unknown) => {
    if (a.row.readyMs === undefined && a.row.headersMs === undefined) a.failed(error);
  });
});
observe<{ request: ClientRequest }>('http.client.request.created', ({ request }) => {
  const a = attemptContext.getStore();
  if (!a || a.ended || a.row.kind !== 'realtime') return;
  request.once('finish', () => a.mark({ sentMs: a.ms(), stage: 'upgrade' }));
  request.once('upgrade', (res: IncomingMessage) =>
    a.mark({ headersMs: a.ms(), status: res.statusCode, stage: 'ready' }),
  );
  request.once('response', (res: IncomingMessage) =>
    a.mark({ headersMs: a.ms(), status: res.statusCode, error: 'http_error' }),
  );
  (request as EventEmitter).once(errorMonitor, (error: unknown) => a.failed(error));
});
observe<{ request: object }>('undici:request:create', ({ request }) => {
  const a = attemptContext.getStore();
  if (a && !a.ended && a.row.kind !== 'realtime') requests.set(request, a);
});
observe<{ request: object; socket: Socket }>('undici:client:sendHeaders', ({ request, socket }) => {
  const reused = usedConnections.has(socket);
  usedConnections.add(socket);
  const a = requests.get(request);
  if (!a) return;
  a.mark({
    sentMs: a.ms(),
    stage: 'response',
    ...(reused ? { reused: true } : {}),
  });
});
observe<{ request: object; response: { statusCode: number } }>(
  'undici:request:headers',
  ({ request, response }) => {
    const a = requests.get(request);
    if (a)
      a.mark({
        headersMs: a.ms(),
        stage: 'body',
        status: response.statusCode,
        ...(response.statusCode >= 400 ? { error: 'http_error' as const } : {}),
      });
  },
);
observe<{ request: object; error: unknown }>('undici:request:error', ({ request, error }) =>
  requests.get(request)?.failed(error),
);
