import * as contracts from '@pressay/contracts';
import {
  EMPTY_REQUEST_SCHEMA,
  REQUEST_BODY_LIMIT,
  type EndpointAuth,
  type EndpointMeta,
} from '@pressay/contracts';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';

import { getServerEnv } from '../../config/env.js';

import { clearAdminCookie, requireAdminSession } from './admin-browser.js';
import { requireAdmin } from './admin-authorize.js';
import { requireSession } from './authenticate.js';
import { hasBillingCookie, requireBillingSession } from './billing-session.js';
import { failure, sendServiceResult } from './service-result.js';
import { readWebsiteSessionToken, requireWebsiteSession } from './website-session.js';

/**
 * Derivative layer of HTTP semantics (the contract format).
 *
 * The criteria are written in the Control Plane, the facts are written in the contract package, and the behavior is derived here in one go:
 * Authentication preHandler and request body limit distributed per route, `Cache-Control` and `WWW-Authenticate`
 * Injected uniformly by hooks. Handwriting these for each route is equivalent to making "writing correctly" depend on self-awareness—that's exactly what this layer aims to eliminate.
 */

/** All HTTP contracts are under this prefix; WebSocket channels are not included. */
export const API_PREFIX = '/api';

/** The versioned business contract path does not contain `/api`; the permanent strategy and operation endpoint have their own complete paths. */
function externalPath(path: string): string {
  return path.startsWith('/v1/') ? `${API_PREFIX}${path}` : path;
}

const ENDPOINT_METAS: readonly EndpointMeta[] = Object.values(contracts).flatMap((value) => {
  if (!value || typeof value !== 'object') return [];
  const meta = value as Partial<EndpointMeta>;
  if (typeof meta.key !== 'string' || typeof meta.method !== 'string') return [];
  if (typeof meta.path !== 'string' || typeof meta.auth !== 'string') return [];
  if (typeof meta.idempotent !== 'boolean' || typeof meta.maxBodyBytes !== 'number') return [];
  return [meta as EndpointMeta];
});

const METAS_BY_ROUTE = new Map<string, EndpointMeta>(
  ENDPOINT_METAS.map((meta) => [`${meta.method} ${externalPath(meta.path)}`, meta]),
);

export function endpointAuthFor(request: FastifyRequest): EndpointAuth | undefined {
  return METAS_BY_ROUTE.get(`${request.method} ${request.routeOptions.url ?? ''}`)?.auth;
}

/** Framework layer default limit: Take the maximum value of all endpoint limits, and it is not allowed to be wider than the contract. */
export const MAX_REQUEST_BODY_BYTES = ENDPOINT_METAS.reduce(
  (max, meta) => Math.max(max, meta.maxBodyBytes),
  0,
);

/**
 * Endpoints declaring "no request body" should not silently absorb the body sent by clients mistakenly: its request schema is specified in the contract.
 * `EMPTY_REQUEST_SCHEMA` (strict null object), the routing side never verified this before. The README states that "the request body must be a strict object".
 * These endpoints are useless. GET does not use a body parser, so they only match POST/DELETE requests with a body.
 */
async function rejectUnexpectedBody(request: FastifyRequest, reply: FastifyReply): Promise<void> {
  if (request.body === undefined || request.body === null) return;
  if (EMPTY_REQUEST_SCHEMA.safeParse(request.body).success) return;
  await sendServiceResult(reply, failure('invalid_request', '该端点不接受请求体'));
}

type AuthPreHandler = (request: FastifyRequest, reply: FastifyReply) => Promise<void>;

/**
 * Authentication is derived only from the contract `auth`, and preHandlers are no longer written manually at the routing point—adding endpoint missing authentication is structurally impossible.
 * Table exhausted with `EndpointAuth` as the key: The contract has added a authentication form, but it wasn't captured here, resulting in a direct compilation failure.
 * The Cookie from `optional-website-session` is read by the processor itself (ignored if not carried), and does not derive from preHandler.
 * When each hook fails, it is `reply.send`. According to `reply.sent`, Fastify 5 short-circuits subsequent preHandlers and processors.
 */
const AUTH_PRE_HANDLERS: Readonly<Record<EndpointAuth, readonly AuthPreHandler[]>> = {
  public: [],
  'billing-session': [requireBillingSession],
  'revenuecat-webhook': [],
  'stripe-signature': [],
  'bearer-session': [requireSession],
  'admin-session': [requireAdminSession, requireAdmin],
  'website-session': [requireWebsiteSession],
  'optional-website-session': [],
};

/** Routing registration options: Authentication and request body limits are always taken from the contract, eliminating magic numbers and manual preHandlers at the routing stage. */
export function routeOptions<TOptions extends Record<string, unknown>>(
  meta: EndpointMeta,
  extra?: TOptions,
): TOptions & { readonly bodyLimit: number } {
  if (extra && ('preHandler' in extra || 'preValidation' in extra)) {
    // Handwritten hooks will be overwritten by derived results; it's better to trigger an exception during registration rather than silently discarding them.
    throw new Error(`${meta.key}: preHandler/preValidation 由契约派生，不得手写`);
  }
  const bodyless = meta.maxBodyBytes === REQUEST_BODY_LIMIT.none;
  const authPreHandlers = AUTH_PRE_HANDLERS[meta.auth];
  return {
    ...(extra ?? ({} as TOptions)),
    bodyLimit: meta.maxBodyBytes,
    ...(bodyless ? { preValidation: rejectUnexpectedBody } : {}),
    ...(authPreHandlers.length > 0 ? { preHandler: [...authPreHandlers] } : {}),
  };
}

/**
 * Challenge of 401 (MUST according to RFC 9110 §15.5.2).
 *
 * The scheme must be the actual carrier accepted by the endpoint: Bearer using the `Bearer` from RFC 6750 §3.
 * The cookie carrier uses an unregistered `Cookie`—the browser ignores unknown schemes, thus avoiding the display of the native login box.
 * Bring credentials to get `error="invalid_token"` (RFC 6750 §3.1), no credentials and only a challenge will be given.
 */
function authenticateChallenge(request: FastifyRequest): string {
  const meta = METAS_BY_ROUTE.get(`${request.method} ${request.routeOptions.url ?? ''}`);
  const cookieCarrier =
    meta?.auth === 'website-session' ||
    meta?.auth === 'optional-website-session' ||
    (meta?.auth === 'billing-session' && hasBillingCookie(request.headers.cookie));
  const presented = cookieCarrier
    ? readWebsiteSessionToken(request.headers.cookie, getServerEnv().isProduction) !== null
    : typeof request.headers.authorization === 'string';
  const scheme = cookieCarrier ? 'Cookie' : 'Bearer';
  return presented
    ? `${scheme} realm="pressay", error="invalid_token"`
    : `${scheme} realm="pressay"`;
}

/**
 * Global response semantics.
 *
 * `Cache-Control: no-store` Without exception: This process does not provide any cacheable representations. Any exceptions must be addressed in the contract.
 * WebSocket upgrades are not handled by this hook; the HTTP response body is always sent to here via `sendServiceResult`.
 */
export function installHttpSemantics(app: FastifyInstance): void {
  app.addHook('onSend', async (request, reply, payload) => {
    if (!reply.hasHeader('Cache-Control')) reply.header('Cache-Control', 'no-store');
    if (reply.statusCode === 401) clearAdminCookie(request, reply);
    if (reply.statusCode === 401 && !reply.hasHeader('WWW-Authenticate')) {
      reply.header('WWW-Authenticate', authenticateChallenge(request));
    }
    return payload;
  });
}
