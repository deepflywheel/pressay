import type { DisplayLocale } from '@pressay/contracts';

import { encodeChallengeToken } from '../../src/modules/auth/challenge-token.js';
import { createAuthService } from '../../src/modules/auth/service.js';

/**
 * Follow the real issuance path to obtain redeemable verification codes: advisory lock, pending job, finalize—all executed in real time.
 * The only alternative is the email export. The former `otpRepository.create` direct insertion in the delivered line bypasses the entire state machine.
 * Make the evidence strength of the website session cases lower than what they seem to be.
 */
export async function issueDeliveredChallenge(
  email: string,
  locale?: DisplayLocale,
): Promise<{ readonly id: string; readonly code: string }> {
  const deliveries: Array<{ id: string; code: string }> = [];
  const service = createAuthService({
    deliverOtpEmail: async (message) => {
      deliveries.push({ id: message.challengeId, code: message.code });
    },
  });
  const result = await service.createEmailOtpChallenge({ email, locale });
  if (!result.ok) {
    throw new Error(`签发验证码失败：${JSON.stringify(result)}`);
  }
  const delivered = deliveries[0];
  if (!delivered) {
    throw new Error('邮件出口未被调用：命中冷却或 dev 测试账号，用例前置状态不干净');
  }
  return delivered;
}

export async function issueDeliveredOtp(email: string, locale?: DisplayLocale): Promise<string> {
  return (await issueDeliveredChallenge(email, locale)).code;
}

/**
 * Follow the actual issuance path and include the server-signed challenge token.
 *
 * The example involves manually typing `base64url({purpose, email})`—that manual typing is actually the flaw itself (anyone can do it).
 * The token is now deployed with a Secret signature and bound to a specific challenge. Usage is limited to real issuers only.
 * The ability to use a forged token to execute general cases is no longer possible structurally.
 */
export async function issueDeliveredChallengeToken(
  email: string,
  locale?: DisplayLocale,
): Promise<{ readonly code: string; readonly challengeToken: string }> {
  const delivered = await issueDeliveredChallenge(email, locale);
  return {
    code: delivered.code,
    challengeToken: encodeChallengeToken({
      challengeId: delivered.id,
      email: email.trim().toLowerCase(),
      locale: locale ?? 'en-US',
    }),
  };
}
