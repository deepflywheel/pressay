import { describe, expect, it } from 'vitest';
import { DICTIONARY_CAPACITY, type DictionaryEntry, type DictionaryFile } from '@pressay/contracts';
import { applyDictionaryReceipt, mergeDictionaryPull } from './dictionary-sync.js';

const NOW = Date.parse('2026-08-18T00:00:00.000Z');
const DAY = 86_400_000;

function entry(overrides: Partial<DictionaryEntry> & { word: string }): DictionaryEntry {
  return {
    id: overrides.word,
    source: 'import',
    createdAt: new Date(NOW - 400 * DAY).toISOString(),
    modifiedAt: new Date(NOW - 400 * DAY).toISOString(),
    revision: null,
    heardAs: [],
    frequencyUsed: 0,
    lastUsedAt: null,
    pinned: false,
    deletedAt: null,
    ...overrides,
  };
}

const T0 = '2026-08-01T00:00:00.000Z';
const T1 = '2026-08-02T00:00:00.000Z';
const T2 = '2026-08-03T00:00:00.000Z';

/** Server-side: Always with revision. */
function remoteEntry(overrides: Partial<DictionaryEntry> & { id: string }): DictionaryEntry {
  return entry({ word: overrides.id, createdAt: T0, modifiedAt: T0, revision: 1, ...overrides });
}
/** Local dirty line: revision is null. */
function dirtyEntry(overrides: Partial<DictionaryEntry> & { id: string }): DictionaryEntry {
  return entry({ word: overrides.id, createdAt: T0, modifiedAt: T0, revision: null, ...overrides });
}
function file(entries: DictionaryEntry[], revision = 0): DictionaryFile {
  return { revision, entries };
}

describe('合并：一次拉取', () => {
  it('本地没有的收下；本地干净的被服务端覆盖；本地脏的按规则合并，结果不等于服务端那份仍是脏', () => {
    const local = file(
      [
        dirtyEntry({ id: 'dirty', word: '脏词', modifiedAt: T2, frequencyUsed: 3 }),
        remoteEntry({ id: 'clean', word: '旧词', revision: 1 }),
      ],
      1,
    );
    const pull = {
      entries: [
        remoteEntry({ id: 'new', word: '新词', revision: 2 }),
        remoteEntry({ id: 'clean', word: '被改过的旧词', modifiedAt: T1, revision: 3 }),
        remoteEntry({ id: 'dirty', word: '脏词', modifiedAt: T1, frequencyUsed: 1, revision: 4 }),
      ],
      revision: 4,
      full: false,
    };
    const { file: next, push } = mergeDictionaryPull(local, pull, Date.parse(T2));

    expect(next.revision).toBe(4);
    const byId = new Map(next.entries.map((row) => [row.id, row]));

    expect(byId.get('new')?.revision).toBe(2);
    expect(byId.get('clean')?.word).toBe('被改过的旧词');
    expect(byId.get('dirty')).toMatchObject({
      word: '脏词',
      modifiedAt: T2,
      frequencyUsed: 3,
      revision: null,
    });
    expect(push.map((row) => row.id)).toEqual(['dirty']);
  });

  it('脏行合并后恰好等于服务端那份：不再脏，不推送', () => {
    const local = file([dirtyEntry({ id: 'a', word: '飞轮', modifiedAt: T1, frequencyUsed: 2 })]);
    const pull = {
      entries: [
        remoteEntry({ id: 'a', word: '飞轮', modifiedAt: T1, frequencyUsed: 2, revision: 9 }),
      ],
      revision: 9,
      full: false,
    };
    const { file: next, push } = mergeDictionaryPull(local, pull, Date.parse(T2));

    expect(next.entries[0]?.revision).toBe(9);
    expect(push).toEqual([]);
  });

  it('全量对账：本地已同步而服务端没有的行是被回收的墓碑，物理删除；脏行留下', () => {
    const local = file(
      [
        remoteEntry({ id: 'gone', word: '已回收', deletedAt: T0, revision: 1 }),
        remoteEntry({ id: 'kept', word: '还在', revision: 2 }),
        dirtyEntry({ id: 'mine', word: '本地新词' }),
      ],
      2,
    );
    const pull = {
      entries: [remoteEntry({ id: 'kept', word: '还在', revision: 2 })],
      revision: 7,
      full: true,
    };
    const { file: next, push } = mergeDictionaryPull(local, pull, Date.parse(T2));

    expect(next.entries.map((row) => row.id).sort()).toEqual(['kept', 'mine']);
    expect(push.map((row) => row.id)).toEqual(['mine']);
  });

  it('增量拉取不做对账：服务端没回的行原样保留', () => {
    const local = file([remoteEntry({ id: 'quiet', word: '没变的词', revision: 1 })], 1);
    const { file: next } = mergeDictionaryPull(
      local,
      { entries: [], revision: 5, full: false },
      Date.parse(T2),
    );

    expect(next.entries.map((row) => row.id)).toEqual(['quiet']);
    expect(next.revision).toBe(5);
  });

  it('两台设备各自学到同一个词：保留创建更早的一条，另一条立墓碑并并入使用次数', () => {
    const local = file([
      dirtyEntry({ id: 'late', word: 'Pressay', createdAt: T1, modifiedAt: T1, frequencyUsed: 3 }),
    ]);
    const pull = {
      entries: [
        remoteEntry({
          id: 'early',
          word: 'pressay',
          createdAt: T0,
          modifiedAt: T0,
          frequencyUsed: 1,
          revision: 1,
        }),
      ],
      revision: 1,
      full: false,
    };
    const { file: next, push } = mergeDictionaryPull(local, pull, Date.parse(T2));
    const live = next.entries.filter((row) => row.deletedAt === null);

    expect(live.map((row) => row.id)).toEqual(['early']);
    expect(live[0]?.frequencyUsed).toBe(3);
    expect(next.entries.find((row) => row.id === 'late')?.deletedAt).toBe(T2);
    expect(push.map((row) => row.id).sort()).toEqual(['early', 'late']);
  });

  it('容量淘汰在合并后执行，被淘汰的条目立墓碑而不是静默消失', () => {
    const local = file(
      Array.from({ length: DICTIONARY_CAPACITY }, (_, index) =>
        dirtyEntry({ id: `l${index}`, word: `本地${index}`, createdAt: T1, modifiedAt: T1 }),
      ),
    );
    const pull = {
      entries: [
        remoteEntry({ id: 'old', word: '远端旧词', createdAt: T0, modifiedAt: T0, revision: 1 }),
      ],
      revision: 1,
      full: false,
    };
    const { file: next, push } = mergeDictionaryPull(local, pull, Date.parse(T2));

    expect(next.entries.filter((row) => row.deletedAt === null)).toHaveLength(DICTIONARY_CAPACITY);
    expect(next.entries).toHaveLength(DICTIONARY_CAPACITY + 1);
    expect(push.some((row) => row.deletedAt === T2)).toBe(true);
  });

  it('回执覆盖推送过且未再改动的行；推送期间又改过的行保持脏', () => {
    const pushed = [
      dirtyEntry({ id: 'a', word: '飞轮', frequencyUsed: 1 }),
      dirtyEntry({ id: 'b', word: '葫芦' }),
    ];
    const current = [
      pushed[0] as DictionaryEntry,
      { ...(pushed[1] as DictionaryEntry), frequencyUsed: 9 },
    ];
    const receipt = [
      remoteEntry({ id: 'a', word: '飞轮', frequencyUsed: 1, revision: 11 }),
      remoteEntry({ id: 'b', word: '葫芦', revision: 12 }),
    ];
    const next = applyDictionaryReceipt(current, pushed, receipt);

    expect(next.map((row) => [row.id, row.revision, row.frequencyUsed])).toEqual([
      ['a', 11, 1],
      ['b', null, 9],
    ]);
  });
});
