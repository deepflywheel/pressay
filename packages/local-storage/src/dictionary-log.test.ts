import { describe, expect, it } from 'vitest';

import { renameDictionaryEntry, upsertDictionaryWord } from '@pressay/contracts';

import {
  applyDictionaryLog,
  parseDictionaryLog,
  readDictionaryLogConsumed,
} from './dictionary-log.js';

const T0 = '2026-09-04T08:00:00.000Z';
const T1 = '2026-09-04T08:00:10.000Z';
const T2 = '2026-09-04T08:00:20.000Z';

function line(object: Record<string, unknown>): string {
  return JSON.stringify(object);
}

describe('键盘学词日志', () => {
  it('学到即入典（来源 learned、带误听形）；同词已存在只补误听形；坏行单独跳过', () => {
    const log = [
      line({ op: 'learn', id: 'k-1', word: '共和国', heardAs: '共和过', createdAt: T0 }),
      '{ broken',
      line({ op: 'learn', id: 'k-2', word: '共和国', heardAs: '共和郭', createdAt: T1 }),
    ].join('\n');

    expect(parseDictionaryLog(log).map((item) => item.kind)).toEqual([
      'learn',
      'unreadable',
      'learn',
    ]);
    const applied = applyDictionaryLog([], log);

    expect(applied.changed).toBe(true);
    expect(applied.rows).toHaveLength(1);
    expect(applied.rows[0]).toMatchObject({
      id: 'k-1',
      word: '共和国',
      source: 'learned',
      heardAs: ['共和过', '共和郭'],
    });
    // Idempotence: Re-merging once results in no change.
    expect(applyDictionaryLog(applied.rows, log).changed).toBe(false);
  });

  it('用户删除或改词形后重读日志不复活、不重建；删除之后才学到的照常复活', () => {
    const log = line({ op: 'learn', id: 'k-1', word: 'Pressey', heardAs: 'Pressy', createdAt: T0 });
    const merged = applyDictionaryLog([], log).rows;

    const deleted = merged.map((entry) => ({ ...entry, deletedAt: T1, modifiedAt: T1 }));

    expect(applyDictionaryLog(deleted, log).changed).toBe(false);

    const renamed = merged.map((entry) => ({
      ...entry,
      word: 'Pressay',
      heardAs: [],
      source: 'manual' as const,
    }));

    expect(applyDictionaryLog(renamed, log).changed).toBe(false);

    // Synonyms held by other entries and deleted: Only those that are later than the deletion will be revived.
    const tombstone = [{ ...merged[0]!, id: 'other', deletedAt: T1, modifiedAt: T1 }];

    expect(applyDictionaryLog(tombstone, log).changed).toBe(false);
    const relearned = line({
      op: 'learn',
      id: 'k-9',
      word: 'Pressey',
      heardAs: 'Presi',
      createdAt: T2,
    });
    const revived = applyDictionaryLog(tombstone, relearned);

    expect(revived.changed).toBe(true);
    expect(revived.rows[0]).toMatchObject({ id: 'other', deletedAt: null });
  });

  it('每行只合并一次：消费记录覆盖日志里的全部学到行，裁到现存行，空日志不清空记录', () => {
    const log = [
      line({ op: 'learn', id: 'k-1', word: '共和国', heardAs: '共和过', createdAt: T0 }),
      line({ op: 'learn', id: 'k-2', word: '共和国', heardAs: '共和郭', createdAt: T1 }),
    ].join('\n');
    const first = applyDictionaryLog([], log);

    expect(first.consumed).toEqual(['k-1', 'k-2']);
    expect(first.consumedChanged).toBe(true);
    const again = applyDictionaryLog(first.rows, log, first.consumed);

    expect(again).toMatchObject({ changed: false, consumedChanged: false });

    // Keyboard compressed by k-1: the record shrinks accordingly.
    const compacted = applyDictionaryLog(first.rows, log.split('\n')[1], first.consumed);

    expect(compacted).toMatchObject({ changed: false, consumed: ['k-2'], consumedChanged: true });
    // Log read as empty: indicates that the old line will not return, so the record is retained as it is.
    expect(applyDictionaryLog(first.rows, '', first.consumed)).toMatchObject({
      consumed: ['k-1', 'k-2'],
      consumedChanged: false,
    });

    expect(
      readDictionaryLogConsumed({ revision: 0, entries: [], keyboardLogConsumed: ['k-1', 7, ''] }),
    ).toEqual(['k-1']);
    expect(
      readDictionaryLogConsumed({ revision: 0, entries: [], keyboardLogConsumed: 'k-1' }),
    ).toEqual([]);
    expect(readDictionaryLogConsumed(undefined)).toEqual([]);
  });

  it('改词形之后重读日志不复活旧词形——即便学到行与条目 id 不同、旧词形也没有墓碑', () => {
    // Words are manually added first, and the keyboard learns the same word (the line ID is different from the entry ID).
    const manual = upsertDictionaryWord([], {
      word: 'Pressey',
      source: 'manual',
      id: 'm-1',
      nowIso: T0,
    });
    if (manual.status !== 'created') throw new Error('seed');
    const log = line({ op: 'learn', id: 'k-1', word: 'Pressey', heardAs: 'Pressy', createdAt: T1 });
    const merged = applyDictionaryLog(manual.rows, log);

    expect(merged.rows).toHaveLength(1);
    expect(merged.rows[0]).toMatchObject({ id: 'm-1', heardAs: ['Pressy'] });

    const renamed = renameDictionaryEntry(merged.rows, 'm-1', 'Pressay', T2);
    if (renamed.status !== 'renamed') throw new Error('rename');
    const replay = applyDictionaryLog(renamed.rows, log, merged.consumed);

    expect(replay.changed).toBe(false);
    expect(replay.rows.map((entry) => entry.word)).toEqual(['Pressay']);

    // First create an entry in another log line, then correct the misheard form in another line. After renaming, it will not return.
    const twoLines = [
      line({ op: 'learn', id: 'k-5', word: '星澜', heardAs: '星兰', createdAt: T0 }),
      line({ op: 'learn', id: 'k-6', word: '星澜', heardAs: '新澜', createdAt: T1 }),
    ].join('\n');
    const learned = applyDictionaryLog([], twoLines);
    const renamedLearned = renameDictionaryEntry(learned.rows, 'k-5', '星岚', T2);
    if (renamedLearned.status !== 'renamed') throw new Error('rename');

    expect(applyDictionaryLog(renamedLearned.rows, twoLines, learned.consumed).changed).toBe(false);
  });

  it('误听形被挤出或被另一台设备的更新覆盖后，重读日志不补回、不回拨 modifiedAt、不置脏', () => {
    const log = [
      line({ op: 'learn', id: 'k-1', word: '共和国', heardAs: '共和过', createdAt: T0 }),
    ].join('\n');
    const merged = applyDictionaryLog([], log);
    const T9 = '2026-09-05T00:00:00.000Z';

    // Update for another device: Misheard format changed to another, modifiedAt later, already synchronized.
    const synced = merged.rows.map((entry) => ({
      ...entry,
      heardAs: ['A1', 'B2', 'C3'],
      modifiedAt: T9,
      revision: 42,
    }));
    const replay = applyDictionaryLog(synced, log, merged.consumed);

    expect(replay.changed).toBe(false);
    expect(replay.rows[0]).toMatchObject({
      heardAs: ['A1', 'B2', 'C3'],
      modifiedAt: T9,
      revision: 42,
    });
  });

  it('首次合并一行早于条目现值的学到行：补上误听形，但 modifiedAt 只前进不回拨', () => {
    const T9 = '2026-09-05T00:00:00.000Z';
    const seeded = upsertDictionaryWord([], {
      word: '共和国',
      source: 'manual',
      id: 'm-1',
      nowIso: T9,
    });
    if (seeded.status !== 'created') throw new Error('seed');
    const rows = seeded.rows.map((entry) => ({ ...entry, revision: 3 }));
    const log = line({ op: 'learn', id: 'k-1', word: '共和国', heardAs: '共和过', createdAt: T0 });
    const applied = applyDictionaryLog(rows, log);

    expect(applied.changed).toBe(true);
    expect(applied.rows[0]!.heardAs).toEqual(['共和过']);
    expect(Date.parse(applied.rows[0]!.modifiedAt)).toBeGreaterThan(Date.parse(T9));
    expect(applied.rows[0]!.revision).toBeNull();
  });
});

describe('键盘使用日志', () => {
  function seeded() {
    const added = upsertDictionaryWord([], {
      word: '飞轮',
      source: 'manual',
      id: 'w-1',
      nowIso: T0,
    });
    if (added.status !== 'created') throw new Error('seed failed');
    return added.rows.map((row) => ({ ...row, revision: 7 }));
  }

  it('使用行按词形累加次数、刷新最近使用并置脏；同一任务 ID 合并过一次就不再累加', () => {
    const log = line({ op: 'use', id: 'task-1', words: [{ word: '飞轮', count: 2 }], usedAt: T1 });

    expect(parseDictionaryLog(log).map((item) => item.kind)).toEqual(['use']);
    const first = applyDictionaryLog(seeded(), log);

    expect(first.changed).toBe(true);
    expect(first.consumed).toEqual(['task-1']);
    expect(first.rows[0]).toMatchObject({ frequencyUsed: 2, lastUsedAt: T1, revision: null });

    const again = applyDictionaryLog(first.rows, log, first.consumed);

    expect(again.changed).toBe(false);
    expect(again.rows[0]?.frequencyUsed).toBe(2);
  });

  it('使用行里的词在词典中不存在或已删除时忽略，不新建词条', () => {
    const deleted = seeded().map((row) => ({ ...row, deletedAt: T1 }));
    const log = line({
      op: 'use',
      id: 'task-2',
      words: [
        { word: '飞轮', count: 1 },
        { word: '不存在', count: 1 },
      ],
      usedAt: T2,
    });
    const applied = applyDictionaryLog(deleted, log);

    expect(applied.changed).toBe(false);
    expect(applied.rows).toHaveLength(1);
    expect(applied.rows[0]?.frequencyUsed).toBe(0);
  });

  it('学词行与使用行混排时各自生效，次数为零或缺字段的使用行视为坏行', () => {
    const log = [
      line({ op: 'learn', id: 'k-1', word: '共和国', heardAs: '共和过', createdAt: T0 }),
      line({ op: 'use', id: 'task-3', words: [{ word: '共和国', count: 1 }], usedAt: T1 }),
      line({ op: 'use', id: 'task-4', words: [{ word: '共和国', count: 0 }], usedAt: T1 }),
      line({ op: 'use', id: 'task-5', usedAt: T1 }),
    ].join('\n');

    expect(parseDictionaryLog(log).map((item) => item.kind)).toEqual([
      'learn',
      'use',
      'unreadable',
      'unreadable',
    ]);
    const applied = applyDictionaryLog([], log);

    expect(applied.rows[0]).toMatchObject({ word: '共和国', frequencyUsed: 1, lastUsedAt: T1 });
  });
});

describe('keyboard dictionary undo', () => {
  const learn = line({
    op: 'learn',
    id: 'k',
    word: 'Pressay',
    heardAs: 'Press say',
    createdAt: T1,
  });
  const undo = line({ op: 'undo', targets: ['k'], id: 'u', createdAt: T2 });
  it('cancels before merge and tombstones after merge exactly once', () => {
    const log = [learn, undo].join('\n');
    expect(applyDictionaryLog([], log).rows).toEqual([]);
    const first = applyDictionaryLog([], learn);
    const reverted = applyDictionaryLog(first.rows, log, first.consumed);
    expect(reverted.rows[0]?.deletedAt).toBe(T2);
    expect(applyDictionaryLog(reverted.rows, log, reverted.consumed).changed).toBe(false);
    expect(
      applyDictionaryLog(
        first.rows.map((row) => ({ ...row, word: 'Edited' })),
        log,
        first.consumed,
      ).changed,
    ).toBe(false);
  });
  it('restores displaced readings without deleting the manual entry', () => {
    const seed = upsertDictionaryWord([], {
      id: 'a',
      source: 'manual',
      word: 'Pressay',
      nowIso: T0,
    });
    if (seed.status !== 'created') throw Error();
    const previous = ['one', 'two', 'three'];
    const reading = line({ ...JSON.parse(learn), entryId: 'a', previous });
    const first = applyDictionaryLog([{ ...seed.entry, heardAs: previous }], reading);
    expect(first.rows[0]?.heardAs).toEqual(['two', 'three', 'Press say']);
    expect(
      applyDictionaryLog(first.rows, reading + '\n' + undo, first.consumed).rows[0],
    ).toMatchObject({ heardAs: previous, source: 'manual', deletedAt: null, revision: null });
  });
});
