import { subscribe, unsubscribe } from 'node:diagnostics_channel';
import type { ClientRequest, IncomingMessage } from 'node:http';
import type { ClientHttp2Stream, OutgoingHttpHeaders, IncomingHttpHeaders } from 'node:http2';

export interface HttpAttempt {
  readonly startedAt: string;
  status: number | null;
  succeeded: boolean;
  elapsedMs: number | null;
}

/** Only observe the actual HTTP, without replacing the SDK, retrying, or using providers; do not read or save credentials or response bodies. */
export function observeHttp(
  matches: (host: string, requestPath: string) => boolean = (host, requestPath) =>
    /^bedrock-runtime(?:-fips)?\.us-[a-z]+-\d\.amazonaws\.com(?::443)?$/u.test(host) &&
    /\/converse$/u.test(requestPath),
  onEvent: (event: Record<string, unknown>) => void = () => {},
): { attempts: HttpAttempt[]; stop(): void } {
  const attempts: HttpAttempt[] = [];
  const cleanups: Array<() => void> = [];
  const begin = () => {
    const index = attempts.length;
    const started = performance.now();
    const row: HttpAttempt = {
      startedAt: new Date().toISOString(),
      status: null,
      succeeded: false,
      elapsedMs: null,
    };
    attempts.push(row);
    onEvent({ type: 'http_started', attempt: index, ...row });
    const finish = () => {
      if (row.elapsedMs !== null) return;
      row.elapsedMs = performance.now() - started;
      onEvent({ type: 'http_finished', attempt: index, ...row });
    };
    return { row, finish };
  };
  const listener = (message: unknown) => {
    const { request } = message as { request: ClientRequest };
    if (!matches(String(request.getHeader('host')), request.path)) return;
    const { row, finish } = begin();
    const response = (res: IncomingMessage) => {
      row.status = res.statusCode ?? null;
      row.succeeded = row.status !== null && row.status >= 200 && row.status < 300;
      res.once('end', finish);
      res.once('close', finish);
      cleanups.push(() => {
        res.off('end', finish);
        res.off('close', finish);
      });
    };
    request.once('response', response);
    request.once('error', finish);
    request.once('close', finish);
    cleanups.push(() => {
      request.off('response', response);
      request.off('error', finish);
      request.off('close', finish);
    });
  };
  const http2Listener = (message: unknown) => {
    const { stream, headers } = message as {
      stream: ClientHttp2Stream;
      headers: OutgoingHttpHeaders;
    };
    if (!matches(String(headers[':authority']), String(headers[':path']))) return;
    const { row, finish } = begin();
    const response = (responseHeaders: IncomingHttpHeaders) => {
      const status = Number(responseHeaders[':status']);
      row.status = Number.isInteger(status) && status >= 100 ? status : null;
      row.succeeded = row.status !== null && row.status >= 200 && row.status < 300;
    };
    stream.once('response', response);
    stream.once('end', finish);
    stream.once('error', finish);
    stream.once('close', finish);
    cleanups.push(() => {
      stream.off('response', response);
      stream.off('end', finish);
      stream.off('error', finish);
      stream.off('close', finish);
    });
  };
  subscribe('http.client.request.start', listener);
  subscribe('http2.client.stream.start', http2Listener);
  return {
    attempts,
    stop() {
      unsubscribe('http.client.request.start', listener);
      unsubscribe('http2.client.stream.start', http2Listener);
      for (const cleanup of cleanups) cleanup();
    },
  };
}
