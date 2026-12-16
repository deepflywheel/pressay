import { randomBytes } from 'node:crypto';
import { pkceChallenge } from '@deepflywheel/oauth';
import type { DeletionAuthBody, DeletionAuthResponse, DeletionMethod } from '@pressay/contracts';
import type { createGoogleLogin } from './google.js';
import type { createAppleLogin } from './apple.js';
import { hashToken } from '../../data-access/session.repository.js';
import { otpRepository } from '../../data-access/otp.repository.js';
import { getPool, withTransaction } from '../../platform/db/database.js';
import { failure, type ServiceResult } from '../../platform/http/service-result.js';
import { decodeChallengeToken } from './challenge-token.js';

export async function deletionAuth(
  body: DeletionAuthBody,
  account: { id: string; email: string },
  token: string,
  web: boolean,
  providers: {
    google: ReturnType<typeof createGoogleLogin>;
    apple: ReturnType<typeof createAppleLogin>;
  },
): Promise<ServiceResult<DeletionAuthResponse>> {
  const session = hashToken(token);
  const expired = () => failure('otp_expired', '验证已过期');
  if (body.action === 'options' || body.action === 'start') {
    const { rows } = await getPool().query<{
      auth_method: DeletionMethod | null;
      provider: 'google' | 'apple' | null;
    }>(
      `SELECT s.auth_method,i.provider FROM sessions s LEFT JOIN auth_identities i ON i.user_id=s.user_id WHERE s.token_hash=$1 AND s.user_id=$2 ORDER BY i.provider`,
      [session, account.id],
    );
    const methods: DeletionMethod[] = rows.flatMap(({ provider }) =>
      provider && providers[provider] ? [provider] : [],
    );
    methods.push('email_otp');
    if (body.action === 'options')
      return {
        ok: true,
        body: { kind: 'options', methods, current: rows[0]?.auth_method ?? null },
      };
    const provider = providers[body.provider];
    if (!provider || !methods.includes(body.provider))
      return failure('invalid_request', '验证方式不可用');
    return {
      ok: true,
      body: { kind: 'start', ...(await provider.startDeletion(body, session, web)) },
    };
  }
  return withTransaction(async (client) => {
    if (body.action === 'email') {
      const payload = decodeChallengeToken(body.challengeToken);
      if (!payload || payload.email !== account.email) return expired();
      const result = await otpRepository.consume(
        { challengeId: payload.challengeId, email: account.email, code: body.emailOtpCode },
        client,
      );
      if (!result.ok)
        return result.reason === 'expired' ? expired() : failure('otp_invalid', '验证码不正确');
    } else {
      // Never fall back to email matching or create an identity on this path.
      const { rows } = await client.query<{ matches: boolean }>(
        `DELETE FROM oauth_flows f WHERE ticket_hash=$1 AND payload->'metadata'->>'deletionSession'=$2 AND payload->>'clientChallenge'=$3 AND expires_at>clock_timestamp()
RETURNING EXISTS(SELECT 1 FROM auth_identities i WHERE i.user_id=$4 AND i.provider=f.payload->>'provider' AND i.subject=f.subject) AS matches`,
        [hashToken(body.ticket), session, await pkceChallenge(body.verifier), account.id],
      );
      if (!rows[0]) return expired();
      if (!rows[0].matches) return { ok: true as const, body: { kind: 'mismatch' as const } };
    }
    const proof = randomBytes(32).toString('base64url');
    const saved = await client.query(
      "UPDATE sessions SET deletion_hash=$1,deletion_expires_at=clock_timestamp()+interval '5 minutes' WHERE token_hash=$2 AND user_id=$3 AND expires_at>clock_timestamp()",
      [hashToken(proof), session, account.id],
    );
    if (!saved.rowCount) return expired();
    return { ok: true as const, body: { kind: 'verified' as const, proof } };
  });
}
