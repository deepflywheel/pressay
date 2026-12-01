import { getPool } from '../../platform/db/database.js';
import { failure, type ServiceFailure } from '../../platform/http/service-result.js';

const REQUESTS_PER_MINUTE = 10;

/** The Stripe entry for the same account shares a natural minute of PostgreSQL, and each HTTP request is counted only once at the entry. */
export async function consumeStripeHttpRequest(userId: string): Promise<ServiceFailure | null> {
  try {
    const result = await getPool().query<{ used: number }>(
      `INSERT INTO billing_http_rate_limits (user_id, minute, used)
       VALUES ($1, date_trunc('minute', now()), 1)
       ON CONFLICT (user_id, minute) DO UPDATE SET used = billing_http_rate_limits.used + 1
       RETURNING used`,
      [userId],
    );
    if (result.rows[0]!.used > REQUESTS_PER_MINUTE) {
      return failure('rate_limited', '账单请求过于频繁', { retryAfterSeconds: 60 });
    }
    return null;
  } catch {
    return failure('upstream_unavailable', '暂时无法核验账单请求频率');
  }
}
