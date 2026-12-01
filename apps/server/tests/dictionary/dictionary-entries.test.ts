import Fastify from 'fastify';
import { describe, expect, it } from 'vitest';

process.env['NODE_ENV'] = 'development';

import { toDictionaryPushEntry } from '@pressay/contracts';
import type { DictionaryEntry } from '@pressay/contracts';
import type { Pool } from 'pg';

import { dictionaryRepository } from '../../src/data-access/dictionary.repository.js';
import { sessionRepository } from '../../src/data-access/session.repository.js';
import type { UserAccount } from '../../src/data-access/user.repository.js';
import { userRepository } from '../../src/data-access/user.repository.js';
import { registerDictionaryRoutes } from '../../src/modules/dictionary/route.js';
import { useIsolatedDatabase } from '../helpers/postgres-test-db.js';

/**
 * Cross-device merging of the account dictionary.
 *
 * The server is a meeting point, not a referee: These assertions follow the principle of "union of modifiedAt and usage statistics", and the tombstone is in one line.
 * "Account Isolation and Cascade" - The behavior of the merge function itself is tested in the contract package tests. It is confirmed that it is correctly connected to the storage.
 */

let pool: Pool;
let user: UserAccount;
let token: string;
let other: UserAccount;
let otherToken: string;

const T0 = '2026-08-01T00:00:00.000Z';
const T1 = '2026-08-02T00:00:00.000Z';
const T2 = '2026-08-03T00:00:00.000Z';

function entry(overrides: Partial<DictionaryEntry> & { id: string }): DictionaryEntry {
  return {
    word: overrides.id,
    source: 'manual',
    createdAt: T0,
    modifiedAt: T0,
    heardAs: [],
    frequencyUsed: 0,
    lastUsedAt: null,
    pinned: false,
    deletedAt: null,
    revision: null,
    ...overrides,
  };
}

type Pull = { entries: DictionaryEntry[]; revision: number; full: boolean };

function app() {
  const instance = Fastify();
  registerDictionaryRoutes(instance);
  return instance;
}

async function patch(bearer: string, entries: DictionaryEntry[]) {
  const instance = app();
  const response = await instance.inject({
    method: 'PATCH',
    url: '/v1/dictionary/entries',
    headers: { authorization: `Bearer ${bearer}`, 'content-type': 'application/json' },
    // Revision is allocated by the server, and the request body does not accept it—both ends use the same contract stripping function before submission.
    payload: { entries: entries.map(toDictionaryPushEntry) },
  });
  await instance.close();
  return response;
}

async function list(bearer: string, sinceRevision?: number) {
  const instance = app();
  const response = await instance.inject({
    method: 'GET',
    url:
      sinceRevision === undefined
        ? '/v1/dictionary/entries'
        : `/v1/dictionary/entries?sinceRevision=${String(sinceRevision)}`,
    headers: { authorization: `Bearer ${bearer}` },
  });
  await instance.close();
  return response;
}

async function pull(bearer: string, sinceRevision?: number): Promise<Pull> {
  const response = await list(bearer, sinceRevision);
  expect(response.statusCode).toBe(200);
  return response.json() as Pull;
}

useIsolatedDatabase(async (database) => {
  pool = database.pool;
  user = await userRepository.findOrCreateByEmail('dictionary@pressay.ai');
  token = (await sessionRepository.create(user.id, 3_600)).token;
  other = await userRepository.findOrCreateByEmail('other-dictionary@pressay.ai');
  otherToken = (await sessionRepository.create(other.id, 3_600)).token;
});

describe('PATCH /v1/dictionary/entries', () => {
  it('source 拒绝已移除的 composer_edit 选项', async () => {
    const instance = app();
    const response = await instance.inject({
      method: 'PATCH',
      url: '/v1/dictionary/entries',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      payload: {
        entries: [
          { ...toDictionaryPushEntry(entry({ id: 'retired-source' })), source: 'composer_edit' },
        ],
      },
    });

    expect(response.statusCode).toBe(400);
    await instance.close();
  });

  it('100 长度词可保存并同步取回，101 长度拒绝且不改动旧词', async () => {
    const word = '𠀀'.repeat(50);

    expect((await patch(token, [entry({ id: 'long-word', word })])).statusCode).toBe(200);
    expect((await pull(token)).entries).toEqual([
      expect.objectContaining({ id: 'long-word', word }),
    ]);
    expect(
      (await patch(token, [entry({ id: 'long-word', word: `${word}a`, modifiedAt: T1 })]))
        .statusCode,
    ).toBe(400);
    expect((await pull(token)).entries).toEqual([
      expect.objectContaining({ id: 'long-word', word }),
    ]);
  });

  it('[dictionary-entries.patch-merges-by-modified-at] 同 id 以 modifiedAt 较新的一侧决定内容，较旧的一侧不覆盖', async () => {
    expect(
      (await patch(token, [entry({ id: 'a', word: '飞轮', modifiedAt: T1, pinned: true })]))
        .statusCode,
    ).toBe(200);

    const stale = await patch(token, [
      entry({ id: 'a', word: '飛輪', modifiedAt: T0, heardAs: ['非轮'] }),
    ]);

    expect(stale.statusCode).toBe(200);
    expect(stale.json()).toMatchObject({
      entries: [{ id: 'a', word: '飞轮', pinned: true, heardAs: [], modifiedAt: T1 }],
    });

    const fresh = await patch(token, [
      entry({ id: 'a', word: '飞轮科技', modifiedAt: T2, source: 'manual' }),
    ]);

    expect(fresh.json()).toMatchObject({
      entries: [{ id: 'a', word: '飞轮科技', source: 'manual', pinned: false, modifiedAt: T2 }],
    });

    const stored = await pool.query<{ word: string }>(
      'SELECT word FROM dictionary_entries WHERE user_id = $1 AND id = $2',
      [user.id, 'a'],
    );

    expect(stored.rows[0]?.word).toBe('飞轮科技');
  });

  it('[dictionary-entries.patch-keeps-usage-maximum] frequencyUsed 取较大值、lastUsedAt 取较晚者，统计不因同步倒退', async () => {
    await patch(token, [entry({ id: 'u', modifiedAt: T1, frequencyUsed: 5, lastUsedAt: T2 })]);
    const response = await patch(token, [
      entry({ id: 'u', modifiedAt: T2, frequencyUsed: 2, lastUsedAt: T1 }),
    ]);

    expect(response.json()).toMatchObject({
      entries: [{ id: 'u', frequencyUsed: 5, lastUsedAt: T2, modifiedAt: T2 }],
    });
  });

  it('[dictionary-entries.patch-is-idempotent] 同一请求体重复提交，响应与存储状态相同', async () => {
    const body = [entry({ id: 'i', modifiedAt: T1, frequencyUsed: 3, heardAs: ['艾'] })];
    const first = await patch(token, body);
    const second = await patch(token, body);

    expect(second.statusCode).toBe(200);
    expect(second.json()).toEqual(first.json());

    const count = await pool.query<{ count: string }>(
      'SELECT COUNT(*) AS count FROM dictionary_entries WHERE user_id = $1 AND id = $2',
      [user.id, 'i'],
    );

    expect(Number(count.rows[0]?.count)).toBe(1);
  });

  it('[dictionary-entries.patch-rejects-revision] 请求体带 revision 整体拒绝：序号只由服务端分配', async () => {
    const instance = app();
    const response = await instance.inject({
      method: 'PATCH',
      url: '/v1/dictionary/entries',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      // The revision in the client's hand is only "the last one pulled", which has no meaning for writing.
      // Allow it to be included in the request body and then ignored by the server, effectively leaving a field that is not guaranteed to be handled.
      payload: { entries: [entry({ id: 'with-revision', revision: 7 })] },
    });

    expect(response.statusCode).toBe(400);
    await instance.close();
  });

  it('[dictionary-entries.patch-rejects-duplicate-ids] 同一请求内重复 id 整批按 invalid_request 拒绝，不部分写入', async () => {
    const response = await patch(token, [
      entry({ id: 'dup', word: '甲' }),
      entry({ id: 'dup', word: '乙' }),
    ]);

    expect(response.statusCode).toBe(400);
    expect(response.json()).toMatchObject({ code: 'invalid_request' });

    const stored = await pool.query(
      'SELECT 1 FROM dictionary_entries WHERE user_id = $1 AND id = $2',
      [user.id, 'dup'],
    );

    expect(stored.rows).toHaveLength(0);
  });
});

describe('GET /v1/dictionary/entries', () => {
  it('[dictionary-sync-state.lazy-create] 首次写入才创建独立状态行，拉取不创建', async () => {
    const fresh = await userRepository.findOrCreateByEmail('dictionary-state-lazy@pressay.ai');
    const before = await pool.query('SELECT 1 FROM dictionary_sync_states WHERE user_id = $1', [
      fresh.id,
    ]);

    expect(before.rows).toHaveLength(0);

    expect(await dictionaryRepository.pull(fresh.id, 0)).toEqual({
      entries: [],
      revision: 0,
      full: true,
    });
    expect(
      (await pool.query('SELECT 1 FROM dictionary_sync_states WHERE user_id = $1', [fresh.id]))
        .rows,
    ).toHaveLength(0);
    await dictionaryRepository.merge(fresh.id, [entry({ id: 'first' })]);
    const after = await pool.query<{ revision: string | number; pruned_revision: string | number }>(
      'SELECT revision, pruned_revision FROM dictionary_sync_states WHERE user_id = $1',
      [fresh.id],
    );

    expect(after.rows).toHaveLength(1);
    expect(Number(after.rows[0]?.revision)).toBe(1);
    expect(Number(after.rows[0]?.pruned_revision)).toBe(0);
  });

  it('[dictionary-entries.get-returns-tombstones] 保留期内已删除的条目以 deletedAt 非 null 的形式继续返回', async () => {
    const recent = new Date(Date.now() - 86_400_000).toISOString();
    await patch(token, [entry({ id: 't', modifiedAt: recent, deletedAt: recent })]);
    const { entries, full } = await pull(token);

    expect(full).toBe(true);
    expect(entries.find((row) => row.id === 't')?.deletedAt).toBe(recent);
  });

  it('[dictionary-entries.patch-assigns-revision] 每条写入得到大于账户此前任何序号的新 revision，账户序号随之推进', async () => {
    const before = (await pull(token)).revision;
    const response = await patch(token, [entry({ id: 'r1' }), entry({ id: 'r2' })]);
    const rows = (response.json() as { entries: DictionaryEntry[] }).entries;
    const revisions = rows.map((row) => row.revision ?? -1);

    expect(Math.min(...revisions)).toBeGreaterThan(before);
    expect(new Set(revisions).size).toBe(2);
    expect((await pull(token)).revision).toBe(Math.max(...revisions));
    // Reproduce exactly: do not advance the sequence number.
    await patch(token, [entry({ id: 'r1' })]);

    expect((await pull(token)).revision).toBe(Math.max(...revisions));
  });

  it('[dictionary-entries.get-incremental-by-revision] 给定 sinceRevision 时只返回 revision 大于它的条目，且 full 为 false', async () => {
    const base = (await pull(token)).revision;
    await patch(token, [entry({ id: 'inc-a', word: '增量甲' })]);
    const mid = (await pull(token)).revision;
    await patch(token, [entry({ id: 'inc-b', word: '增量乙' })]);
    const incremental = await pull(token, mid);

    expect(incremental.full).toBe(false);
    expect(incremental.entries.map((row) => row.id)).toEqual(['inc-b']);
    expect(incremental.entries.every((row) => (row.revision ?? 0) > mid)).toBe(true);
    expect((await pull(token, base)).entries.map((row) => row.id)).toEqual(['inc-a', 'inc-b']);
  });

  it('[dictionary-entries.get-read-only] 拉取保留过期墓碑与同步状态', async () => {
    const stale = new Date(Date.now() - 91 * 86_400_000).toISOString();
    await patch(token, [entry({ id: 'expired', modifiedAt: stale, deletedAt: stale })]);
    const before = (
      await pool.query('SELECT * FROM dictionary_sync_states WHERE user_id = $1', [user.id])
    ).rows;

    expect((await pull(token)).entries.map((row) => row.id)).toEqual(['expired']);
    expect(
      (await pool.query('SELECT * FROM dictionary_sync_states WHERE user_id = $1', [user.id])).rows,
    ).toEqual(before);
  });

  it('[dictionary-entries.tombstones-pruned-after-retention] 后台回收过期墓碑并推进回收线', async () => {
    const stale = new Date(Date.now() - 91 * 86_400_000).toISOString();
    const written = (
      await patch(token, [entry({ id: 'expired', modifiedAt: stale, deletedAt: stale })])
    ).json() as { entries: DictionaryEntry[] };
    const expiredRevision = written.entries[0]?.revision ?? 0;
    await patch(token, [entry({ id: 'after-expired', word: '回收后的词' })]);

    await dictionaryRepository.pruneExpired();
    const { entries } = await pull(token);

    expect(entries.find((row) => row.id === 'expired')).toBeUndefined();

    const stored = await pool.query(
      'SELECT 1 FROM dictionary_entries WHERE user_id = $1 AND id = $2',
      [user.id, 'expired'],
    );

    expect(stored.rows).toHaveLength(0);

    const horizon = await pool.query<{ pruned_revision: string | number }>(
      'SELECT pruned_revision FROM dictionary_sync_states WHERE user_id = $1',
      [user.id],
    );

    expect(Number(horizon.rows[0]?.pruned_revision)).toBe(expiredRevision);
  });

  it('[dictionary-entries.get-full-below-prune-horizon] sinceRevision 低于回收线时忽略 sinceRevision，返回全量并置 full 为 true', async () => {
    // The recycling line is advanced by the test case itself through the backend.
    // The recycling line left by the previous test case is equivalent to writing the premise of this assertion elsewhere. Running it alone does not hold.
    const stale = new Date(Date.now() - 91 * 86_400_000).toISOString();
    // There must be a surviving entry below the recycling line, otherwise the assertion "ignore sinceRevision and return all" will be triggered.
    // Inspectable—There are no lines below the rejection threshold in the entire dataset.
    await patch(token, [entry({ id: 'horizon-early', word: '回收线之前的词' })]);
    await patch(token, [entry({ id: 'horizon-expired', modifiedAt: stale, deletedAt: stale })]);
    await patch(token, [entry({ id: 'horizon-kept', word: '回收线之后的词' })]);
    await dictionaryRepository.pruneExpired();

    const horizon = await pool.query<{ pruned_revision: string | number }>(
      'SELECT pruned_revision FROM dictionary_sync_states WHERE user_id = $1',
      [user.id],
    );
    const pruned = Number(horizon.rows[0]?.pruned_revision);

    expect(pruned).toBeGreaterThan(0);

    const behind = await pull(token, pruned - 1);

    expect(behind.full).toBe(true);
    expect(behind.entries.some((row) => (row.revision ?? 0) <= pruned - 1)).toBe(true);

    const caughtUp = await pull(token, pruned);

    expect(caughtUp.full).toBe(false);
  });

  it('后台回收严格早于 90 天边界，跨账户回收且重复执行不改变序号', async () => {
    const now = Date.now();
    const boundary = new Date(now - 90 * 86_400_000).toISOString();
    const expired = new Date(now - 90 * 86_400_000 - 1).toISOString();
    await dictionaryRepository.merge(user.id, [
      entry({ id: 'boundary', deletedAt: boundary }),
      entry({ id: 'expired', deletedAt: expired }),
      entry({ id: 'live' }),
    ]);
    await dictionaryRepository.merge(other.id, [
      entry({ id: 'other-expired', deletedAt: expired }),
    ]);
    await dictionaryRepository.pruneExpired(now);

    expect((await pull(token)).entries.map((row) => row.id)).toEqual(['boundary', 'live']);
    expect((await pull(otherToken)).entries).toEqual([]);
    const before = (await pool.query('SELECT * FROM dictionary_sync_states ORDER BY user_id')).rows;
    await dictionaryRepository.pruneExpired(now);

    expect(
      (await pool.query('SELECT * FROM dictionary_sync_states ORDER BY user_id')).rows,
    ).toEqual(before);
    expect((await pull(token)).revision).toBe(3);
  });

  it('[dictionary-entry.tombstone-is-a-row] 删除不物理删行：deleted_at 置值，行继续存在', async () => {
    await patch(token, [entry({ id: 'row', modifiedAt: T1 })]);
    await patch(token, [entry({ id: 'row', modifiedAt: T2, deletedAt: T2 })]);
    const stored = await pool.query<{ deleted_at: Date | null }>(
      'SELECT deleted_at FROM dictionary_entries WHERE user_id = $1 AND id = $2',
      [user.id, 'row'],
    );

    expect(stored.rows).toHaveLength(1);
    expect(stored.rows[0]?.deleted_at?.toISOString()).toBe(T2);
  });

  it('[dictionary-entries.scoped-to-account] 词条只对其所属账户可见，另一账户读不到也改不了', async () => {
    await patch(token, [entry({ id: 'mine', word: '我的词', modifiedAt: T1 })]);
    const theirs = await pull(otherToken);

    expect(theirs.entries.find((row) => row.id === 'mine')).toBeUndefined();

    // Another account is written with the same ID, under its own account, without touching mine.
    await patch(otherToken, [entry({ id: 'mine', word: '别人的词', modifiedAt: T2 })]);
    const mine = await pull(token);

    expect(mine.entries.find((row) => row.id === 'mine')?.word).toBe('我的词');
  });

  it('未登录即 401', async () => {
    const instance = app();
    const response = await instance.inject({ method: 'GET', url: '/v1/dictionary/entries' });

    expect(response.statusCode).toBe(401);
    await instance.close();
  });
});

describe('账户删除', () => {
  it('[dictionary-entry.deleted-with-account] 账户删除时其全部词条随之删除，包括墓碑', async () => {
    const doomed = await userRepository.findOrCreateByEmail('doomed-dictionary@pressay.ai');
    const doomedToken = (await sessionRepository.create(doomed.id, 3_600)).token;
    await patch(doomedToken, [
      entry({ id: 'live' }),
      entry({ id: 'dead', deletedAt: T1, modifiedAt: T1 }),
    ]);
    await userRepository.deleteAccount(doomed.id);
    const remaining = await pool.query('SELECT 1 FROM dictionary_entries WHERE user_id = $1', [
      doomed.id,
    ]);

    expect(remaining.rows).toHaveLength(0);
  });
});
