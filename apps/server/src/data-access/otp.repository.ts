import { createHash, createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import type { PoolClient } from 'pg';
import type { DisplayLocale, EmailOtpPurpose } from '@pressay/contracts';
import { getServerEnv } from '../config/env.js';
import { resolvePressayDevTestAccountOtp } from '../modules/auth/dev-account.js';
import { getPool, withTransaction, type DbClient } from '../platform/db/database.js';

/** Verification code validity period. Too short will cause users to resend emails repeatedly during delays, while too long will prolong the window for cracking. */
export const EMAIL_OTP_TTL_SECONDS = 10 * 60;
/** The same verification code can only be tried a maximum number of times. If exceeded, it will be invalidated and a new code will be forced to be sent. */
export const EMAIL_OTP_MAX_ATTEMPTS = 5;
/** Minimum interval between two code generation events. */
export const EMAIL_OTP_RESEND_COOLDOWN_SECONDS = 60;

function codeVerifier(email: string, code: string): string {
  // The key-based verifier prevents database snapshots from enumerating 1 million six-digit codes through offline comparison.
  // Domain separation tags prevent confusion with session signatures or captchas derived from the same auth secret.
  return createHmac('sha256', getServerEnv().authSecret)
    .update('pressay-email-otp-verifier:v1\0')
    .update(email.toLowerCase())
    .update('\0')
    .update(code)
    .digest('hex');
}

function verifierMatches(storedVerifier: string, email: string, code: string): boolean {
  const expected = Buffer.from(storedVerifier, 'hex');
  const actual = Buffer.from(codeVerifier(email, code), 'hex');
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

/** There are only two types of fixed verification codes: the company responsible for Development tests the identity, and the application store that is configured to exist reviews the identity. */
function resolveFixedCode(email: string): string | null {
  const env = getServerEnv();
  return (
    resolvePressayDevTestAccountOtp(email, env) ??
    env.reviewAccounts.get(email.trim().toLowerCase()) ??
    null
  );
}

export interface OtpChallenge {
  readonly id: string;
  readonly code: string;
  readonly locale: DisplayLocale;
  readonly purpose?: EmailOtpPurpose | 'legacy';
}

export type OtpIssuanceClaim =
  | { readonly kind: 'send'; readonly challenge: OtpChallenge }
  | { readonly kind: 'pending' }
  | {
      readonly kind: 'cooldown';
      /** The token issued during the cooling period must point to this existing challenge; otherwise, the code in the first email cannot be used to initiate a session. */
      readonly challengeId: string;
      readonly locale: DisplayLocale;
      readonly secondsUntilResendAllowed: number;
    };

// Two int keys for PostgreSQL advisory lock: the first is isolated in the Pressay OTP namespace.
// The second one is a stable derivative of the first 32 bits of the SHA-256 hash of the normalized email. Hash collisions occur at most in two consecutive emails.
// Prevent the same email from bypassing the mutual exclusion.
const OTP_ISSUANCE_LOCK_NAMESPACE = 0x5053_4159;

function issuanceLockKey(email: string): number {
  return createHash('sha256').update(email).digest().readInt32BE(0);
}

function deliveryLeaseSeconds(): number {
  return Math.ceil(Math.max(30_000, getServerEnv().DF_MAIL_TIMEOUT_MS * 3) / 1000);
}

/**
 * RFC 4226 dynamic truncation applied to a random UUID moving factor.
 *
 * UUID is public persistence identity, but without the deployment secret an attacker cannot derive the six digits.
 * A takeover can reconstruct the identical code, while the database stores only a separately domain-separated,
 * secret-keyed verifier.
 */
function deriveCode(email: string, id: string): string {
  const fixedCode = resolveFixedCode(email);
  if (fixedCode) return fixedCode;
  const digest = createHmac('sha256', getServerEnv().authSecret)
    .update('pressay-email-otp:v1\0')
    .update(email)
    .update('\0')
    .update(id)
    .digest();
  const offset = digest[digest.length - 1]! & 0x0f;
  const binary =
    (((digest[offset]! & 0x7f) << 24) |
      (digest[offset + 1]! << 16) |
      (digest[offset + 2]! << 8) |
      digest[offset + 3]!) >>>
    0;
  return String(binary % 1_000_000).padStart(6, '0');
}

function restoreChallenge(row: {
  id: string;
  email: string;
  code_hash: string;
  delivery_locale: DisplayLocale;
  delivery_purpose: EmailOtpPurpose | 'neutral' | null;
}): OtpChallenge {
  const code = deriveCode(row.email, row.id);
  if (!verifierMatches(row.code_hash, row.email, code)) {
    throw new Error(`OTP job 无法由当前 derivation secret 重建：${row.id}`);
  }
  return {
    id: row.id,
    code,
    locale: row.delivery_locale,
    ...(row.delivery_purpose === 'neutral' ? {} : { purpose: row.delivery_purpose ?? 'legacy' }),
  };
}

async function withIssuanceTransaction<T>(
  email: string,
  run: (normalizedEmail: string, client: PoolClient) => Promise<T>,
): Promise<T> {
  const normalized = email.toLowerCase();
  return withTransaction(async (client) => {
    await client.query('SELECT pg_advisory_xact_lock($1, $2)', [
      OTP_ISSUANCE_LOCK_NAMESPACE,
      issuanceLockKey(normalized),
    ]);
    return run(normalized, client);
  });
}

async function resendCooldown(
  email: string,
  db: DbClient,
): Promise<{
  readonly id: string;
  readonly locale: DisplayLocale;
  readonly seconds: number;
} | null> {
  const result = await db.query<{
    id: string;
    created_at: Date;
    database_now: Date;
    delivery_locale: DisplayLocale;
  }>(
    `SELECT id, created_at, delivery_locale, clock_timestamp() AS database_now
     FROM email_otp_challenges
     WHERE email = $1
       AND consumed_at IS NULL
       AND delivery_state = 'delivered'
       AND expires_at > clock_timestamp()
     ORDER BY created_at DESC LIMIT 1`,
    [email],
  );
  const row = result.rows[0];
  if (!row) return null;

  const elapsedSeconds = (row.database_now.getTime() - row.created_at.getTime()) / 1000;
  const remaining = Math.ceil(EMAIL_OTP_RESEND_COOLDOWN_SECONDS - elapsedSeconds);
  return {
    id: row.id,
    locale: row.delivery_locale,
    seconds: remaining > 0 ? remaining : 0,
  };
}

async function insertChallenge(
  email: string,
  client: PoolClient,
  deliveryState: 'pending' | 'delivered',
  locale: DisplayLocale,
  purpose?: EmailOtpPurpose,
): Promise<OtpChallenge> {
  const id = randomUUID();
  const code = deriveCode(email, id);
  // Mail Package attempts up to twice by default; claim lease takes three times the single timeout of the provider and at least 30 seconds.
  // Overlapping delivery and backoff. If the process crashes during delivery, other instances can reissue the lease after it expires.
  const leaseSeconds = deliveryLeaseSeconds();
  // The validity period is only one copy of EMAIL_OTP_TTL_SECONDS; SQL interpolates from a constant (pg-mem does not recognize make_interval).
  // No second handwritten duration value is allowed, and there should be no drift from the TS side.
  await client.query(
    `INSERT INTO email_otp_challenges
       (id, email, code_hash, attempts, expires_at, consumed_at, delivery_state,
        delivery_locale, delivery_purpose, delivery_lease_expires_at, created_at)
     VALUES (
       $1, $2, $3, 0,
       clock_timestamp() + INTERVAL '${EMAIL_OTP_TTL_SECONDS} seconds',
       NULL, $4, $5, $6,
       CASE WHEN $4 = 'pending'
         THEN clock_timestamp() + INTERVAL '${leaseSeconds} seconds'
         ELSE NULL
       END,
       clock_timestamp()
     )`,
    [id, email, codeVerifier(email, code), deliveryState, locale, purpose ?? 'neutral'],
  );
  return { id, code, locale, ...(purpose ? { purpose } : {}) };
}

/**
 * Atomic receipt of the issuance sovereignty for the same email.
 *
 * Advisory Xact Lock only covers the cooling judgment and claim writing within the database. The lock is released upon transaction commit; applicable to SMTP, etc.
 * During external I/O, do not hold PoolClient. Persist the pending state so that other instances can see the in-transit delivery, partial unique.
 * The index serves as the final structural constraint, ensuring that each mailbox contains at most one unconsumed challenge.
 */
async function claimIssuance(
  email: string,
  requestedLocale: DisplayLocale,
  requestedPurpose?: EmailOtpPurpose,
): Promise<OtpIssuanceClaim> {
  return withIssuanceTransaction(email, async (normalized, client) => {
    const cooldown = await resendCooldown(normalized, client);
    if (cooldown && cooldown.seconds > 0) {
      return {
        kind: 'cooldown',
        challengeId: cooldown.id,
        locale: cooldown.locale,
        secondsUntilResendAllowed: cooldown.seconds,
      };
    }

    const pending = await client.query<{
      id: string;
      email: string;
      code_hash: string;
      delivery_locale: DisplayLocale;
      delivery_purpose: EmailOtpPurpose | 'neutral' | null;
      lease_active: boolean;
    }>(
      `SELECT id, email, code_hash, delivery_locale, delivery_purpose,
              delivery_lease_expires_at > clock_timestamp() AS lease_active
       FROM email_otp_challenges
       WHERE email = $1
         AND consumed_at IS NULL
         AND delivery_state = 'pending'
         AND expires_at > clock_timestamp()
       ORDER BY created_at DESC LIMIT 1
       FOR UPDATE`,
      [normalized],
    );
    const pendingRow = pending.rows[0];
    if (pendingRow) {
      if (pendingRow.lease_active) return { kind: 'pending' };
      const leaseSeconds = deliveryLeaseSeconds();
      await client.query(
        `UPDATE email_otp_challenges
         SET delivery_lease_expires_at =
           clock_timestamp() + INTERVAL '${leaseSeconds} seconds'
         WHERE id = $1`,
        [pendingRow.id],
      );
      return { kind: 'send', challenge: restoreChallenge(pendingRow) };
    }

    await client.query(
      `UPDATE email_otp_challenges
       SET consumed_at = clock_timestamp()
       WHERE email = $1 AND consumed_at IS NULL`,
      [normalized],
    );
    return {
      kind: 'send',
      challenge: await insertChallenge(
        normalized,
        client,
        'pending',
        requestedLocale,
        requestedPurpose,
      ),
    };
  });
}

/**
 * Challenge involves locating the `challengeId` marked by the token, rather than simply "the latest delivered email".
 *
 * The difference lies in the attribution of the attempted budget: when located by email address, anyone holding any token can consume the victim.
 * There are five chances to succeed in this challenge. When locating by ID, only one token can be used to “burn” the challenge that it refers to.
 * `email` Still compare together—the ID is a UUID that cannot be guessed, but both must be valid for consumption to be allowed.
 */
async function consumeLocked(
  challengeId: string,
  email: string,
  code: string,
  client: PoolClient,
): Promise<{ ok: true } | { ok: false; reason: 'invalid' | 'expired' }> {
  const normalized = email.toLowerCase();
  const result = await client.query<{
    id: string;
    code_hash: string;
    attempts: number;
    expires_at: Date;
    expired: boolean;
  }>(
    `SELECT id, code_hash, attempts, expires_at,
            expires_at <= clock_timestamp() AS expired
     FROM email_otp_challenges
     WHERE id = $1 AND email = $2 AND consumed_at IS NULL AND delivery_state = 'delivered'
     FOR UPDATE`,
    [challengeId, normalized],
  );
  const row = result.rows[0];

  if (!row) return { ok: false, reason: 'expired' };
  if (row.expired) return { ok: false, reason: 'expired' };

  if (!verifierMatches(row.code_hash, normalized, code)) {
    const attempts = Number(row.attempts) + 1;
    if (attempts >= EMAIL_OTP_MAX_ATTEMPTS) {
      await client.query(
        'UPDATE email_otp_challenges SET attempts = $1, consumed_at = clock_timestamp() WHERE id = $2',
        [attempts, row.id],
      );
      return { ok: false, reason: 'expired' };
    }
    await client.query('UPDATE email_otp_challenges SET attempts = $1 WHERE id = $2', [
      attempts,
      row.id,
    ]);
    return { ok: false, reason: 'invalid' };
  }

  // After rotation or retirement, old fixed codes cannot be exchanged even if they pass the summary verification at the time of issuance.
  if (!verifierMatches(row.code_hash, normalized, deriveCode(normalized, challengeId))) {
    return { ok: false, reason: 'expired' };
  }

  // Row locking causes concurrent requests with the same correct verification code to be serialized; only the first request can see the unconsumed rows.
  await client.query(
    'UPDATE email_otp_challenges SET consumed_at = clock_timestamp() WHERE id = $1',
    [row.id],
  );
  return { ok: true };
}

export const otpRepository = {
  /** How many seconds remain until the next code generation; 0 indicates immediate generation. */
  async secondsUntilResendAllowed(email: string): Promise<number> {
    return (await resendCooldown(email.toLowerCase(), getPool()))?.seconds ?? 0;
  },

  claimIssuance,

  /** The provider converts the pending claim into a redeemable challenge with a 60-second cooldown after acceptance. */
  async markDelivered(email: string, id: string): Promise<void> {
    await withIssuanceTransaction(email, async (normalized, client) => {
      const result = await client.query(
        `UPDATE email_otp_challenges
         SET delivery_state = 'delivered', delivery_lease_expires_at = NULL
         WHERE id = $1 AND consumed_at IS NULL AND delivery_state = 'pending'`,
        [id],
      );
      if ((result.rowCount ?? 0) !== 1) {
        const delivered = await client.query(
          `SELECT 1 FROM email_otp_challenges
           WHERE id = $1 AND email = $2 AND delivery_state = 'delivered'`,
          [id, normalized],
        );
        if ((delivered.rowCount ?? 0) !== 1) {
          throw new Error(`OTP 投递 claim 已失效：${id}`);
        }
      }
    });
  },

  /** Not explicitly accepted by the provider: The original job is retained, and only the lease is released for immediate retry with the same key. */
  async releaseDeliveryLease(email: string, id: string): Promise<void> {
    await withIssuanceTransaction(email, async (_normalized, client) => {
      await client.query(
        `UPDATE email_otp_challenges
         SET delivery_lease_expires_at = clock_timestamp()
         WHERE id = $1 AND consumed_at IS NULL AND delivery_state = 'pending'`,
        [id],
      );
    });
  },

  /**
   * Verify and consume in one go. Return the failure reason instead of a boolean value, so that the upper level can receive a distinguishable prompt.
   * When a transaction client is passed in, the consumption occurs during the subsequent establishment of the session. If the session write fails, the verification code will not be considered as a consumption.
   */
  async consume(
    input: { readonly challengeId: string; readonly email: string; readonly code: string },
    client?: PoolClient,
  ): Promise<{ ok: true } | { ok: false; reason: 'invalid' | 'expired' }> {
    const { challengeId, email, code } = input;
    if (client) return consumeLocked(challengeId, email, code, client);
    return withTransaction((transactionClient) =>
      consumeLocked(challengeId, email, code, transactionClient),
    );
  },
};
