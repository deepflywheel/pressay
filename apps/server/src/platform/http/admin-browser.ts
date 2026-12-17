import { createHash } from 'node:crypto';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { getServerEnv } from '../../config/env.js';
import { extractBearerToken, authenticateToken } from './authenticate.js';
import { failure, sendServiceResult } from './service-result.js';

const PREFIX = 'browser.';

// This public binding cannot authenticate by itself. A separate cookie name per
// login prevents a delayed logout response from deleting the next session.
function binding(secret: string): string {
  return PREFIX + createHash('sha256').update('admin-browser:').update(secret).digest('base64url');
}

function cookieName(id: string): string {
  return (getServerEnv().isProduction ? '__Host-' : '') + 'pressay_admin_' + id;
}

function adminCookie(id: string, secret: string): string {
  const clear = !secret;
  const age = clear ? 0 : 30 * 86400;
  return (
    cookieName(id) +
    '=' +
    (clear ? '' : secret) +
    `; Path=/; HttpOnly; SameSite=Strict; Max-Age=${age}` +
    (getServerEnv().isProduction ? '; Secure' : '')
  );
}

export function adminBrowserOrigin(request: FastifyRequest): boolean {
  const origin = request.headers.origin;
  const site = request.headers['sec-fetch-site'];
  if (site && site !== 'same-origin') return false;
  if (!origin) return request.method === 'GET';
  if (getServerEnv().isProduction) return origin === 'https://admin.pressay.ai';
  return (
    origin === 'http://' + request.headers.host || origin === 'https://' + request.headers.host
  );
}

export function issueAdminCookie(reply: FastifyReply, secret: string): string {
  const id = binding(secret);
  reply.header('Set-Cookie', adminCookie(id, secret));
  return id;
}

declare module 'fastify' {
  interface FastifyRequest {
    adminBrowserBinding?: string;
  }
}

export function clearAdminCookie(request: FastifyRequest, reply: FastifyReply): void {
  if (request.adminBrowserBinding)
    reply.header('Set-Cookie', adminCookie(request.adminBrowserBinding, ''));
}

export async function requireAdminSession(
  request: FastifyRequest,
  reply: FastifyReply,
): Promise<void> {
  const id = extractBearerToken(request.headers.authorization);
  if (!id?.startsWith(PREFIX)) return authenticateToken(request, reply, id);
  if (!adminBrowserOrigin(request))
    return sendServiceResult(reply, failure('forbidden', '没有 Admin 权限'));
  if (!/^browser\.[A-Za-z0-9_-]{43}$/u.test(id)) return authenticateToken(request, reply, null);
  request.adminBrowserBinding = id;
  const name = cookieName(id) + '=';
  const secret = request.headers.cookie
    ?.split(';')
    .map((item) => item.trim())
    .find((item) => item.startsWith(name))
    ?.slice(name.length);
  return authenticateToken(request, reply, secret && binding(secret) === id ? secret : null);
}
