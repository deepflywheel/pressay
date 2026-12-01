import { getServerEnv, type ServerEnv } from '../../config/env.js';
import { sessionRepository } from '../../data-access/session.repository.js';
import { isPressayDevTestAccountEmail } from '../../modules/auth/dev-account.js';

/** Management qualifications and credential scopes are independent; company-developed identities must also be accessed through Admin-specific login. */
export function hasAdminQualification(email: string, env: ServerEnv = getServerEnv()): boolean {
  return env.adminEmails.has(email.toLowerCase()) || isPressayDevTestAccountEmail(email, env);
}

/** HTTP shared with internal operations; no caching of qualifications, no upgrade or revocation of customer sessions. */
export async function hasAdminAccess(token: string, email: string): Promise<boolean> {
  return hasAdminQualification(email) && (await sessionRepository.hasAdminScope(token));
}
