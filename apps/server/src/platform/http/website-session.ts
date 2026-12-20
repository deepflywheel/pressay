import { createHash, randomBytes } from 'node:crypto';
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

function cookieValue(cookieHeader: string | undefined, cookieName: string): string | null {
  for (const segment of (cookieHeader ?? '').split(';')) {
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

// Only sign-in may change the selector. Each rolling credential has its own name,
// so a delayed refresh or sign-out can never replace a subsequent sign-in.
function activeName(header: string | undefined, production: boolean): string {
  const base = websiteSessionCookieName(production);
  const selector = base + '_active';
  if (!hasName(header, selector)) return base;
  const slot = cookieValue(header, selector);
  return slot ? base + '_' + slot : '';
}

function hasName(header: string | undefined, name: string): boolean {
  return (header ?? '').split(';').some((part) => part.trim().split('=', 1)[0] === name);
}

export function hasWebsiteCredential(header: string | undefined, production: boolean): boolean {
  const name = activeName(header, production);
  return !name || hasName(header, name);
}

export function readWebsiteSessionToken(
  header: string | undefined,
  production: boolean,
): string | null {
  return cookieValue(header, activeName(header, production));
}

// Only the public, random login selector participates. Neither the credential
// nor the account identifier is exposed in this correlation value.
function receiptFor(slot: string): string {
  return createHash('sha256').update(slot).digest('hex');
}

export function currentWebsiteLoginReceipt(
  header: string | undefined,
  production: boolean,
): string | null {
  const slot = cookieValue(header, websiteSessionCookieName(production) + '_active');
  return slot ? receiptFor(slot) : null;
}

export function issueWebsiteCookies(
  input: { token: string; expiresAt: string; isProduction: boolean },
  header: string | undefined,
): { cookies: string[]; receipt: string } {
  const slot = randomBytes(24).toString('base64url');
  const base = websiteSessionCookieName(input.isProduction);
  // Non-authenticating selector. Credentials still use the server's rolling expiry.
  const marker =
    base +
    '_active=' +
    slot +
    '; Path=/; HttpOnly; SameSite=Strict; Max-Age=34560000' +
    (input.isProduction ? '; Secure' : '');
  const values = [serializeWebsiteSessionCookie({ ...input, name: base + '_' + slot }), marker];
  const previous = activeName(header, input.isProduction);
  if (previous && hasName(header, previous))
    values.push(serializeExpiredWebsiteSessionCookie(input.isProduction, header));
  return { cookies: values, receipt: receiptFor(slot) };
}

export function serializeWebsiteSessionCookie(input: {
  readonly name?: string;
  readonly token: string;
  readonly expiresAt: string;
  readonly isProduction: boolean;
}): string {
  const attributes = [
    `${input.name ?? websiteSessionCookieName(input.isProduction)}=${input.token}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Strict',
    `Expires=${new Date(input.expiresAt).toUTCString()}`,
  ];
  if (input.isProduction) attributes.push('Secure');
  return attributes.join('; ');
}

export function serializeExpiredWebsiteSessionCookie(
  isProduction: boolean,
  header?: string,
): string {
  const attributes = [
    `${activeName(header, isProduction) || websiteSessionCookieName(isProduction)}=`,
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
      name: activeName(request.headers.cookie, env.isProduction),
      expiresAt: resolved.expiresAt,
      isProduction: env.isProduction,
    }),
  );
  request.authUser = resolved.user;
  request.authToken = token;
}
