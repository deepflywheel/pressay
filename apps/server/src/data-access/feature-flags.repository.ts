import { randomUUID } from 'node:crypto';

import type { InferEndpointResponse, replaceAdminFeatureFlagContract } from '@pressay/contracts';

import { getPool, withTransaction } from '../platform/db/database.js';

type Flag = InferEndpointResponse<typeof replaceAdminFeatureFlagContract>;

export async function readFeatureFlag(key: Flag['key']): Promise<boolean> {
  const result = await getPool().query<{ enabled: boolean }>(
    'SELECT enabled FROM feature_flags WHERE key = $1',
    [key],
  );
  return result.rows[0]?.enabled === true;
}

export async function replaceFeatureFlag(
  next: Flag,
  actor: { id: string; email: string },
  reason: string,
): Promise<void> {
  await withTransaction(async (client) => {
    const current = await client.query<{ enabled: boolean }>(
      'SELECT enabled FROM feature_flags WHERE key = $1 FOR UPDATE',
      [next.key],
    );
    const previous = current.rows[0];
    if (!previous) throw new Error(`feature_flags 缺少已登记的开关 ${next.key}`);
    if (previous.enabled === next.enabled) return;
    await client.query('UPDATE feature_flags SET enabled = $2 WHERE key = $1', [
      next.key,
      next.enabled,
    ]);
    await client.query(
      `INSERT INTO admin_audit_logs
        (id, actor_user_id, actor_email, target_user_id, target_email, action, before_json, after_json, reason, created_at)
       VALUES ($1, $2, $3, NULL, NULL, 'feature_flag_updated', $4, $5, $6, now())`,
      [
        randomUUID(),
        actor.id,
        actor.email,
        JSON.stringify({ key: next.key, enabled: previous.enabled }),
        JSON.stringify(next),
        reason,
      ],
    );
  });
}
