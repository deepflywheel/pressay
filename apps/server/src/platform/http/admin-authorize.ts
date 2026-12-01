import type { FastifyReply, FastifyRequest } from 'fastify';

import { hasAdminAccess } from '../auth/admin-access.js';
import { logServerEvent } from '../logger.js';

import { failure, sendServiceResult } from './service-result.js';

/** Validating each request to manage sessions and current management qualifications; all admin-session routes are consumed uniformly. */
export async function requireAdmin(request: FastifyRequest, reply: FastifyReply): Promise<void> {
  const user = request.authUser;
  const authorized =
    user && request.authToken && (await hasAdminAccess(request.authToken, user.email));
  if (!authorized) {
    logServerEvent('warn', {
      eventName: 'admin.access_denied',
    });
    await sendServiceResult(reply, failure('forbidden', '没有 Admin 权限'));
  }
}
