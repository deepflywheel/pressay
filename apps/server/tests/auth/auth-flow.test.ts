import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DF_DEV_BILLING_TEST_ACCOUNT_EMAIL,
  DF_DEV_TEST_ACCOUNT_EMAIL,
  DF_DEV_TEST_ACCOUNT_OTP,
} from '@deepflywheel/dev-account';

/**
 * Integration testing of authentication links.
 *
 * Using a real migration chain to build an in-memory Postgres environment, the entire process is completed, with only the sending path changed to a local delivery path.
 * This verification is for the actual actions of "how to save the verification code, how to verify it, and how to switch sessions".
 * Instead of a bunch of mutual agreements among mocks.
 */
delete process.env['DF_MAIL_RESEND_API_KEY'];
process.env['NODE_ENV'] = 'development';

import {
  EMAIL_OTP_RESEND_COOLDOWN_SECONDS,
  otpRepository,
} from '../../src/data-access/otp.repository.js';
import { resetServerEnvForTests } from '../../src/config/env.js';
import { sessionRepository } from '../../src/data-access/session.repository.js';
import { userRepository } from '../../src/data-access/user.repository.js';
import {
  reviewProductionFixture,
  reviewTestCodes,
  reviewTestEmails,
} from '../helpers/review-accounts.js';
import { authService, createAuthService } from '../../src/modules/auth/service.js';
import { UserVisibleOutboundDeliveryError } from '../../src/platform/user-visible-outbound.js';
import { issueDeliveredChallengeToken } from '../helpers/issue-otp.js';
import { useIsolatedDatabase, type TestPostgresDatabase } from '../helpers/postgres-test-db.js';

let database: TestPostgresDatabase;

/**
 * Test case: No email in the test; proceed with the actual issuance path, capturing the plaintext of the verification code from the proxy at the email exit point.
 * And request a token signed by the actual issuer, which is bound to the challenge. The test case no longer relies on manually constructing the token itself.
 * The hand-crafted version is precisely the fix for that bug.
 */
async function issueChallengeFor(
  email: string,
): Promise<{ readonly code: string; readonly challengeToken: string }> {
  return issueDeliveredChallengeToken(email);
}

function codeDifferentFrom(code: string): string {
  return code === '000000' ? '111111' : '000000';
}

useIsolatedDatabase((created) => {
  database = created;
});

/**
 * Making this step of writing sessions is inevitably a failure: temporarily rename the sessions table (similar to the audit table in postgres-schema.test.ts).
 * The assertion in the callback is executed when the table is still unwriteable, to check whether the verification code and account have been rolled back.
 */
async function withSessionsTableHidden(run: () => Promise<void>): Promise<void> {
  await database.pool.query('ALTER TABLE sessions RENAME TO sessions_hidden');
  try {
    await run();
  } finally {
    await database.pool.query('ALTER TABLE sessions_hidden RENAME TO sessions');
  }
}

describe('email OTP 登录', () => {
  it.each([DF_DEV_TEST_ACCOUNT_EMAIL, DF_DEV_BILLING_TEST_ACCOUNT_EMAIL])(
    '[auth.dev-account-skips-mail] %s 在 Development 用固定码建立普通会话且免发邮件',
    async (email) => {
      const deliverOtpEmail = vi.fn();
      const service = createAuthService({ deliverOtpEmail });
      const challenge = await service.createEmailOtpChallenge({ email });

      expect(deliverOtpEmail).not.toHaveBeenCalled();
      expect(challenge.ok).toBe(true);
      if (!challenge.ok) return;

      const result = await service.createSession({
        grantType: 'email_otp',
        challengeToken: challenge.body.challengeToken,
        emailOtpCode: DF_DEV_TEST_ACCOUNT_OTP,
      });

      expect(result.ok).toBe(true);
      if (!result.ok) return;

      expect(result.body.user.email).toBe(email);
      expect(result.body.session.accessToken.length).toBeGreaterThanOrEqual(32);
    },
  );

  describe('应用商店审核身份', () => {
    beforeEach(() => {
      for (const [name, value] of Object.entries(reviewProductionFixture)) vi.stubEnv(name, value);
      resetServerEnvForTests();
    });
    afterEach(() => {
      vi.unstubAllEnvs();
      resetServerEnvForTests();
    });

    it('[auth.app-review-configuration] production without review settings sends the regular OTP', async () => {
      for (const name of Object.keys({ ...reviewTestCodes, ...reviewTestEmails })) {
        vi.stubEnv(name, undefined);
      }
      resetServerEnvForTests();

      const deliveries: { email: string; code: string }[] = [];
      const service = createAuthService({
        deliverOtpEmail: async ({ email, code }) => {
          deliveries.push({ email, code });
        },
      });
      const email = reviewTestEmails.PRESSAY_IOS_REVIEW_EMAIL;
      const challenge = await service.createEmailOtpChallenge({ email });
      expect(challenge.ok).toBe(true);
      expect(deliveries).toEqual([{ email, code: expect.stringMatching(/^\d{6}$/u) }]);
      if (!challenge.ok) return;

      const session = await service.createSession({
        grantType: 'email_otp',
        challengeToken: challenge.body.challengeToken,
        emailOtpCode: deliveries[0]!.code,
      });
      expect(session).toMatchObject({ ok: true, body: { user: { email } } });
    });

    it('[auth.app-review-identity] 三个平台分别以自己的固定码完成生产登录，互换验证码失败', async () => {
      const deliverOtpEmail = vi.fn();
      const service = createAuthService({ deliverOtpEmail });
      const {
        PRESSAY_IOS_REVIEW_OTP: iosCode,
        PRESSAY_PLAY_REVIEW_OTP: playCode,
        PRESSAY_STORE_REVIEW_HARMONYOS_OTP: harmonyOsCode,
      } = reviewProductionFixture;
      const users = new Set<string>();
      for (const [email, own, others] of [
        [
          reviewProductionFixture.PRESSAY_IOS_REVIEW_EMAIL.toUpperCase(),
          iosCode,
          [playCode, harmonyOsCode],
        ],
        [reviewProductionFixture.PRESSAY_PLAY_REVIEW_EMAIL, playCode, [iosCode, harmonyOsCode]],
        [
          reviewProductionFixture.PRESSAY_STORE_REVIEW_HARMONYOS_EMAIL,
          harmonyOsCode,
          [iosCode, playCode],
        ],
      ] as const) {
        const challenge = await service.createEmailOtpChallenge({ email });
        expect(challenge.ok).toBe(true);
        if (!challenge.ok) return;
        const grant = {
          grantType: 'email_otp' as const,
          challengeToken: challenge.body.challengeToken,
        };
        for (const other of others) {
          expect(await service.createSession({ ...grant, emailOtpCode: other })).toMatchObject({
            ok: false,
            body: { code: 'otp_invalid' },
          });
        }
        const session = await service.createSession({ ...grant, emailOtpCode: own });
        expect(session.ok).toBe(true);
        if (!session.ok) return;
        expect(session.body.user.email).toBe(email.toLowerCase());
        users.add(session.body.user.id);
      }

      expect(users.size).toBe(3);
      expect(deliverOtpEmail).not.toHaveBeenCalled();
    });

    it('[auth.app-review-identity-scoped] 旧审核邮箱走邮件认证，轮换凭据立即使未消费的旧挑战失效', async () => {
      const deliverOtpEmail = vi.fn();
      const service = createAuthService({ deliverOtpEmail });
      const oldEmail = 'retired-review@example.test';

      expect((await service.createEmailOtpChallenge({ email: oldEmail })).ok).toBe(true);
      expect(deliverOtpEmail).toHaveBeenCalledWith(expect.objectContaining({ email: oldEmail }));

      const challenge = await service.createEmailOtpChallenge({
        email: reviewProductionFixture.PRESSAY_IOS_REVIEW_EMAIL,
      });

      expect(challenge.ok).toBe(true);
      if (!challenge.ok) return;
      vi.stubEnv('PRESSAY_IOS_REVIEW_OTP', '000007');
      resetServerEnvForTests();
      const result = await service.createSession({
        grantType: 'email_otp',
        challengeToken: challenge.body.challengeToken,
        emailOtpCode: reviewProductionFixture.PRESSAY_IOS_REVIEW_OTP,
      });

      expect(result.ok).toBe(false);
    });
  });

  it('[auth.first-sign-in-registers] 首次用某个邮箱验证成功即完成注册并签发 session', async () => {
    const email = 'first@pressay.ai';
    const { code, challengeToken } = await issueChallengeFor(email);

    const result = await authService.createSession({
      grantType: 'email_otp',
      challengeToken,
      emailOtpCode: code,
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.body.user.email).toBe(email);
    // The response only delivers identity; settings and preferences are retrieved via GET /v1/me.
    expect(result.body.user).not.toHaveProperty('plan');
    expect(result.body.session.accessToken.length).toBeGreaterThanOrEqual(32);
    // The session has only one token; there is no refreshToken field on the wire.
    expect(result.body.session).not.toHaveProperty('refreshToken');
  });

  it('[auth.otp-wrong-code-rejected] 错误的验证码不签发 session', async () => {
    const email = 'wrong@pressay.ai';
    const { code, challengeToken } = await issueChallengeFor(email);

    const result = await authService.createSession({
      grantType: 'email_otp',
      challengeToken,
      emailOtpCode: codeDifferentFrom(code),
    });

    expect(result.ok).toBe(false);
    if (result.ok) return;

    expect(result.body.code).toBe('otp_invalid');
  });

  it('[auth.otp-single-use] 同一枚验证码不能用第二次', async () => {
    const email = 'replay@pressay.ai';
    const { code, challengeToken: token } = await issueChallengeFor(email);

    const first = await authService.createSession({
      grantType: 'email_otp',
      challengeToken: token,
      emailOtpCode: code,
    });

    expect(first.ok).toBe(true);

    const second = await authService.createSession({
      grantType: 'email_otp',
      challengeToken: token,
      emailOtpCode: code,
    });

    expect(second.ok).toBe(false);
  });

  it('[auth.otp-consumed-replay-expired] 重放已消费的验证码返回 otp_expired，与已过期同形', async () => {
    const email = 'replay-code@pressay.ai';
    const { code, challengeToken: token } = await issueChallengeFor(email);
    const input = { grantType: 'email_otp', challengeToken: token, emailOtpCode: code } as const;

    expect((await authService.createSession(input)).ok).toBe(true);

    const replayed = await authService.createSession(input);

    expect(replayed.ok).toBe(false);
    if (replayed.ok) return;
    // Do not distinguish between "consumed" and "expired": Distinguish the consumption status that will only be disclosed to replayers.
    expect(replayed.status).toBe(400);
    expect(replayed.body.code).toBe('otp_expired');
  });

  it('[auth.otp-limit-rejects-session] 连续输错达到上限后验证码作废，必须重新获取', async () => {
    const email = 'bruteforce@pressay.ai';
    const { code, challengeToken: token } = await issueChallengeFor(email);

    for (let attempt = 0; attempt < 5; attempt += 1) {
      await authService.createSession({
        grantType: 'email_otp',
        challengeToken: token,
        emailOtpCode: codeDifferentFrom(code),
      });
    }

    // Even if the code given this time is correct, it will still be invalid due to exceeding the maximum number of attempts.
    const result = await authService.createSession({
      grantType: 'email_otp',
      challengeToken: token,
      emailOtpCode: code,
    });

    expect(result.ok).toBe(false);
  });

  it('[auth.challenge-token-rejected] 伪造的 challenge token 直接拒绝', async () => {
    const result = await authService.createSession({
      grantType: 'email_otp',
      challengeToken: 'not-a-real-token',
      emailOtpCode: '123456',
    });

    expect(result.ok).toBe(false);
    if (result.ok) return;

    expect(result.status).toBe(400);
    expect(result.body.code).toBe('otp_expired');
  });

  it('[auth.challenge-token-signed] 未签名与被篡改的 challenge token 都不能消费真实挑战的尝试次数', async () => {
    const email = 'unsigned-token@pressay.ai';
    const { code, challengeToken } = await issueChallengeFor(email);

    // Pre-repair state: Anyone can create raw base64url JSON by assembling any email address.
    const unsigned = Buffer.from(
      JSON.stringify({ purpose: 'email-otp-sign-in', email }),
      'utf8',
    ).toString('base64url');
    // Replace the payload with a valid token and keep the original signature.
    const tampered = `${Buffer.from(
      JSON.stringify({
        purpose: 'email-otp-sign-in',
        challengeId: '00000000-0000-4000-8000-000000000000',
        email,
        locale: 'en-US',
        expiresAtMs: Date.now() + 60_000,
      }),
      'utf8',
    ).toString('base64url')}.${challengeToken.slice(challengeToken.indexOf('.') + 1)}`;

    for (const forged of [unsigned, tampered]) {
      const rejected = await authService.createSession({
        grantType: 'email_otp',
        challengeToken: forged,
        emailOtpCode: codeDifferentFrom(code),
      });
      expect(rejected.ok).toBe(false);
      if (rejected.ok) return;
      expect(rejected.body.code).toBe('otp_expired');
    }

    // Key assertion: The attempted forgery never resulted in an attempt count that matched the actual challenge, and the correct code was exchanged as usual.
    const session = await authService.createSession({
      grantType: 'email_otp',
      challengeToken,
      emailOtpCode: code,
    });

    expect(session.ok).toBe(true);
  });

  it('[auth.challenge-token-bound-to-challenge] 旧 token 烧不到随后签发的新挑战，受害者仍能正常登录', async () => {
    const email = 'burn-the-next-challenge@pressay.ai';
    const first = await issueChallengeFor(email);

    // The attacker exhausted all five attempts at the challenge—this is the action used to burn the victim's verification code before the fix.
    for (let attempt = 0; attempt < 5; attempt += 1) {
      await authService.createSession({
        grantType: 'email_otp',
        challengeToken: first.challengeToken,
        emailOtpCode: codeDifferentFrom(first.code),
      });
    }

    // After the challenge is invalidated, the cooling period is lifted, and the victim can immediately obtain a new challenge of their own.
    const second = await issueChallengeFor(email);

    expect(second.challengeToken).not.toBe(first.challengeToken);

    // Old token points to an invalid challenge: cannot exchange with the new code, and no attempts consume the new challenge.
    const withStaleToken = await authService.createSession({
      grantType: 'email_otp',
      challengeToken: first.challengeToken,
      emailOtpCode: second.code,
    });

    expect(withStaleToken.ok).toBe(false);

    const session = await authService.createSession({
      grantType: 'email_otp',
      challengeToken: second.challengeToken,
      emailOtpCode: second.code,
    });

    expect(session.ok).toBe(true);
  });

  it('[auth.otp-resend-cooldown] 冷却期内重复申请不发新码，返回既有挑战与剩余秒数', async () => {
    const email = 'cooldown@pressay.ai';
    // Create the first challenge from the library to obtain plaintext code; the cooling window will start counting from this moment.
    const { code } = await issueChallengeFor(email);

    // The retransmission interval for the response declaration must be the same constant used for cooling determination; they cannot be written separately.
    expect(EMAIL_OTP_RESEND_COOLDOWN_SECONDS).toBe(60);

    const second = await authService.createEmailOtpChallenge({ email });

    expect(second.ok).toBe(true);
    if (!second.ok) return;

    expect(second.body.resendAfterSeconds).toBeGreaterThan(0);
    expect(second.body.resendAfterSeconds).toBeLessThanOrEqual(EMAIL_OTP_RESEND_COOLDOWN_SECONDS);

    // The token returned during the cooling period points to existing challenges: the code from the first email can be used to resume the session.
    const session = await authService.createSession({
      grantType: 'email_otp',
      challengeToken: second.body.challengeToken,
      emailOtpCode: code,
    });

    expect(session.ok).toBe(true);
  });

  it('[auth.otp-delivery-failure-retryable] 明确未接收会释放稳定 job，立即重试复用同 id 与验证码', async () => {
    const email = 'delivery-retry@pressay.ai';
    const deliveries: Array<{
      challengeId: string;
      code: string;
      purpose?: string | undefined;
      locale: string;
    }> = [];
    const service = createAuthService({
      deliverOtpEmail: async ({ challengeId, code, locale, purpose }) => {
        deliveries.push({ challengeId, code, locale, purpose });
        if (deliveries.length === 1) {
          throw new UserVisibleOutboundDeliveryError(
            'retryable',
            new Error('provider confirmed not accepted'),
          );
        }
      },
    });

    const failed = await service.createEmailOtpChallenge({
      email,
      locale: 'zh-CN',
      purpose: 'delete_account',
    });

    expect(failed.ok).toBe(false);
    if (failed.ok) return;

    expect(failed.status).toBe(503);
    expect(failed.body.code).toBe('email_undeliverable');
    expect(await otpRepository.secondsUntilResendAllowed(email)).toBe(0);

    const pending = await database.pool.query<{ id: string; delivery_state: string }>(
      'SELECT id, delivery_state FROM email_otp_challenges WHERE email = $1',
      [email],
    );

    expect(pending.rows).toEqual([{ id: deliveries[0]!.challengeId, delivery_state: 'pending' }]);

    const retried = await service.createEmailOtpChallenge({
      email,
      locale: 'en-US',
      purpose: 'login',
    });

    expect(retried.ok).toBe(true);
    expect(deliveries).toHaveLength(2);
    expect(deliveries[0]).toMatchObject({ locale: 'zh-CN', purpose: 'delete_account' });
    expect(deliveries[1]).toEqual(deliveries[0]);
    expect(await otpRepository.secondsUntilResendAllowed(email)).toBeGreaterThan(0);
  });
});

describe('签发事务', () => {
  it('[auth.session-issuance-atomic] 写会话失败返回 500，验证码未消费且账户未建档，同码重试成功', async () => {
    const email = 'atomic@pressay.ai';
    const { code, challengeToken } = await issueChallengeFor(email);
    const input = { grantType: 'email_otp', challengeToken, emailOtpCode: code } as const;

    await withSessionsTableHidden(async () => {
      const failed = await authService.createSession(input);
      expect(failed.ok).toBe(false);
      if (failed.ok) return;
      expect(failed.status).toBe(500);
      expect(failed.body.code).toBe('internal_error');
      // Three-step transaction: The session is not written, the verification code does not count as a consumption, and the account is not stored in the database.
      expect(await userRepository.findByEmail(email)).toBeNull();
    });

    const retried = await authService.createSession(input);

    expect(retried.ok).toBe(true);
    if (!retried.ok) return;

    expect(retried.body.user.email).toBe(email);
  });
});

describe('session 生命周期', () => {
  it('[auth.logout-revokes-token] 登出后 token 立即失效', async () => {
    const email = 'logout@pressay.ai';
    const { code, challengeToken } = await issueChallengeFor(email);
    const created = await authService.createSession({
      grantType: 'email_otp',
      challengeToken,
      emailOtpCode: code,
    });

    expect(created.ok).toBe(true);
    if (!created.ok) return;

    const token = created.body.session.accessToken;

    expect(await sessionRepository.resolve(token)).not.toBeNull();

    await authService.deleteSession(token);

    expect(await sessionRepository.resolve(token)).toBeNull();
  });
});

it('旧服务端在途任务不改成中性邮件，新申请未指定用途时保持中性', async () => {
  const email = 'legacy-retry@example.com';
  const claim = await otpRepository.claimIssuance(email, 'zh-TW');
  if (claim.kind !== 'send') throw new Error('Expected a new job');
  expect(claim.challenge.purpose).toBeUndefined();
  await otpRepository.releaseDeliveryLease(email, claim.challenge.id);
  const neutral = await otpRepository.claimIssuance(email, 'en-US', 'login');
  expect(neutral).toEqual(claim);
  await database.pool.query(
    'UPDATE email_otp_challenges SET delivery_purpose = NULL WHERE id = $1',
    [claim.challenge.id],
  );
  await otpRepository.releaseDeliveryLease(email, claim.challenge.id);
  const legacy = await otpRepository.claimIssuance(email, 'en-US', 'delete_account');
  expect(legacy).toEqual({ kind: 'send', challenge: { ...claim.challenge, purpose: 'legacy' } });
});
