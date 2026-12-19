import type { FastifyReply, FastifyRequest } from 'fastify';

import { sessionRepository } from '../../data-access/session.repository.js';
import { userRepository, type UserAccount } from '../../data-access/user.repository.js';

import { failure, sendServiceResult } from './service-result.js';

declare module 'fastify' {
  interface FastifyRequest {
    /** Filled by requireSession. Routes that do not pass through this hook will always have undefined. */
    authUser?: UserAccount;
    authToken?: string;
  }
}

export function extractBearerToken(header: string | undefined): string | null {
  if (!header) return null;
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  return match?.[1]?.trim() || null;
}

export async function resolveSessionUser(
  token: string,
): Promise<{ user: UserAccount; expiresAt: string } | null> {
  const session = await sessionRepository.resolve(token);
  if (!session) return null;
  const user = await userRepository.findById(session.userId);
  return user ? { user, expiresAt: session.expiresAt } : null;
}

/**
 * Authentication pre-hook. Attached to the route that requires login, parses the token into authUser.
 * If the parsing fails, it will result in a 401 error. There is no distinction between the cases where “the token does not exist” and “the token has expired”.——
 * For the client, the processing method is the same; the only difference is whether the session exists or not.
 */
export async function requireSession(request: FastifyRequest, reply: FastifyReply): Promise<void> {
  return authenticateToken(request, reply, extractBearerToken(request.headers.authorization));
}

export async function authenticateToken(
  request: FastifyRequest,
  reply: FastifyReply,
  token: string | null,
): Promise<void> {
  if (!token) {
    // Both error messages and the 401 WWW-Authenticate challenge are sent through a unified outlet, eliminating the need to write separate versions at the routing layer.
    await sendServiceResult(reply, failure('unauthorized', '缺少访问凭据'));
    return;
  }

  const resolved = await resolveSessionUser(token);
  if (!resolved) {
    if (await sessionRepository.deletedWithAccount(token))
      reply.header('X-Pressay-Account-Deleted', '1');
    await sendServiceResult(reply, failure('unauthorized', '登录状态已失效，请重新登录'));
    return;
  }

  request.authUser = resolved.user;
  request.authToken = token;
}
