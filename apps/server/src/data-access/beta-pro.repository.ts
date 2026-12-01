import type { PoolClient } from 'pg';

import { getPool } from '../platform/db/database.js';

/**
 * Beta Pro registration record.
 *
 * Note: Only the presence or absence is recorded. The Pro version is available without limit. Whether it takes effect depends on the deployment switch.
 * `PRESSAY_BETA_PRO_ENABLED` The decision is made uniformly at the adjudication point. This repository does not support read-only mode.
 * Closing the beta version is a configuration flip, not a data migration. Reopening will revert to the original state.
 */
export const betaProRepository = {
  /** Idempotent retrieval: When the first entry is written to `granted_at`, any subsequent retrievals will retain the original row and return to the initial state. */
  async claim(
    userId: string,
    now: Date = new Date(),
    client?: PoolClient,
  ): Promise<{ readonly grantedAt: string }> {
    const db = client ?? getPool();
    await db.query(
      `INSERT INTO beta_pro_grants (user_id, granted_at) VALUES ($1, $2)
       ON CONFLICT (user_id) DO NOTHING`,
      [userId, now],
    );
    const result = await db.query<{ granted_at: Date }>(
      'SELECT granted_at FROM beta_pro_grants WHERE user_id = $1',
      [userId],
    );
    return { grantedAt: result.rows[0]!.granted_at.toISOString() };
  },

  async isGranted(userId: string): Promise<boolean> {
    const result = await getPool().query<{ user_id: string }>(
      'SELECT user_id FROM beta_pro_grants WHERE user_id = $1',
      [userId],
    );
    return result.rows.length > 0;
  },

  async countClaims(): Promise<number> {
    const result = await getPool().query<{ count: string | number }>(
      'SELECT COUNT(*) AS count FROM beta_pro_grants',
    );
    return Number(result.rows[0]?.count ?? 0);
  },
};
