import type {
  IncomingHttpHeaders,
  IncomingMessage,
  ServerResponse,
} from 'node:http';
import {
  TRACE_HEADERS,
  createChildTraceContext,
  extractTraceContext,
  formatTraceparent,
  type DevlogTraceContext,
} from '../index.js';
import type { NodeDevlogLogger } from './logger.js';

type HttpRequestLike = IncomingMessage & {
  method?: string;
  originalUrl?: string;
  url?: string;
  devlogTraceContext?: DevlogTraceContext;
};

type HttpResponseLike = ServerResponse<IncomingMessage> & {
  statusCode: number;
};

type HttpNextFunction = () => void;

export function getTraceContextFromRequest(
  request: HttpRequestLike
): DevlogTraceContext | undefined {
  return request.devlogTraceContext;
}

export function createHttpRequestLogger(options: {
  logger: NodeDevlogLogger;
}): (
  request: HttpRequestLike,
  response: HttpResponseLike,
  next: HttpNextFunction
) => void {
  return (request, response, next) => {
    const incomingTraceContext = extractTraceContext(
      request.headers as IncomingHttpHeaders
    );
    const traceContext = createChildTraceContext(
      incomingTraceContext ?? undefined
    );
    const route = request.originalUrl ?? request.url ?? '/';

    request.devlogTraceContext = traceContext;
    response.setHeader(
      TRACE_HEADERS.traceparent,
      formatTraceparent(traceContext)
    );
    if (traceContext.tracestate) {
      response.setHeader(TRACE_HEADERS.tracestate, traceContext.tracestate);
    }

    options.logger.emit({
      level: 'info',
      eventName: 'http.request.received',
      traceContext,
      msg: 'http.request.received',
      http: {
        ...(request.method ? { method: request.method } : {}),
        route,
      },
    });

    response.on('finish', () => {
      const level =
        response.statusCode >= 500
          ? 'error'
          : response.statusCode >= 400
            ? 'warn'
            : 'info';
      options.logger.emit({
        level,
        eventName:
          response.statusCode >= 400
            ? 'http.request.failed'
            : 'http.request.completed',
        traceContext,
        msg:
          response.statusCode >= 400
            ? 'http.request.failed'
            : 'http.request.completed',
        http: {
          ...(request.method ? { method: request.method } : {}),
          route,
          statusCode: response.statusCode,
        },
      });
    });

    next();
  };
}
