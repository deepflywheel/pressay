import type { FastifyReply, FastifyRequest } from 'fastify';

import { getServerEnv } from '../../config/env.js';
import { sessionRepository } from '../../data-access/session.repository.js';

import { resolveSessionUser } from './authenticate.js';
import { failure, sendServiceResult } from './service-result.js';

const PRODUCTION_COOKIE_NAME = '__Host-pressay_session';
const DEVELOPMENT_COOKIE_NAME = 'pressay_session';

export function websiteSessionCookieName(isProduction: boolean): string {
  return isProduction ? PRODUCTION_COOKIE_NAME : DEVELOPMENT_COOKIE_NAME;
}

export function readWebsiteSessionToken(
  cookieHeader: string | undefined,
  isProduction: boolean,
): string | null {
  if (!cookieHeader) return null;
  const cookieName = websiteSessionCookieName(isProduction);

  for (const segment of cookieHeader.split(';')) {
    const separator = segment.indexOf('=');
    if (separator < 1 || segment.slice(0, separator).trim() !== cookieName) continue;
    const token = segment.slice(separator + 1).trim();
    if (token.length < 32 || token.length > 128 || !/^[A-Za-z0-9_-]+$/u.test(token)) {
      return null;
    }
    return token;
  }
  return null;
}

export function serializeWebsiteSessionCookie(input: {
  readonly token: string;
  readonly expiresAt: string;
  readonly isProduction: boolean;
}): string {
  const attributes = [
    `${websiteSessionCookieName(input.isProduction)}=${input.token}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Strict',
    `Expires=${new Date(input.expiresAt).toUTCString()}`,
  ];
  if (input.isProduction) attributes.push('Secure');
  return attributes.join('; ');
}

export function serializeExpiredWebsiteSessionCookie(isProduction: boolean): string {
  const attributes = [
    `${websiteSessionCookieName(isProduction)}=`,
    'Path=/',
    'HttpOnly',
    'SameSite=Strict',
    'Expires=Thu, 01 Jan 1970 00:00:00 GMT',
    'Max-Age=0',
  ];
  if (isProduction) attributes.push('Secure');
  return attributes.join('; ');
}

export async function revokeWebsiteSession(cookieHeader: string | undefined): Promise<void> {
  const env = getServerEnv();
  const token = readWebsiteSessionToken(cookieHeader, env.isProduction);
  if (token) await sessionRepository.revoke(token);
}

/** The website only accepts Email OTP Sessions that have passed server validation. */
export async function requireWebsiteSession(
  request: FastifyRequest,
  reply: FastifyReply,
): Promise<void> {
  const env = getServerEnv();
  const token = readWebsiteSessionToken(request.headers.cookie, env.isProduction);
  if (!token) {
    await sendServiceResult(reply, failure('unauthorized', '请先登录'));
    return;
  }

  const resolved = await resolveSessionUser(token);
  if (!resolved) {
    if (await sessionRepository.deletedWithAccount(token))
      reply.header('X-Pressay-Account-Deleted', '1');
    await sendServiceResult(reply, failure('unauthorized', '登录状态已失效，请重新登录'));
    return;
  }

  reply.header(
    'Set-Cookie',
    serializeWebsiteSessionCookie({
      token,
      expiresAt: resolved.expiresAt,
      isProduction: env.isProduction,
    }),
  );
  request.authUser = resolved.user;
  request.authToken = token;
}
