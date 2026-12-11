import { describe, expect, it } from 'vitest';

import {
  DICTIONARY_CAPACITY,
  DICTIONARY_ENTRY_SCHEMA,
  DICTIONARY_FILE_SCHEMA,
  DICTIONARY_INJECTION_LIMIT,
  DICTIONARY_ROWS_SCHEMA,
  DICTIONARY_SOURCE_SCHEMA,
  DICTIONARY_PUSH_ENTRY_SCHEMA,
  VOCABULARY_TERM_SCHEMA,
  checkDictionaryWord,
  countDictionaryHitsWithoutSegmenter,
  enforceDictionaryCapacity,
  noteDictionaryUsage,
  noteDictionaryWordUsage,
  normalizeDictionaryWord,
  observeDictionaryHeardAs,
  renameDictionaryEntry,
  selectVocabularyInjection,
  toDictionaryPushEntry,
  upsertDictionaryWord,
  type DictionaryEntry,
} from './dictionary.js';

/**
 * Cross-terminal invariant assertion.
 *
 * These rules were previously scattered in desktop private code, and each mobile platform had its own set of rules: therefore, each of these rules here
 * An assertion that both "the desktop has not degraded" and "the mobile version has not split off" are true at the same time.
 */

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

describe('归一化', () => {
  it('折叠全半角与大小写，但不做繁简归一化', () => {
    expect(normalizeDictionaryWord('Ｐｒｅｓｓａｙ')).toBe(normalizeDictionaryWord('pressay'));
    expect(normalizeDictionaryWord('  Pressay ')).toBe('pressay');
    expect(normalizeDictionaryWord('飞轮')).not.toBe(normalizeDictionaryWord('飛輪'));
  });
});

describe('来源', () => {
  it('API 与本地共用的词条来源不再接受 composer_edit', () => {
    expect(DICTIONARY_SOURCE_SCHEMA.options).toEqual(['manual', 'import', 'learned']);
    expect(DICTIONARY_SOURCE_SCHEMA.safeParse('composer_edit').success).toBe(false);
  });
});

describe('容量淘汰', () => {
  const filler = (count: number, ageDays: number): DictionaryEntry[] =>
    Array.from({ length: count }, (_, index) =>
      entry({
        word: `占位${String(index).padStart(4, '0')}`,
        createdAt: new Date(NOW - ageDays * DAY).toISOString(),
      }),
    );

  it('手动条目与置顶条目永不淘汰，被挤掉的是自动来源里排序最末的', () => {
    const rows = [
      ...filler(DICTIONARY_CAPACITY - 1, 400),
      entry({ word: '手动词', source: 'manual' }),
      entry({ word: '置顶词', pinned: true }),
    ];
    const kept = enforceDictionaryCapacity(rows, NOW);

    expect(kept).toHaveLength(DICTIONARY_CAPACITY);
    expect(kept.some((row) => row.word === '手动词')).toBe(true);
    expect(kept.some((row) => row.word === '置顶词')).toBe(true);
  });

  it('刚学到的词不该被一年前的旧词挤掉——淘汰按排序而不是按创建时间', () => {
    const rows = [
      ...filler(DICTIONARY_CAPACITY, 400),
      entry({ word: '新词', createdAt: new Date(NOW).toISOString() }),
    ];
    const kept = enforceDictionaryCapacity(rows, NOW);

    expect(kept).toHaveLength(DICTIONARY_CAPACITY);
    expect(kept.some((row) => row.word === '新词')).toBe(true);
  });

  it('墓碑单独裁剪，不占活条目的名额', () => {
    const rows = [
      ...filler(10, 400),
      entry({ word: '墓碑词', deletedAt: new Date(NOW).toISOString() }),
    ];
    const kept = enforceDictionaryCapacity(rows, NOW);

    expect(kept.filter((row) => row.deletedAt !== null)).toHaveLength(1);
    expect(kept.filter((row) => row.deletedAt === null)).toHaveLength(10);
  });
});

describe('注入取词', () => {
  it('口述词表注入只包含仍有效的词条', () => {
    const injection = selectVocabularyInjection(
      [entry({ word: '活词' }), entry({ word: '死词', deletedAt: new Date(NOW).toISOString() })],
      NOW,
    );

    expect(injection.map((term) => term.word)).toEqual(['活词']);
  });

  it('超过注入上限时按排序截断，而不是按插入顺序', () => {
    const rows = [
      ...Array.from({ length: DICTIONARY_INJECTION_LIMIT + 50 }, (_, index) =>
        entry({ word: `自动${String(index).padStart(4, '0')}` }),
      ),
      entry({ word: '手动词', source: 'manual' }),
    ];
    const injection = selectVocabularyInjection(rows, NOW);

    expect(injection).toHaveLength(DICTIONARY_INJECTION_LIMIT);
    // The hand verb is added last; if taken in insertion order, it will be discarded, but if taken in sorting order, it must be placed first.
    expect(injection[0]?.word).toBe('手动词');
  });

  it('没有误听形的词条同样进注入，只是 heardAs 为空数组', () => {
    const injection = selectVocabularyInjection(
      [entry({ word: '飞轮', heardAs: ['非轮'] }), entry({ word: '裸词' })],
      NOW,
    );
    // The order is determined by the sorting rules, with additional cases covering other scenarios; here, only two cases are asserted, both of which are present and have isomorphic shapes.
    expect([...injection].sort((a, b) => a.word.localeCompare(b.word))).toEqual(
      [
        { word: '裸词', heardAs: [] },
        { word: '飞轮', heardAs: ['非轮'] },
      ].sort((a, b) => a.word.localeCompare(b.word)),
    );
  });

  it('注入词条不共享条目里的数组——调用方改了它不该污染词典', () => {
    const source = entry({ word: '飞轮', heardAs: ['非轮'] });
    const injection = selectVocabularyInjection([source], NOW);
    injection[0]?.heardAs.push('肥轮');

    expect(source.heardAs).toEqual(['非轮']);
  });
});

describe('命中回写', () => {
  it('没有命中时返回 null，调用方据此跳过写盘', () => {
    expect(noteDictionaryUsage([entry({ word: '飞轮' })], '今天没提到它。', NOW)).toBeNull();
    expect(noteDictionaryUsage([], '飞轮', NOW)).toBeNull();
  });

  it('命中只落在活条目上，墓碑不计数', () => {
    const rows = [
      entry({ word: '飞轮' }),
      entry({ word: '深度', deletedAt: new Date(NOW).toISOString() }),
    ];
    const next = noteDictionaryUsage(rows, '深度飞轮的飞轮转起来了。', NOW);

    expect(next?.find((row) => row.word === '飞轮')?.frequencyUsed).toBe(2);
    expect(next?.find((row) => row.word === '深度')?.frequencyUsed).toBe(0);
  });
});

describe('无 Intl.Segmenter 时的命中统计（移动端 Hermes）', () => {
  it('中文词条按连续汉字命中，不再恒为零', () => {
    const hits = countDictionaryHitsWithoutSegmenter('深度飞轮的飞轮转起来了。', [
      '飞轮',
      '深度飞轮',
    ]);

    expect(hits.get('飞轮')).toBe(2);
    expect(hits.get('深度飞轮')).toBe(1);
  });

  it('拉丁词条不从词中间命中，词后紧跟标点时照样命中', () => {
    const hits = countDictionaryHitsWithoutSegmenter(
      'Pressay works. Pressays do not, Deep Flywheel!',
      ['Pressay', 'Deep Flywheel', 'ress'],
    );

    expect(hits.get('Pressay')).toBe(1);
    expect(hits.get('Deep Flywheel')).toBe(1);
    expect(hits.has('ress')).toBe(false);
  });

  it('中英混排时两类词条各自命中', () => {
    const hits = countDictionaryHitsWithoutSegmenter('今天用Pressay写了飞轮周报', [
      'Pressay',
      '飞轮',
    ]);

    expect(hits.get('Pressay')).toBe(1);
    expect(hits.get('飞轮')).toBe(1);
  });
});

describe('坏行只丢那一行', () => {
  it('逐行解析：一行读不出来不影响其余的行', () => {
    const rows = DICTIONARY_ROWS_SCHEMA.parse([
      entry({ id: '1', word: '飞轮', source: 'manual' }),
      // The `strict` entry will fail on the entire line if an unknown field is encountered. Previously, it would cause **the entire array** to return empty.
      {
        id: '2',
        word: '麦克风',
        source: 'manual',
        createdAt: new Date(NOW).toISOString(),
        extra: 1,
      },
      { id: '3', word: '普瑞赛', source: 'manual', createdAt: 'nope' },
      'not an object',
    ]);

    expect(rows.map((row) => row.word)).toEqual(['飞轮']);
  });

  it('整份不是数组时解析失败：归容器级损坏由写者隔离，不得读成空词典', () => {
    expect(DICTIONARY_ROWS_SCHEMA.safeParse({ broken: true }).success).toBe(false);
    expect(
      DICTIONARY_FILE_SCHEMA.safeParse({ revision: 1, entries: { broken: true } }).success,
    ).toBe(false);
  });
});

describe('词形校验', () => {
  it('形态红线对手动来源同样有效，只放宽长度', () => {
    expect(checkDictionaryWord('的').ok).toBe(false);
    expect(checkDictionaryWord('飞轮\n麦克风').ok).toBe(false);
    expect(checkDictionaryWord('12345').ok).toBe(false);
    expect(checkDictionaryWord('https://pressay.ai').ok).toBe(false);
    expect(checkDictionaryWord('a'.repeat(101)).ok).toBe(false);
    expect(checkDictionaryWord('  深度飞轮  ')).toEqual({ ok: true, word: '深度飞轮' });
    expect(checkDictionaryWord('a'.repeat(80)).ok).toBe(true);
  });

  it.each(['a'.repeat(81), '汉'.repeat(100), '𠀀'.repeat(50)])(
    '长词在校验、落盘、同步与口述词典中完整保留：%s',
    (word) => {
      expect(checkDictionaryWord(`  ${word}  `)).toEqual({ ok: true, word });
      const row = entry({ id: 'long-word', word, source: 'manual' });

      expect(DICTIONARY_ENTRY_SCHEMA.parse(row).word).toBe(word);
      expect(DICTIONARY_FILE_SCHEMA.parse({ revision: 0, entries: [row] }).entries).toEqual([row]);
      expect(DICTIONARY_PUSH_ENTRY_SCHEMA.parse(toDictionaryPushEntry(row)).word).toBe(word);
      const vocabulary = selectVocabularyInjection([row], NOW);

      expect(vocabulary).toHaveLength(1);
      expect(VOCABULARY_TERM_SCHEMA.parse(vocabulary[0]).word).toBe(word);
    },
  );

  it('按归一化后的 UTF-16 长度拒绝超长词，不让界面与存储口径分叉', () => {
    expect(checkDictionaryWord(`  ${'Ａ'.repeat(100)}  `)).toEqual({
      ok: true,
      word: 'A'.repeat(100),
    });
    for (const word of ['a'.repeat(101), `${'𠀀'.repeat(50)}a`]) {
      expect(checkDictionaryWord(word)).toEqual({ ok: false, reason: 'too-long' });
      const row = entry({ id: 'too-long', word });
      expect(DICTIONARY_ENTRY_SCHEMA.safeParse(row).success).toBe(false);
      expect(DICTIONARY_PUSH_ENTRY_SCHEMA.safeParse(toDictionaryPushEntry(row)).success).toBe(
        false,
      );
      expect(VOCABULARY_TERM_SCHEMA.safeParse({ word, heardAs: [] }).success).toBe(false);
    }
  });
});

describe('容量', () => {
  it('导入来源也在淘汰池里——不是手动的都能淘汰，否则上限形同虚设', () => {
    const rows = Array.from({ length: DICTIONARY_CAPACITY + 2 }, (_, index) =>
      entry({ word: `导入${String(index)}`, source: 'import' }),
    );

    expect(enforceDictionaryCapacity(rows, NOW)).toHaveLength(DICTIONARY_CAPACITY);
  });
});

describe('取词去重', () => {
  it('归一化后相同的词形只注入一次', () => {
    const injection = selectVocabularyInjection(
      [
        entry({ word: 'Pressay', source: 'manual' }),
        entry({ word: 'pressay', id: 'b', source: 'manual' }),
        entry({ word: 'Ｐｒｅｓｓａｙ', id: 'c', source: 'manual' }),
        entry({ word: '飞轮', id: 'd', source: 'manual' }),
      ],
      NOW,
    );

    expect(injection).toHaveLength(2);
  });
});

describe('两端共用的写入', () => {
  it('复活保留使用次数与已观察到的读法', () => {
    const rows = [
      entry({
        word: '飞轮',
        frequencyUsed: 7,
        heardAs: ['非轮'],
        deletedAt: new Date(NOW).toISOString(),
      }),
    ];
    const result = upsertDictionaryWord(rows, {
      word: '飞轮',
      source: 'import',
      id: 'new',
      nowIso: new Date(NOW).toISOString(),
    });

    expect(result.status).toBe('revived');
    expect(result.status === 'revived' && result.entry.frequencyUsed).toBe(7);
    expect(result.status === 'revived' && result.entry.heardAs).toEqual(['非轮']);
  });

  it('改词形清空读法、转手动、拒绝与已有条目重名', () => {
    const rows = [entry({ word: '瑞赛', heardAs: ['瑞塞'] }), entry({ word: '飞轮', id: 'b' })];
    const renamed = renameDictionaryEntry(rows, '瑞赛', '普瑞赛');

    expect(renamed.status === 'renamed' && renamed.entry.heardAs).toEqual([]);
    expect(renamed.status === 'renamed' && renamed.entry.source).toBe('manual');
    expect(renameDictionaryEntry(rows, '瑞赛', '飞轮').status).toBe('duplicate');
    expect(renameDictionaryEntry(rows, '瑞赛', '的').status).toBe('invalid');
  });

  it('读法按观察累积，满三条淘汰最旧的一条', () => {
    let rows: DictionaryEntry[] = [entry({ word: '普瑞赛' })];
    for (const heard of ['普瑞塞', '普锐赛', '扑瑞赛', '普瑞晒']) {
      rows = observeDictionaryHeardAs(rows, '普瑞赛', heard) ?? rows;
    }

    expect(rows[0]?.heardAs).toEqual(['普锐赛', '扑瑞赛', '普瑞晒']);
    expect(observeDictionaryHeardAs(rows, '普瑞赛', '普瑞晒')).toBeNull();
  });
});

/* -------------------------------------------------------------------------- */
/* Cross-device merging                                               */
/* -------------------------------------------------------------------------- */

import {
  DICTIONARY_TOMBSTONE_RETENTION_DAYS,
  applyDictionaryReceipt,
  deleteDictionaryEntries,
  mergeDictionaryEntry,
  mergeDictionaryPull,
  pinDictionaryEntry,
  pruneDictionaryTombstones,
  type DictionaryFile,
} from './dictionary.js';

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

describe('合并：同 id', () => {
  it('modifiedAt 较新的一侧决定内容，使用统计取并集', () => {
    const local = dirtyEntry({
      id: 'a',
      word: '飞轮',
      modifiedAt: T2,
      frequencyUsed: 1,
      lastUsedAt: T2,
      pinned: true,
    });
    const remote = remoteEntry({
      id: 'a',
      word: '飛輪',
      modifiedAt: T1,
      frequencyUsed: 5,
      lastUsedAt: T1,
      heardAs: ['非轮'],
    });
    const merged = mergeDictionaryEntry(local, remote);

    expect(merged.word).toBe('飞轮');
    expect(merged.pinned).toBe(true);
    expect(merged.heardAs).toEqual([]);
    expect(merged.frequencyUsed).toBe(5);
    expect(merged.lastUsedAt).toBe(T2);
  });

  it('相等的 modifiedAt 视为相同，取服务端那份；墓碑较新即删除传播', () => {
    const local = dirtyEntry({ id: 'a', word: '飞轮', modifiedAt: T1 });
    const remote = remoteEntry({ id: 'a', word: '飞轮', modifiedAt: T1, source: 'manual' });

    expect(mergeDictionaryEntry(local, remote).source).toBe('manual');

    const deleted = remoteEntry({ id: 'a', word: '飞轮', modifiedAt: T2, deletedAt: T2 });

    expect(mergeDictionaryEntry(local, deleted).deletedAt).toBe(T2);
    expect(mergeDictionaryEntry(deleted, local).deletedAt).toBe(T2);
  });
});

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

describe('墓碑回收', () => {
  it('只回收已同步且超过保留期的墓碑；未同步的墓碑不论多旧都留着', () => {
    const now = Date.parse(T2);
    const old = new Date(now - (DICTIONARY_TOMBSTONE_RETENTION_DAYS + 1) * DAY).toISOString();
    const rows = [
      remoteEntry({ id: 'synced-old', deletedAt: old, revision: 1 }),
      dirtyEntry({ id: 'unsynced-old', deletedAt: old }),
      remoteEntry({ id: 'synced-fresh', deletedAt: T1, revision: 2 }),
      remoteEntry({ id: 'live', revision: 3 }),
    ];

    expect(pruneDictionaryTombstones(rows, now).map((row) => row.id)).toEqual([
      'unsynced-old',
      'synced-fresh',
      'live',
    ]);
  });
});

describe('内容变更推进 modifiedAt 并置脏，使用统计只置脏', () => {
  it('加词、改词形、记误听形、删除与置顶都推进 modifiedAt 且 revision 为 null；命中回写只置 null', () => {
    const created = upsertDictionaryWord([], {
      word: '飞轮',
      source: 'manual',
      id: 'a',
      nowIso: T1,
    });

    expect(created.status === 'created' && created.entry).toMatchObject({
      modifiedAt: T1,
      revision: null,
    });
    const rows = (created.status === 'created' ? created.rows : []).map((row) => ({
      ...row,
      revision: 5,
    }));

    const renamed = renameDictionaryEntry(rows, 'a', '飞轮科技', T2);

    expect(renamed.status === 'renamed' && renamed.entry).toMatchObject({
      modifiedAt: T2,
      revision: null,
    });

    const observed = observeDictionaryHeardAs(rows, 'a', '非轮', T2);

    expect(observed?.[0]).toMatchObject({ modifiedAt: T2, revision: null });

    expect(deleteDictionaryEntries(rows, ['a'], T2)[0]).toMatchObject({
      modifiedAt: T2,
      revision: null,
    });
    expect(pinDictionaryEntry(rows, 'a', true, T2)[0]).toMatchObject({
      modifiedAt: T2,
      revision: null,
    });

    const used = noteDictionaryUsage(rows, '今天聊到飞轮。', Date.parse(T2));

    expect(used?.[0]).toMatchObject({ frequencyUsed: 1, modifiedAt: T1, revision: null });
  });

  it('记误听形不回拨 modifiedAt：观察时刻不晚于现值时取现值之后 1 毫秒，合并里胜过服务端那份', () => {
    const created = upsertDictionaryWord([], {
      word: '飞轮',
      source: 'manual',
      id: 'a',
      nowIso: T2,
    });
    const rows = (created.status === 'created' ? created.rows : []).map((row) => ({
      ...row,
      revision: 5,
    }));

    const earlier = observeDictionaryHeardAs(rows, 'a', '非轮', T1);
    const later = new Date(Date.parse(T2) + 1).toISOString();

    expect(earlier?.[0]).toMatchObject({ heardAs: ['非轮'], modifiedAt: later, revision: null });
    expect(observeDictionaryHeardAs(rows, 'a', '非轮', T2)?.[0]).toMatchObject({
      modifiedAt: later,
    });

    // This local change must win in the merge and not be overwritten by the server with the same modifiedAt.
    const merged = mergeDictionaryEntry(earlier![0]!, rows[0]!);

    expect(merged.heardAs).toEqual(['非轮']);
  });
});

describe('按词形回写键盘统计的命中', () => {
  it('按规范化词形匹配活条目累加次数，最近使用不回退到更早的时间', () => {
    const later = '2026-09-05T00:00:00.000Z';
    const earlier = '2026-09-01T00:00:00.000Z';
    const rows = [entry({ word: 'Pressay', lastUsedAt: later })];
    const next = noteDictionaryWordUsage(rows, [{ word: 'pressay', count: 2 }], earlier);

    expect(next?.[0]).toMatchObject({ frequencyUsed: 2, lastUsedAt: later, revision: null });
  });

  it('没有匹配的活条目或次数不合法时返回 null', () => {
    const rows = [entry({ word: '飞轮' })];

    expect(
      noteDictionaryWordUsage(rows, [{ word: '不存在', count: 1 }], '2026-09-01T00:00:00.000Z'),
    ).toBeNull();
    expect(
      noteDictionaryWordUsage(rows, [{ word: '飞轮', count: 0 }], '2026-09-01T00:00:00.000Z'),
    ).toBeNull();
  });
});
