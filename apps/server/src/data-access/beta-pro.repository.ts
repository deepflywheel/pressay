import { getPool } from '../platform/db/database.js';

/** Historical claims are read-only and never grant access. */
export const betaProRepository = {
  async countClaims(): Promise<number> {
    const result = await getPool().query<{ count: string | number }>(
      'SELECT COUNT(*) AS count FROM beta_pro_grants',
    );
    return Number(result.rows[0]?.count ?? 0);
  },
};
