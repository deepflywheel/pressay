import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { HistoryRetention } from '@pressay/contracts';
import type { HistoryEntry } from '@pressay/local-storage';

/**
 * Periodic execution of the historical preservation strategy.
 *
 * It is only cleaned up once during startup and setting changes. Pressay is a permanent menu bar application, and users may not need to restart it for several weeks.
 * "Retained for 7 days" - it's practically useless. He thought the expired content had been deleted, but it still neatly resided on the disk.
 * This is a privacy commitment that cannot be fulfilled by simply "remembering to restart".
 */
let userDataDir: string;

vi.mock('electron', () => ({
  app: { getPath: (): string => userDataDir },
}));

const { historyStore } = await import('../../src/main/storage/history-store.js');
const { localData } = await import('../../src/main/storage/local-data.js');

const TEN_MINUTES_MS = 10 * 60 * 1_000;

function entry(id: string, ageDays: number): HistoryEntry {
  return {
    id,
    status: 'inserted',
    text: id,
    appName: null,
    detectedLanguage: null,
    durationMs: 1_000,
    wordCount: 1,
    createdAt: new Date(Date.now() - ageDays * 24 * 3600 * 1_000).toISOString(),
  };
}

function ids(): string[] {
  return historyStore.list().map((item) => item.id);
}

beforeEach(() => {
  userDataDir = mkdtempSync(path.join(tmpdir(), 'pressay-history-'));
  // History belongs to the account directory; historyStore is a module-level singleton, and the cache is replaced upon rebinding.
  localData.unbind();
  localData.bind('retention-user');
  // The retention period is an account preference, which is handled by the start and preference changes for the store; it reverts to 'permanent' between test cases.
  // No retention period for the new directory; open the database and import old files upon first access.
  vi.useFakeTimers();
});

afterEach(() => {
  historyStore.stopRetentionSweep();
  vi.useRealTimers();
  rmSync(userDataDir, { recursive: true, force: true });
});

describe('周期清理', () => {
  it('不重启也会把过期记录清掉', () => {
    historyStore.append(entry('old', 30));
    historyStore.append(entry('fresh', 1));

    historyStore.startRetentionSweep(() => '7d');

    expect(ids()).toEqual(['fresh', 'old']);

    vi.advanceTimersByTime(TEN_MINUTES_MS);

    expect(ids()).toEqual(['fresh']);
  });

  it('每轮都跑，不是只跑一次', () => {
    historyStore.append(entry('a', 1));
    historyStore.startRetentionSweep(() => '7d');

    vi.advanceTimersByTime(TEN_MINUTES_MS);

    expect(ids()).toEqual(['a']);

    // Time moves forward until a also expires: In a real-world scenario, the application remains open, and the records gradually become outdated.
    vi.advanceTimersByTime(8 * 24 * 3600 * 1_000);

    expect(ids()).toEqual([]);
  });

  it('每轮现读保留期，改设置立刻算数', () => {
    historyStore.append(entry('a', 10));
    let retention: HistoryRetention = 'forever';
    historyStore.startRetentionSweep(() => retention);

    vi.advanceTimersByTime(TEN_MINUTES_MS);

    expect(ids()).toEqual(['a']); // forever = Permanent retention

    retention = '7d';
    vi.advanceTimersByTime(TEN_MINUTES_MS);

    expect(ids()).toEqual([]);
  });

  it('读不出账户偏好的那几轮一行都不删', () => {
    historyStore.append(entry('old', 30));
    historyStore.append(entry('fresh', 1));
    // account.json is missing or damaged: The retention period cannot be read, and compression does not allow the use of default contract values `30d`.
    // That will permanently delete the user's history, with no way to revert it.
    let retention: HistoryRetention | null = null;
    historyStore.startRetentionSweep(() => retention);

    vi.advanceTimersByTime(TEN_MINUTES_MS * 10);

    expect(ids()).toEqual(['fresh', 'old']);

    // Prefer to compress after reading, with guards only delaying but not exempting.
    retention = '7d';
    vi.advanceTimersByTime(TEN_MINUTES_MS);

    expect(ids()).toEqual(['fresh']);
  });

  it('重复调用不会叠加定时器', () => {
    historyStore.startRetentionSweep(() => '7d');
    historyStore.startRetentionSweep(() => '7d');

    expect(vi.getTimerCount()).toBe(1);
  });

  it('停掉之后不再清理', () => {
    historyStore.append(entry('old', 30));
    historyStore.startRetentionSweep(() => '7d');
    historyStore.stopRetentionSweep();

    vi.advanceTimersByTime(TEN_MINUTES_MS * 10);

    expect(ids()).toEqual(['old']);
  });

  it('同一 runId 只写一次：重放不得追加重复行', () => {
    expect(historyStore.append(entry('same', 1))).toBe(true);
    expect(historyStore.append({ ...entry('same', 1), text: '重放' })).toBe(false);
    expect(ids()).toEqual(['same']);
    expect(historyStore.list()[0]?.text).toBe('same');
  });

  it('文件里已有的重复行在读取时折掉，只认第一行', () => {
    const file = path.join(userDataDir, 'accounts', 'retention-user', 'history.jsonl');
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify(entry('dup', 1)) + '\n');
    appendFileSync(file, `${JSON.stringify({ ...entry('dup', 1), text: '第二行' })}\n`);
    localData.unbind();
    localData.bind('retention-user');

    expect(historyStore.list().map((item) => item.text)).toEqual(['dup']);
  });

  /**
   * Cases that must be rewritten from the entire log, not from `list()`.
   *
   * `list()` With an upper limit (default 200). Once `remove` uses it as a benchmark, the old records that exceed the limit will be...
   * The moment the user deletes a certain item, it is also deleted together, and nothing is displayed on the interface—the user thinks they have only deleted one item.
   *
   * Just write a log of 520 lines here and delete it, instead of calling `append`：`append` 520 times each time.
   * open+write+fsync+close, 520 tests in 2.4 seconds, covering half of the default 5-second budget of Vitest.
   * The parallel execution will inevitably time out. However, this test case is intended to demonstrate purely data-related properties, regardless of whether the writes are durable or not.
   */
  it('删除一条只丢那一条：日志远超 list 上限时也不牵连更早的记录', () => {
    const file = path.join(userDataDir, 'accounts', 'retention-user', 'history.jsonl');
    const lines = Array.from({ length: 520 }, (_, index) =>
      JSON.stringify(entry(`entry-${String(index)}`, 1)),
    );
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, `${lines.join('\n')}\n`);
    // Rebinding means discarding the memory cache, allowing remove to take the actual path of 'reading the entire log from disk'.
    localData.unbind();
    localData.bind('retention-user');

    historyStore.remove('entry-519');

    const remaining = historyStore.list(600).map((item) => item.id);

    expect(remaining).toHaveLength(519);
    expect(remaining).toContain('entry-0');
    expect(remaining).not.toContain('entry-519');
  });
});
