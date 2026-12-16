import {
  hasBillingDeletionIntent,
  recordBillingDeletionIntent,
  prepareBillingAccountDeletion,
} from '../billing/index.js';
import {
  oauthRepository,
  saveLegalAcceptance,
  OAuthProofError,
} from '../../data-access/oauth.repository.js';
import type { LegalAcceptance } from '@pressay/contracts';
import { setTimeout as wait } from 'node:timers/promises';

import {
  normalizeDisplayLocaleOrDefault,
  type AuthSession,
  type AuthUser,
  type CreateAuthSessionResponse,
  type CreateEmailOtpChallengeResponse,
  type DisplayLocale,
  type SessionGrantBody,
} from '@pressay/contracts';
import { getServerEnv } from '../../config/env.js';
import {
  EMAIL_OTP_RESEND_COOLDOWN_SECONDS,
  EMAIL_OTP_TTL_SECONDS,
  otpRepository,
} from '../../data-access/otp.repository.js';
import { handoffTicketRepository } from '../../data-access/handoff-ticket.repository.js';
import { hashToken, sessionRepository } from '../../data-access/session.repository.js';
import { toAuthUser, userRepository } from '../../data-access/user.repository.js';
import { sendOtpEmail } from '../../integrations/email/otp-mailer.js';
import { hasAdminQualification } from '../../platform/auth/admin-access.js';
import { withTransaction } from '../../platform/db/database.js';
import { logServerEvent } from '../../platform/logger.js';
import { UserVisibleOutboundDeliveryError } from '../../platform/user-visible-outbound.js';
import { decodeChallengeToken, encodeChallengeToken } from './challenge-token.js';
import { resolvePressayDevTestAccountOtp } from './dev-account.js';
import {
  failure,
  internalFailure,
  type NoContentServiceResult,
  type ServiceResult,
} from '../../platform/http/service-result.js';

/** The longest waiting time for delivery to the same email address. If the timeout occurs, a 503 error is returned. At that point, either the delivery has been completed (next request will hit the cooldown), or the lease can be taken over. */
const PENDING_WAIT_BUDGET_MS = 5_000;

/** Session internal ID not sent over the wire: The client only needs a token and an expiration time. */
function toAuthSession(session: { token: string; expiresAt: string }): AuthSession {
  return {
    accessToken: session.token,
    expiresAt: session.expiresAt,
  };
}

/**
 * Issuing path: Shared between `POST /v1/auth/sessions` and `POST /v1/auth/website-sessions`.
 *
 * Consume verification code, establish account, and write session in the same transaction: if any step fails to store, perform a full rollback.
 * No half-constructed states such as "Verification code has been consumed but there is no session" or "Account has been created but there is no session" will occur.
 * Failure in verification of verification code (incorrect code, expired) is not an exception but a normal return. The attempt count will be submitted as usual.
 */
async function exchangeEmailOtpForSession(
  challengeId: string,
  email: string,
  emailOtpCode: string,
  legalAcceptance?: LegalAcceptance,
  adminScope = false,
): Promise<ServiceResult<CreateAuthSessionResponse>> {
  const env = getServerEnv();
  try {
    return await withTransaction(async (client) => {
      const consumed = await otpRepository.consume(
        { challengeId, email, code: emailOtpCode },
        client,
      );
      if (!consumed.ok) {
        return consumed.reason === 'expired'
          ? failure('otp_expired', '验证码已过期，请重新获取')
          : failure('otp_invalid', '验证码不正确');
      }
      const user = await userRepository.findOrCreateByEmail(email, client);
      if (legalAcceptance) await saveLegalAcceptance(client, user.id, legalAcceptance);
      const createSession = adminScope ? sessionRepository.createAdmin : sessionRepository.create;
      const session = await createSession(
        user.id,
        env.AUTH_SESSION_TTL_SECONDS,
        client,
        'email_otp',
      );
      logServerEvent('info', {
        eventName: 'auth.session.created',
      });
      return { ok: true, body: { session: toAuthSession(session), user: toAuthUser(user) } };
    });
  } catch (error) {
    logServerEvent('error', { eventName: 'auth.session.create_failed', error });
    return internalFailure('登录失败，请稍后重试');
  }
}

/**
 * Website ticket: The exchange and issuance processes are conducted within the same transaction. The lines of the ticket are deleted within the same statement.
 * Concurrent replay can only be obtained once. The ticket does not exist, has expired, or has been exchanged. These are the same issues for the client—the link is invalid. Please refer to the website for more details.
 */
async function exchangeHandoffTicketForSession(
  ticket: string,
  codeVerifier?: string,
): Promise<ServiceResult<CreateAuthSessionResponse>> {
  const env = getServerEnv();
  try {
    return await withTransaction(async (client) => {
      const grant = await handoffTicketRepository.redeem(ticket, new Date(), client, codeVerifier);
      const user = grant ? await userRepository.findById(grant.user_id, client) : null;
      if (!user) return failure('invalid_request', '唤起链接已失效，请回到官网重新点击');
      const session = await sessionRepository.create(
        user.id,
        env.AUTH_SESSION_TTL_SECONDS,
        client,
        grant?.auth_method,
      );
      logServerEvent('info', { eventName: 'auth.session.created' });
      return { ok: true, body: { session: toAuthSession(session), user: toAuthUser(user) } };
    });
  } catch (error) {
    logServerEvent('error', { eventName: 'auth.session.create_failed', error });
    return internalFailure('登录失败，请稍后重试');
  }
}

function decodeEmailOtpChallenge(
  input: Extract<SessionGrantBody, { grantType: 'email_otp' }>,
):
  | { readonly challengeId: string; readonly email: string; readonly locale: DisplayLocale }
  | ServiceResult<never> {
  const payload = decodeChallengeToken(input.challengeToken);
  if (!payload) {
    // Failure to verify signature, misuse of purpose, expiration, and "Challenge does not exist" are the same for the client.
    // Distinguish only what the forger can guess correctly.
    return failure('otp_expired', '登录请求已失效，请重新获取验证码');
  }
  return { challengeId: payload.challengeId, email: payload.email, locale: payload.locale };
}

export function createAuthService(
  dependencies: { readonly deliverOtpEmail?: typeof sendOtpEmail } = {},
) {
  const deliverOtpEmail = dependencies.deliverOtpEmail ?? sendOtpEmail;
  return {
    async createEmailOtpChallenge(input: {
      email: string;
      locale?: DisplayLocale | undefined;
    }): Promise<ServiceResult<CreateEmailOtpChallengeResponse>> {
      const email = input.email.trim().toLowerCase();
      const locale = normalizeDisplayLocaleOrDefault(input.locale);

      // Each round, only short tasks are received/observed; no PoolClient is occupied during email network waiting periods.
      // Same-mail waiting index backoff polling: Reuses cooling after success, and immediately takes over with the original job if no response is received.
      // Pending with a hard upper bound: Pending indicates that another request is in progress, and this request is merely a concurrent duplicate of the same mailbox.
      // Unlimited waiting time can cause a deadlocked lease to keep all requests for that mailbox connected to the server, thereby becoming a powerful tool for carrying out DoS attacks.
      let pendingPollMilliseconds = 25;
      const pendingWaitDeadline = Date.now() + PENDING_WAIT_BUDGET_MS;
      for (;;) {
        const issuance = await otpRepository.claimIssuance(email, locale);
        if (issuance.kind === 'pending') {
          if (Date.now() >= pendingWaitDeadline) {
            return failure('email_undeliverable', '验证码正在发送，请稍后重试');
          }
          await wait(pendingPollMilliseconds);
          pendingPollMilliseconds = Math.min(pendingPollMilliseconds * 2, 250);
          continue;
        }
        if (issuance.kind === 'cooldown') {
          // Cooling is not an error: The cooling window is always shorter than the verification code validity period. At this moment, there must be a redeemable code under your email account.
          // Return to the same successful response, the client will continue to enter the code page and countdown the remaining seconds, without creating a new challenge or sending an email.
          return {
            ok: true,
            body: {
              challengeToken: encodeChallengeToken({
                challengeId: issuance.challengeId,
                email,
                locale: issuance.locale,
              }),
              resendAfterSeconds: issuance.secondsUntilResendAllowed,
            },
          };
        }

        const challenge = issuance.challenge;
        const env = getServerEnv();
        const devTestAccount = resolvePressayDevTestAccountOtp(email, env) !== null;
        const appReviewAccount = env.reviewAccounts.has(email);

        if (!devTestAccount && !appReviewAccount) {
          try {
            await deliverOtpEmail({
              challengeId: challenge.id,
              email,
              code: challenge.code,
              locale: challenge.locale,
              ttlMinutes: Math.round(EMAIL_OTP_TTL_SECONDS / 60),
            });
          } catch (error) {
            logServerEvent('error', {
              eventName: 'auth.email_otp.delivery_failed',
              error,
            });
            if (
              error instanceof UserVisibleOutboundDeliveryError &&
              error.disposition === 'retryable'
            ) {
              try {
                await otpRepository.releaseDeliveryLease(email, challenge.id);
              } catch (releaseError) {
                logServerEvent('error', {
                  eventName: 'auth.email_otp.delivery_lease_release_failed',
                  error: releaseError,
                });
                return internalFailure('验证码发送失败，请稍后重试');
              }
              return failure('email_undeliverable', '验证码发送失败，请稍后重试');
            }
            if (
              !(error instanceof UserVisibleOutboundDeliveryError) ||
              error.disposition !== 'uncertain'
            ) {
              return internalFailure('验证码发送失败，请稍后重试');
            }
            // at-most-once: Never call the provider again when the result is uncertain. The same job is conservatively considered delivered.
            // If delivered, users can redeem immediately; if not delivered, a new job can be requested after 60 seconds.
            logServerEvent('warn', {
              eventName: 'auth.email_otp.delivery_uncertain_assumed_accepted',
            });
          }
        }

        try {
          await otpRepository.markDelivered(email, challenge.id);
        } catch (error) {
          logServerEvent('error', {
            eventName: 'auth.email_otp.delivery_finalize_failed',
            error,
          });
          // The finalize failed and could not leave an active lease: This will cause all subsequent applications for the same mailbox to enter a waiting state.
          // The waiters after release immediately take over with the original job and original idempotent key; when the provider accepts, the Mail packet returns the original result.
          try {
            await otpRepository.releaseDeliveryLease(email, challenge.id);
          } catch (releaseError) {
            logServerEvent('error', {
              eventName: 'auth.email_otp.delivery_lease_release_failed',
              error: releaseError,
            });
          }
          return internalFailure('验证码发送失败，请稍后重试');
        }

        return {
          ok: true,
          body: {
            challengeToken: encodeChallengeToken({
              challengeId: challenge.id,
              email,
              locale: challenge.locale,
            }),
            resendAfterSeconds: EMAIL_OTP_RESEND_COOLDOWN_SECONDS,
          },
        };
      }
    },

    /**
     * Closeout second confirmation reuse login challenge: Only recognizes the challenge directed to the session account email.
     * All other email addresses are treated as invalid and not consumed; paid accounts undergo persistent verification of intent first, and then atomic deletion is performed after confirming the termination of renewal charges.
     */
    async confirmAccountDeletion(input: {
      account: { readonly id: string; readonly email: string };
      challengeToken: string;
      emailOtpCode: string;
      proofSession?: string;
    }): Promise<NoContentServiceResult> {
      try {
        const existingIntent = await hasBillingDeletionIntent(input.account.id);
        if (!existingIntent) {
          const payload = input.proofSession ? null : decodeChallengeToken(input.challengeToken);
          const accountEmail = input.account.email.trim().toLowerCase();
          if (!input.proofSession && (!payload || payload.email !== accountEmail)) {
            return failure('otp_expired', '删除确认已失效，请重新获取验证码');
          }
          const verified = await withTransaction(async (client) => {
            const state = await userRepository.lockAccountDeletion(input.account.id, client);
            if (!state.exists) return { ok: true as const, deleted: true };
            if (
              state.hasBillingAccount &&
              (await hasBillingDeletionIntent(input.account.id, client))
            ) {
              return { ok: true as const, deleted: false };
            }
            const consumed = input.proofSession
              ? {
                  ok:
                    (
                      await client.query(
                        `UPDATE sessions SET deletion_hash=NULL,deletion_expires_at=NULL WHERE user_id=$1 AND token_hash=$2 AND deletion_hash=$3 AND deletion_expires_at>clock_timestamp() AND expires_at>clock_timestamp()`,
                        [
                          input.account.id,
                          hashToken(input.proofSession),
                          hashToken(input.challengeToken),
                        ],
                      )
                    ).rowCount === 1,
                  reason: 'expired',
                }
              : await otpRepository.consume(
                  {
                    challengeId: payload!.challengeId,
                    email: accountEmail,
                    code: input.emailOtpCode,
                  },
                  client,
                );
            if (!consumed.ok) return { ok: false as const, reason: consumed.reason };
            if (!state.hasBillingAccount) {
              await userRepository.deleteAccount(input.account.id, client);
              return { ok: true as const, deleted: true };
            }
            await recordBillingDeletionIntent(input.account.id, input.challengeToken, client);
            return { ok: true as const, deleted: false };
          });
          if (!verified.ok)
            return verified.reason === 'expired'
              ? failure('otp_expired', '验证码已过期，请重新获取')
              : failure('otp_invalid', '验证码不正确');
          if (verified.deleted) {
            logServerEvent('info', { eventName: 'account.deleted' });
            return { ok: true, body: null };
          }
        }
        // The deletion intent is confirmed to be retained permanently; external requests do not occupy database locks; accounts or sessions will not be deleted if the result is unknown.
        let ready: boolean;
        try {
          ready = await prepareBillingAccountDeletion(input.account.id);
        } catch {
          return failure('upstream_unavailable', '订阅停止尚未确认，请稍后重试');
        }
        if (!ready) return failure('upstream_unavailable', '订阅停止尚未确认，请稍后重试');
        await userRepository.deleteAccount(input.account.id);
        logServerEvent('info', { eventName: 'account.deleted' });
        return { ok: true, body: null };
      } catch (error) {
        logServerEvent('error', { eventName: 'account.delete_failed', error });
        return internalFailure('删除账户失败，请稍后重试');
      }
    },

    /** The management qualification pre-determination, credential verification, and management session issuance are completed in the same transaction. */
    async createAdminSession(
      input: Extract<SessionGrantBody, { grantType: 'email_otp' }>,
    ): Promise<ServiceResult<CreateAuthSessionResponse>> {
      const decoded = decodeEmailOtpChallenge(input);
      if ('ok' in decoded) return decoded;
      const env = getServerEnv();
      if (!hasAdminQualification(decoded.email, env))
        return failure('forbidden', '没有 Admin 权限');
      return exchangeEmailOtpForSession(
        decoded.challengeId,
        decoded.email,
        input.emailOtpCode,
        input.legalAcceptance,
        true,
      );
    },

    /**
     * GrantType: email_otp, google_oauth, handoff_ticket; a new login method has been added in this extension branch, no new paths have been added.
     * Both Bearer and website Cookies use the same function—what the contract refers to as "the same issuance transaction".
     * It must be literally the same code. Two isomorphic copies will allow any new branches to be accidentally overlooked without being corrected.
     */
    async createSession(
      input: SessionGrantBody,
      client: 'web' | 'desktop' = 'desktop',
      origin?: string,
    ): Promise<ServiceResult<CreateAuthSessionResponse>> {
      if (input.grantType === 'handoff_ticket') {
        // The website already has a Cookie session, so there is no reason to switch tickets for Cookies; refuse and do not consume tickets.
        if (client === 'web') return failure('invalid_request', '唤起票据只签发桌面会话');
        return exchangeHandoffTicketForSession(input.ticket, input.codeVerifier);
      }
      if (input.grantType === 'google_oauth' || input.grantType === 'apple_oauth') {
        try {
          return {
            ok: true,
            body: await oauthRepository.complete(
              input.ticket,
              input.codeVerifier,
              client,
              origin,
              input.grantType === 'apple_oauth' ? 'apple' : 'google',
            ),
          };
        } catch (error) {
          if (
            error instanceof OAuthProofError ||
            (error && typeof error === 'object' && 'code' in error && error.code === '23505')
          )
            return failure('invalid_request', 'Google 登录请求已失效，请重试');
          return internalFailure('登录失败，请稍后重试');
        }
      }
      const decoded = decodeEmailOtpChallenge(input);
      if ('ok' in decoded) return decoded;
      return exchangeEmailOtpForSession(
        decoded.challengeId,
        decoded.email,
        input.emailOtpCode,
        input.legalAcceptance,
      );
    },

    async deleteSession(token: string): Promise<NoContentServiceResult> {
      await sessionRepository.revoke(token);
      return { ok: true, body: null };
    },
  };
}

export const authService = createAuthService();

export type { AuthUser };
