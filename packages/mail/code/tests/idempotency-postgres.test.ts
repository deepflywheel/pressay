import type { Pool } from 'pg';
import { newDb } from 'pg-mem';
import { describe, expect, it } from 'vitest';

import { PostgresIdempotencyStore } from '../src/idempotency-postgres.js';

function createStore(): PostgresIdempotencyStore {
  const db = newDb();
  const adapter = db.adapters.createPg();
  return new PostgresIdempotencyStore(new adapter.Pool() as unknown as Pool);
}

const SCOPE = 'SampleProduct <message@notify.example.com>';

describe('PostgresIdempotencyStore', () => {
  it('首次 reserve 成为 owner，处理中重入返回 inflight', async () => {
    const store = createStore();
    expect(await store.reserve(SCOPE, 'key-1', 'hash-a')).toEqual({ kind: 'owner' });
    expect(await store.reserve(SCOPE, 'key-1', 'hash-a')).toEqual({ kind: 'inflight' });
  });

  it('同键异文返回 conflict', async () => {
    const store = createStore();
    await store.reserve(SCOPE, 'key-2', 'hash-a');
    expect(await store.reserve(SCOPE, 'key-2', 'hash-b')).toEqual({ kind: 'conflict' });
  });

  it('accept 后同键同文重放返回原结果', async () => {
    const store = createStore();
    await store.reserve(SCOPE, 'key-3', 'hash-a');
    await store.accept(SCOPE, 'key-3', 'dfmail_abc', 'req-1');
    expect(await store.reserve(SCOPE, 'key-3', 'hash-a')).toEqual({
      kind: 'accepted',
      messageId: 'dfmail_abc',
      requestId: 'req-1',
    });
  });

  it('markUncertain 后原键禁止重发（uncertain）', async () => {
    const store = createStore();
    await store.reserve(SCOPE, 'key-4', 'hash-a');
    await store.markUncertain(SCOPE, 'key-4');
    expect(await store.reserve(SCOPE, 'key-4', 'hash-a')).toEqual({ kind: 'uncertain' });
  });

  it('release 释放处理中的占位，原键可重新成为 owner', async () => {
    const store = createStore();
    await store.reserve(SCOPE, 'key-5', 'hash-a');
    await store.release(SCOPE, 'key-5');
    expect(await store.reserve(SCOPE, 'key-5', 'hash-a')).toEqual({ kind: 'owner' });
  });

  it('超过 24 小时的记录在下一次 reserve 时清理', async () => {
    const db = newDb();
    const adapter = db.adapters.createPg();
    const pool = new adapter.Pool() as unknown as Pool;
    const store = new PostgresIdempotencyStore(pool);

    await store.reserve(SCOPE, 'key-old', 'hash-a');
    await store.accept(SCOPE, 'key-old', 'dfmail_old', 'req-old');
    // Retain the records beyond the retention period.
    await pool.query('UPDATE mail_idempotency SET created_at = $1', [
      Date.now() - 25 * 60 * 60 * 1000,
    ]);

    expect(await store.reserve(SCOPE, 'key-old', 'hash-a')).toEqual({ kind: 'owner' });
  });
});
