import type { SpeechProvider } from '@pressay/contracts';

import { getPool, withTransaction } from '../platform/db/database.js';

export interface SpeechGrantPoolState {
  inventory: { expiresAt: number; capability: string; sealed: string; reference: string }[];
  attempts: { at: number; background: boolean }[];
  refill: { id: string; until: number } | null;
  retryAt: number;
  refillAfter: number;
}

/** The lock only covers read and write operations for inventory and budget, while provider requests are always executed outside of transactions. */
export async function mutateSpeechGrantPool<T>(
  provider: SpeechProvider,
  update: (state: SpeechGrantPoolState, now: number) => T,
): Promise<T> {
  return withTransaction(async (client) => {
    const initial: SpeechGrantPoolState = {
      inventory: [],
      attempts: [],
      refill: null,
      retryAt: 0,
      refillAfter: 0,
    };
    await client.query('INSERT INTO speech_grant_pools VALUES ($1, $2) ON CONFLICT DO NOTHING', [
      provider,
      initial,
    ]);
    const result = await client.query<{ state: SpeechGrantPoolState }>(
      'SELECT state FROM speech_grant_pools WHERE provider = $1 FOR UPDATE',
      [provider],
    );
    const time = await client.query<{ now: Date }>('SELECT clock_timestamp() AS now');
    const state = result.rows[0]!.state;
    const value = update(state, time.rows[0]!.now.getTime());
    await client.query('UPDATE speech_grant_pools SET state = $2 WHERE provider = $1', [
      provider,
      state,
    ]);
    return value;
  });
}

/** After closing the shared pool, expired ciphertext is still cleared; budgets used by other instances in Rolling deployment are not cleared. */
export async function sweepSharedSpeechGrants(): Promise<void> {
  await getPool().query(`
    UPDATE speech_grant_pools
    SET state = jsonb_set(state, '{inventory}', (
      SELECT COALESCE(jsonb_agg(entry), '[]'::jsonb)
      FROM jsonb_array_elements(state->'inventory') entry
      WHERE (entry->>'expiresAt')::bigint > extract(epoch FROM clock_timestamp()) * 1000
    ))
    WHERE EXISTS (
      SELECT 1 FROM jsonb_array_elements(state->'inventory') entry
      WHERE (entry->>'expiresAt')::bigint <= extract(epoch FROM clock_timestamp()) * 1000
    )`);
}
