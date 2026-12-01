import type { FastifyReply, FastifyRequest } from 'fastify';
import { getServerEnv } from '../../config/env.js';
import { requireSession } from './authenticate.js';
import { requireWebsiteSession, websiteSessionCookieName } from './website-session.js';
import { failure, sendServiceResult } from './service-result.js';

/** Whether the carrier appears is judged separately from the validity of the token. Bad cookies cannot be transferred to another account using Bearer. */
export function hasBillingCookie(header: string | undefined): boolean {
  const name = websiteSessionCookieName(getServerEnv().isProduction);
  return (header ?? '').split(';').some((segment) => segment.trim().split('=', 1)[0] === name);
}

export async function requireBillingSession(
  request: FastifyRequest,
  reply: FastifyReply,
): Promise<void> {
  const cookie = hasBillingCookie(request.headers.cookie);
  const bearer = request.headers.authorization !== undefined;
  if (cookie && bearer) {
    await sendServiceResult(reply, failure('invalid_request', '不得同时携带 Cookie 与 Bearer'));
    return;
  }
  if (cookie) {
    if (
      !['GET', 'HEAD'].includes(request.method) &&
      request.headers.origin !== getServerEnv().billing.websiteOrigin
    ) {
      await sendServiceResult(reply, failure('forbidden', '请求来源不受信任'));
      return;
    }
    await requireWebsiteSession(request, reply);
    return;
  }
  await requireSession(request, reply);
}
