import { getServerEnv } from '../config/env.js';
import { getPool, type DbClient } from '../platform/db/database.js';

export interface PaidGrantProjection {
  grant_id: string;
  starts_at: Date | string;
  ends_at: Date | string;
  adjustment_id: string | null;
  kind: 'retain' | 'revoke' | 'truncate' | 'restore' | null;
  effective_at: Date | string | null;
  reverses_id: string | null;
}

/** Additional adjustment projection for a single database snapshot; restore can only offset the specified adjustments of this grant. */
export function projectPaidEntitlement(
  rows: readonly PaidGrantProjection[],
  now: Date,
): { active: boolean; paidThrough: string | null } {
  const grants = new Map<string, PaidGrantProjection[]>();
  for (const row of rows) {
    const group = grants.get(row.grant_id) ?? [];
    group.push(row);
    grants.set(row.grant_id, group);
  }
  const intervals: { start: number; end: number }[] = [];
  for (const group of grants.values()) {
    const first = group[0]!;
    const start = new Date(first.starts_at).getTime();
    let end = new Date(first.ends_at).getTime();
    const restored = new Set(
      group.filter((row) => row.kind === 'restore').map((row) => row.reverses_id),
    );
    for (const row of group) {
      if (row.adjustment_id && restored.has(row.adjustment_id)) continue;
      if (row.kind === 'revoke' || row.kind === 'truncate') {
        end = Math.min(
          end,
          row.effective_at === null ? start : new Date(row.effective_at).getTime(),
        );
      }
    }
    if (Number.isFinite(start) && Number.isFinite(end) && end > start)
      intervals.push({ start, end });
  }
  intervals.sort((a, b) => a.start - b.start);
  const merged: { start: number; end: number }[] = [];
  for (const interval of intervals) {
    const last = merged.at(-1);
    if (last && interval.start <= last.end) last.end = Math.max(last.end, interval.end);
    else merged.push({ ...interval });
  }
  const current = merged.find(
    (interval) => interval.start <= now.getTime() && now.getTime() < interval.end,
  );
  return {
    active: Boolean(current),
    paidThrough: current ? new Date(current.end).toISOString() : null,
  };
}

// Both the single-account and batch reads must resolve the same billing scope.
// $1 identifies the requested account or time boundary in the caller's query.
function scopedGrants() {
  const { billing: scope, reviewAccounts, storeBilling } = getServerEnv();
  return {
    global: scope.realm === 'global',
    text: `SELECT b.user_id, g.id AS grant_id, g.starts_at, g.ends_at, a.id AS adjustment_id,
            a.kind, a.effective_at, a.reverses_id
     FROM billing_accounts b
     JOIN users u ON u.id=b.user_id
     JOIN billing_grants g ON g.billing_account_id = b.id
     LEFT JOIN billing_adjustments a ON a.grant_id = g.id
     WHERE b.detached_at IS NULL AND b.realm = $2 AND b.realm = 'global'
       AND b.environment = CASE WHEN lower(trim(u.email)) = ANY($5::text[]) THEN 'sandbox' ELSE $3 END
       AND (b.provider_account_id = $4 OR (b.provider_account_id IS NULL AND b.revenuecat_project_id=$6))`,
    values: [
      scope.realm,
      scope.environment,
      scope.accountId,
      [...reviewAccounts.keys()],
      storeBilling.projectId,
    ],
  };
}

/** Batch callers need only activity at one instant, never a future paidThrough.
 * Keep every adjustment for grants covering that millisecond and use the same JS projection.
 * PostgreSQL has microsecond precision while Date truncates to milliseconds.
 */
export function currentGrantCandidates(now: Date) {
  const scope = scopedGrants();
  return {
    text: `${scope.text} AND g.starts_at < $1 AND g.ends_at >= $1`,
    values: [new Date(now.getTime() + 1), ...scope.values],
  };
}

/** Read-only local financial facts, not dependent on Stripe availability, and not trusting User.plan or subscription status. */
export async function readPaidEntitlement(
  userId: string,
  now = new Date(),
  db?: DbClient,
): Promise<{ active: boolean; paidThrough: string | null }> {
  const scope = scopedGrants();
  if (!scope.global) return { active: false, paidThrough: null };
  const result = await (db ?? getPool()).query<PaidGrantProjection>(
    `${scope.text} AND b.user_id = $1`,
    [userId, ...scope.values],
  );
  return projectPaidEntitlement(result.rows, now);
}
