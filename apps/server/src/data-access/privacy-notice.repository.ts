import { DISPLAY_LOCALE_SCHEMA, type DisplayLocale } from '@pressay/contracts';
import { getPool } from '../platform/db/database.js';

// A release operator pages through the users present when the policy went live.
// Reading recipients must never create or upgrade legal acceptances.
export async function privacyNoticeRecipients(
  before: Date,
  after: string | null,
  excluded: readonly string[],
) {
  const result = await getPool().query<{ id: string; email: string; locale: string | null }>(
    `
    SELECT u.id, u.email, COALESCE(p.locale, (
      SELECT a.locale FROM legal_acceptances a WHERE a.user_id = u.id
      ORDER BY a.accepted_at DESC, a.id DESC LIMIT 1
    )) AS locale
    FROM users u LEFT JOIN user_preferences p ON p.user_id = u.id
    WHERE u.created_at < $1 AND ($2::uuid IS NULL OR u.id > $2)
      AND NOT (u.email = ANY($3::text[])) AND u.email NOT LIKE '%.test'
    ORDER BY u.id LIMIT 100`,
    [before, after, excluded],
  );
  return result.rows.map((row) => ({
    id: row.id,
    email: row.email,
    locale: DISPLAY_LOCALE_SCHEMA.safeParse(row.locale).data ?? ('en-US' as const),
  }));
}

// A claim outlives the mail transport's 24-hour deduplication window. Never retry an
// unresolved claim automatically: the process may have stopped after provider acceptance.
export async function claimPrivacyNotice(
  user: { id: string; email: string; locale: DisplayLocale },
  version: string,
) {
  const pool = getPool();
  const result = await pool.query(
    `INSERT INTO privacy_notice_deliveries(user_id, policy_version, locale)
     SELECT id, $2, $3 FROM users WHERE id = $1 AND email = $4
     ON CONFLICT (user_id,policy_version) DO NOTHING`,
    [user.id, version, user.locale, user.email],
  );
  if (result.rowCount === 1) return true;
  const pending = await pool.query(
    `SELECT 1 FROM privacy_notice_deliveries
     WHERE user_id = $1 AND policy_version = $2 AND provider_accepted_at IS NULL`,
    [user.id, version],
  );
  if (pending.rowCount)
    throw new Error('Reconcile this notice with the mail provider before continuing.');
  return false;
}

export async function markPrivacyNoticeAccepted(userId: string, version: string) {
  await getPool().query(
    `UPDATE privacy_notice_deliveries SET provider_accepted_at = clock_timestamp()
     WHERE user_id = $1 AND policy_version = $2 AND provider_accepted_at IS NULL`,
    [userId, version],
  );
}
