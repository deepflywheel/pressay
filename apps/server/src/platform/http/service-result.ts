import * as contracts from '@pressay/contracts';
import {
  API_ERROR_STATUS,
  deepStrict,
  type ApiErrorCode,
  type ApiErrorResponse,
  type ApiErrorStatus,
} from '@pressay/contracts';
import type { FastifyReply } from 'fastify';
import type { z } from 'zod';

/**
 * Unified return format between service and handler.
 *
 * The service does not interact with Fastify's request/reply mechanism, and only returns a diagnostic result.
 * The handler is responsible for translating it into HTTP. This allows the service to be directly tested.
 * There will also be no drift where "half of the logic is in the handler and half is in the service".
 */

export interface ServiceFailure {
  readonly ok: false;
  readonly status: ApiErrorStatus;
  readonly body: ApiErrorResponse;
  /** Only `rate_limited`: Number of seconds until the next allowed time, sent with a `Retry-After` header. */
  readonly retryAfterSeconds?: number;
}

export type ServiceResult<TResponse> =
  | { readonly ok: true; readonly body: TResponse }
  | ServiceFailure;

export type NoContentServiceResult = { readonly ok: true; readonly body: null } | ServiceFailure;

/**
 * The status is derived from the code via `API_ERROR_STATUS`. The caller no longer manually defines the status code, so there is no drift between the two.
 *
 * `Retry-After` in `rate_limited` is a required header in the contract, so it is a mandatory parameter in the signature.
 * The issue of missing a header can only be prevented during compilation; relying on reviews to prevent it is equivalent to not preventing it at all.
 */
export function failure(
  code: 'rate_limited',
  message: string,
  options: { readonly retryAfterSeconds: number },
): ServiceFailure;
export function failure(
  code: Exclude<ApiErrorCode, 'rate_limited'>,
  message: string,
): ServiceFailure;
export function failure(
  code: ApiErrorCode,
  message: string,
  options?: { readonly retryAfterSeconds?: number },
): ServiceFailure {
  return {
    ok: false,
    status: API_ERROR_STATUS[code],
    body: { message, code },
    ...(options?.retryAfterSeconds === undefined
      ? {}
      : { retryAfterSeconds: options.retryAfterSeconds }),
  };
}

/** 5xx also sends stable code; the client only displays local common text, without displaying diagnostic messages. */
export function internalFailure(message = '服务暂时不可用'): ServiceFailure {
  return failure('internal_error', message);
}

/**
 * Outbound strict validation (README API direction asymmetry).
 *
 * The response schema strips (ignores unknown fields) the client side, so the client parsing is no longer trapped.
 * Leaks where the server sends fields not specified in the contract—such as keys, models, and other internal facts—will no longer occur if they are mixed into the response.
 * Let any parsing fail. This half is guaranteed to be moved here: the response schema is tightened layer by layer in a non-production environment before verification.
 * For each successful response body passing through this convergence point, if there is an additional field, it indicates an error; this cost is not incurred for production hot paths.
 */
const OUTBOUND_STRICT_ENABLED = process.env['NODE_ENV'] !== 'production';

const outboundResponseSchemas: ReadonlyMap<string, z.ZodTypeAny> | null = OUTBOUND_STRICT_ENABLED
  ? (() => {
      const schemas = new Map<string, z.ZodTypeAny>();
      for (const value of Object.values(contracts)) {
        if (!value || typeof value !== 'object') continue;
        const candidate = value as {
          meta?: { key?: unknown; method?: unknown; path?: unknown };
          response?: { safeParse?: unknown };
        };
        if (typeof candidate.meta?.method !== 'string' || typeof candidate.meta.path !== 'string')
          continue;
        if (typeof candidate.response?.safeParse !== 'function') continue;
        schemas.set(
          `${candidate.meta.method} ${candidate.meta.path}`,
          deepStrict(candidate.response as unknown as z.ZodTypeAny),
        );
      }
      return schemas;
    })()
  : null;

function assertOutboundBody(reply: FastifyReply, body: unknown): void {
  if (!outboundResponseSchemas) return;
  const url = reply.request.routeOptions.url;
  if (!url) return;
  // The contract path does not contain the `/api` prefix; it is uniformly added when createApp mounts the business route.
  const path = url.startsWith('/api/v1/') ? url.slice('/api'.length) : url;
  const schema = outboundResponseSchemas.get(`${reply.request.method} ${path}`);
  if (!schema) return;
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    throw new Error(
      `响应体越出契约 ${reply.request.method} ${path}：${parsed.error.issues
        .map((issue) => `${issue.path.join('.') || '<root>'}: ${issue.message}`)
        .join('; ')}`,
    );
  }
}

const outboundMessageSchemas = new Map<z.ZodTypeAny, z.ZodTypeAny>();
const outboundErrorSchema = OUTBOUND_STRICT_ENABLED
  ? deepStrict(contracts.API_ERROR_RESPONSE_SCHEMA)
  : null;

/**
 * Non-HTTP response body out-of-bound exhaustion check: WebSocket downstream messages are not processed through `sendServiceResult`.
 * Previously, it was a blind spot regarding exhaustion obligations. With the same switch and same deepStrict for the response body, adding an extra field would cause an error.
 */
export function assertOutboundMessage(schema: z.ZodTypeAny, message: unknown, label: string): void {
  if (!OUTBOUND_STRICT_ENABLED) return;
  let strict = outboundMessageSchemas.get(schema);
  if (!strict) {
    strict = deepStrict(schema);
    outboundMessageSchemas.set(schema, strict);
  }
  const parsed = strict.safeParse(message);
  if (!parsed.success) {
    throw new Error(
      `下行消息越出契约 ${label}：${parsed.error.issues
        .map((issue) => `${issue.path.join('.') || '<root>'}: ${issue.message}`)
        .join('; ')}`,
    );
  }
}

function sendFailure(reply: FastifyReply, result: ServiceFailure): FastifyReply {
  if (outboundErrorSchema) {
    const parsed = outboundErrorSchema.safeParse(result.body);
    if (!parsed.success) throw new Error(`错误响应体越出契约：${parsed.error.message}`);
  }
  if (result.retryAfterSeconds !== undefined) {
    reply.header('Retry-After', String(result.retryAfterSeconds));
  }
  return reply.status(result.status).send(result.body);
}

export function sendServiceResult<TResponse>(
  reply: FastifyReply,
  result: ServiceResult<TResponse>,
): FastifyReply {
  if (result.ok) {
    assertOutboundBody(reply, result.body);
    return reply.status(200).send(result.body);
  }
  return sendFailure(reply, result);
}

export function sendNoContentResult(
  reply: FastifyReply,
  result: NoContentServiceResult,
): FastifyReply {
  if (result.ok) return reply.status(204).send();
  return sendFailure(reply, result);
}
