import {
  CLIENT_KINDS,
  DF_CLIENT_HEADER,
  GET_CLIENT_POLICY_ENDPOINT,
  GET_ADMIN_CLIENT_POLICIES_ENDPOINT,
  REPLACE_ADMIN_CLIENT_POLICY_ENDPOINT,
  replaceAdminClientPolicyContract,
  resolveClientPolicy,
  type ClientKind,
  type ClientPolicyLine,
} from '@pressay/contracts';
import type { FastifyInstance, FastifyRequest } from 'fastify';

import { readClientPolicy, saveClientPolicy } from '../../data-access/client-policy.repository.js';
import { hasBillingCookie } from '../../platform/http/billing-session.js';
import { routeOptions, endpointAuthFor } from '../../platform/http/http-semantics.js';
import { failure, sendServiceResult } from '../../platform/http/service-result.js';
import { clientIdentityOf } from './identity.js';

type ReadPolicy = (kind: ClientKind) => Promise<ClientPolicyLine>;
const invalidHeader = () => failure('invalid_client_header', 'Invalid X-DF-Client header');

export function registerClientPolicyRoutes(
  app: FastifyInstance,
  read: ReadPolicy = readClientPolicy,
): void {
  app.get(
    GET_CLIENT_POLICY_ENDPOINT.path,
    routeOptions(GET_CLIENT_POLICY_ENDPOINT),
    async (request, reply) => {
      const identity = clientIdentityOf(request);
      if (!identity) return sendServiceResult(reply, invalidHeader());
      return sendServiceResult(reply, {
        ok: true,
        body: resolveClientPolicy(identity, await read(identity.kind)),
      });
    },
  );
}

export function registerAdminClientPolicies(app: FastifyInstance): void {
  app.get(
    GET_ADMIN_CLIENT_POLICIES_ENDPOINT.path,
    routeOptions(GET_ADMIN_CLIENT_POLICIES_ENDPOINT),
    async (_request, reply) => {
      const policies = await Promise.all(
        CLIENT_KINDS.map(async (kind) => ({ kind, ...(await readClientPolicy(kind)) })),
      );
      return sendServiceResult(reply, { ok: true, body: { policies } });
    },
  );
  app.put(
    REPLACE_ADMIN_CLIENT_POLICY_ENDPOINT.path,
    routeOptions(REPLACE_ADMIN_CLIENT_POLICY_ENDPOINT),
    async (request, reply) => {
      const parsed = replaceAdminClientPolicyContract.request.safeParse({
        params: request.params,
        body: request.body,
      });
      if (!parsed.success)
        return sendServiceResult(reply, failure('invalid_request', '版本策略无效'));
      const { params, body } = parsed.data;
      await saveClientPolicy(params.kind, body);
      return sendServiceResult(reply, { ok: true, body });
    },
  );
}

const browserRoutes = new Set([
  '/api/v1/browser/auth/email-otp/challenges',
  '/api/v1/auth/website-sessions',
  '/api/v1/auth/oauth/apple/callback',
  '/api/v1/auth/oauth/google/callback',
  '/api/v1/auth/oauth/apple/start',
  '/api/v1/auth/oauth/google/start',
  '/api/v1/billing/plans',
  '/api/v1/billing/offers',
  '/api/v1/enterprise-inquiries',
  '/api/v1/website-traffic',
]);

function isClientBusiness(request: FastifyRequest): boolean {
  const route = request.routeOptions.url;
  if (!route || route.startsWith('/api/v1/admin/') || browserRoutes.has(route)) return false;
  const auth = endpointAuthFor(request);
  if (auth === 'website-session' || auth === 'optional-website-session') return false;
  if (
    auth === 'billing-session' &&
    !request.headers.authorization &&
    hasBillingCookie(request.headers.cookie)
  )
    return false;
  return request.method !== 'GET' || route !== GET_CLIENT_POLICY_ENDPOINT.path;
}

/**
 * Unreported requests are allowed under the transitional client-version policy.
 *
 * Released version still required in compatible ledger—macOS/Windows 1.3.1 for oral WebSocket handshake.
 * Android 1.1.0 Keyboard's oral handshake and several native requests—never carried `X-DF-Client`;
 * Treating omissions as illegal will cause all these versions of the oral statements to fail at the moment of backend switching.
 * Those who take the lead must comply with legal requirements and undergo tri-state adjudication; those who do not take any part will be allowed to proceed according to the old client rules.
 */
export function installClientAdmissionGate(
  app: FastifyInstance,
  read: ReadPolicy = readClientPolicy,
): void {
  app.addHook('onRequest', async (request, reply) => {
    if (!isClientBusiness(request)) return;
    if (request.headers[DF_CLIENT_HEADER] === undefined) return;
    const identity = clientIdentityOf(request);
    if (!identity) return sendServiceResult(reply, invalidHeader());
    if (resolveClientPolicy(identity, await read(identity.kind)).status === 'unsupported') {
      return sendServiceResult(
        reply,
        failure('client_unsupported', '客户端版本已停止支持，请更新后继续使用'),
      );
    }
  });
}
