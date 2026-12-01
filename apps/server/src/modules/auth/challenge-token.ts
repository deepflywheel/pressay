import { createHmac, timingSafeEqual } from 'node:crypto';

import { normalizeDisplayLocaleOrDefault, type DisplayLocale } from '@pressay/contracts';

import { getServerEnv } from '../../config/env.js';

/**
 * Challenge token: The **exchange capability** of a single verification challenge, not an identity credential.
 *
 * It was once an unencrypted base64url JSON, only carrying an email address—so anyone could forge one for any email address.
 * Use it to consume the number of attempts the email currently challenges. If there are five incorrect codes, the challenge is invalidated (`EMAIL_OTP_MAX_ATTEMPTS`).
 * Therefore, the ability to forge equals 'permanent denial of service for any known email address': every time a victim receives a verification code.
 * It was burned by a third party within milliseconds. "Security is guaranteed by the CAPTCHA itself" only covers "whether it can impersonate the session".
 * Did not cover the "attempt to dominate others' budgets".
 *
 * Now two properties are guaranteed by structure:
 * - **Signature**: The payload is deployed with a Secret HMAC, ensuring that forgery and tampering are rejected at the decoding stage.
 * - **Bind specific challenges**: The token carries `challengeId`, and consumption is performed by locating the challenge row based on this ID, rather than "the latest one in that email".
 *   The attacker's weapon, a old challenge they created, cannot burn the new challenge issued by the victim.
 *
 * Combining both provides the victim with a protected window: the attacker must apply for a new challenge again if they want to continue the attack.
 * The code sent via the same email has a 60-second cooldown, and this window is sufficient for a single normal code input.
 *
 * The client always treats it as an opaque string and never decodes it, so the encoding/decoding only exists on the server side.
 * No further access to the contract package that can be imported by a browser.
 */

const CHALLENGE_PURPOSE = 'email-otp-sign-in' as const;
export type ChallengePurpose = typeof CHALLENGE_PURPOSE;

/** Domain separation tags: The same auth secret also generates OTP and its verifier, and these three cannot be substituted for each other. */
const SIGNATURE_LABEL = 'pressay-challenge-token:v1\0';

/** The validity period of the token itself. The `expires_at` in the challenge row of the database remains the authoritative criterion; this is just a preliminary conclusion. */
const CHALLENGE_TOKEN_TTL_MS = 10 * 60_000;

export interface ChallengeTokenPayload {
  readonly purpose: ChallengePurpose;
  /** This token can and must only be used to exchange challenge tickets. */
  readonly challengeId: string;
  readonly email: string;
  readonly locale: DisplayLocale;
}

interface SignedPayload extends ChallengeTokenPayload {
  /** epoch milliseconds. */
  readonly expiresAtMs: number;
}

function sign(encodedPayload: string): string {
  return createHmac('sha256', getServerEnv().authSecret)
    .update(SIGNATURE_LABEL)
    .update(encodedPayload)
    .digest('base64url');
}

function signatureMatches(encodedPayload: string, presented: string): boolean {
  const expected = Buffer.from(sign(encodedPayload), 'base64url');
  const actual = Buffer.from(presented, 'base64url');
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

export function encodeChallengeToken(input: {
  readonly challengeId: string;
  readonly email: string;
  readonly locale: DisplayLocale;
  readonly now?: number;
}): string {
  const payload: SignedPayload = {
    purpose: CHALLENGE_PURPOSE,
    challengeId: input.challengeId,
    email: input.email,
    locale: input.locale,
    expiresAtMs: (input.now ?? Date.now()) + CHALLENGE_TOKEN_TTL_MS,
  };
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  return `${encoded}.${sign(encoded)}`;
}

/**
 * Decode and verify signatures. If any step fails, return null. The caller is uniformly translated as `otp_expired`.
 * Distinguishing between "wrong signature" and "no challenge" only tells the attacker which half he guessed correctly.
 */
export function decodeChallengeToken(
  token: string,
  now = Date.now(),
): ChallengeTokenPayload | null {
  const separator = token.indexOf('.');
  if (separator < 1 || separator === token.length - 1) return null;
  const encoded = token.slice(0, separator);
  const signature = token.slice(separator + 1);
  if (!signatureMatches(encoded, signature)) return null;

  let decoded: unknown;
  try {
    decoded = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'));
  } catch {
    return null;
  }
  if (typeof decoded !== 'object' || decoded === null) return null;

  const { purpose, challengeId, email, locale, expiresAtMs } = decoded as Partial<SignedPayload>;
  if (purpose !== CHALLENGE_PURPOSE) return null;
  if (typeof challengeId !== 'string' || challengeId.length === 0) return null;
  if (typeof email !== 'string' || email.length === 0) return null;
  if (typeof expiresAtMs !== 'number' || !Number.isFinite(expiresAtMs) || expiresAtMs <= now) {
    return null;
  }
  return {
    purpose,
    challengeId,
    email: email.trim().toLowerCase(),
    locale: normalizeDisplayLocaleOrDefault(locale),
  };
}
