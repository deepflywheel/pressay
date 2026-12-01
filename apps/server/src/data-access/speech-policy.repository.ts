import { randomUUID } from 'node:crypto';

import type { SpeechProviderPolicySnapshot } from '@pressay/contracts';

import { getPool, withTransaction } from '../platform/db/database.js';

interface PolicyRow {
  enabled_provider_ids: unknown;
  revision: number | string;
}

function parsePolicyRow(row: PolicyRow): SpeechProviderPolicySnapshot {
  const raw =
    typeof row.enabled_provider_ids === 'string'
      ? JSON.parse(row.enabled_provider_ids)
      : row.enabled_provider_ids;
  if (!Array.isArray(raw) || !raw.every((id) => typeof id === 'string' && id.length > 0)) {
    throw new Error('speech_provider_policies.enabled_provider_ids 结构非法');
  }
  return { enabledProviderIds: raw, revision: Number(row.revision) };
}

/** If the policy line is missing or damaged, it will be considered an error, and the caller will be failed to close; it will never be silently treated as a blank list. */
export const speechPolicyRepository = {
  async get(): Promise<SpeechProviderPolicySnapshot> {
    const result = await getPool().query<PolicyRow>(
      `SELECT enabled_provider_ids, revision FROM speech_provider_policies WHERE id = 'current'`,
    );
    const row = result.rows[0];
    if (!row) throw new Error('speech_provider_policies 缺少 current 行');
    return parsePolicyRow(row);
  },

  /**
   * Overall Replacement Enablement Set: Policy Writing, Account Backout from Providers, Auto Commit with Invariant Auditing, and Transaction Commitment
   * Any failure will trigger a full rollback. If the expectedRevision does not match, a conflict will be reported, and no silent overwrite will be performed.
   */
  async replacePolicy(input: {
    enabledProviderIds: readonly string[];
    expectedRevision: number;
    actorUserId: string;
    actorEmail: string;
    reason: string;
  }): Promise<
    | { outcome: 'applied'; policy: SpeechProviderPolicySnapshot }
    | { outcome: 'conflict'; currentRevision: number }
  > {
    return withTransaction(async (client) => {
      const current = await client.query<PolicyRow>(
        `SELECT enabled_provider_ids, revision FROM speech_provider_policies
         WHERE id = 'current' FOR UPDATE`,
      );
      const row = current.rows[0];
      if (!row) throw new Error('speech_provider_policies 缺少 current 行');
      const before = parsePolicyRow(row);
      if (before.revision !== input.expectedRevision) {
        return { outcome: 'conflict' as const, currentRevision: before.revision };
      }

      const after: SpeechProviderPolicySnapshot = {
        enabledProviderIds: [...input.enabledProviderIds],
        revision: before.revision + 1,
      };

      const now = new Date();
      await client.query(
        `UPDATE speech_provider_policies
         SET enabled_provider_ids = $1, revision = $2, updated_by = $3, updated_at = $4
         WHERE id = 'current'`,
        [JSON.stringify(after.enabledProviderIds), after.revision, input.actorUserId, now],
      );

      // The provider removed from the collection is explicitly selected and persisted back to Auto; no account preferences are changed for the newly added members in the collection.
      const afterSet = new Set(after.enabledProviderIds);
      const removed = before.enabledProviderIds.filter((id) => !afterSet.has(id));
      if (removed.length > 0) {
        await client.query(
          `UPDATE user_preferences SET preferred_speech_provider = 'auto', updated_at = $2
           WHERE preferred_speech_provider = ANY($1)`,
          [removed, now],
        );
      }

      await client.query(
        `INSERT INTO admin_audit_logs
           (id, actor_user_id, actor_email, target_user_id, target_email, action,
            before_json, after_json, reason, created_at)
         VALUES ($1, $2, $3, NULL, NULL, $4, $5, $6, $7, $8)`,
        [
          randomUUID(),
          input.actorUserId,
          input.actorEmail,
          'speech_policy_updated',
          JSON.stringify(before),
          JSON.stringify(after),
          input.reason,
          now,
        ],
      );

      return { outcome: 'applied' as const, policy: after };
    });
  },
};
