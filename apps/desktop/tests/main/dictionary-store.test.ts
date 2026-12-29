import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { DICTIONARY_INJECTION_LIMIT } from '@pressay/contracts';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Boundary assertion for dictionary storage.
 *
 * These are the few items in 0.8 that are most likely to be silently broken in implementation: Deletion just means deletion, manual entries are not eliminated.
 * Inject sorting instead of insertion order, and read from old versions without migration.
 */

const userData = mkdtempSync(path.join(tmpdir(), 'pressay-dictionary-'));

vi.mock('electron', () => ({
  app: { getPath: (): string => userData, getVersion: (): string => '0.0.0-test' },
  screen: { getPrimaryDisplay: () => ({ workArea: { x: 0, y: 0, width: 1_440, height: 900 } }) },
}));

const { localData } = await import('../../src/main/storage/local-data.js');
const { dictionaryStore } = await import('../../src/main/dictionary/dictionary-store.js');

// Dictionary belongs to the account directory.
const OWNER = 'dictionary-user';
localData.bind(OWNER);
const accountDirectory = path.join(userData, 'accounts', OWNER);
mkdirSync(accountDirectory, { recursive: true });
const dictionaryFile = path.join(accountDirectory, 'dictionary.json');

function rawRows(): { word: string; source: string; deletedAt: string | null }[] {
  return (JSON.parse(readFileSync(dictionaryFile, 'utf8')) as { entries: never[] }).entries;
}

const EMPTY_FILE = JSON.stringify({ revision: 0, entries: [] });

beforeEach(() => {
  writeFileSync(dictionaryFile, EMPTY_FILE, 'utf8');
  // File is rewritten directly: The storage layer is read again, rather than using clear() (which now creates a tombstone instead of clearing it).
  localData.bind('other-owner');
  localData.bind(OWNER);
});

afterAll(() => {
  localData.unbind();
  rmSync(userData, { recursive: true, force: true });
});

describe('软删除', () => {
  it('删过的词再次加入会复活——删除只是删除，不是永久否决', () => {
    dictionaryStore.add('飞轮');
    const first = dictionaryStore.list()[0];
    dictionaryStore.remove(first?.id ?? '');

    expect(dictionaryStore.list()).toHaveLength(0);

    const revived = dictionaryStore.add('飞轮');

    expect(revived.status).toBe('written');
    expect(dictionaryStore.list().map((entry) => entry.word)).toEqual(['飞轮']);
  });

  it('复活保留使用次数——那是这个词在这台设备上的真实历史', () => {
    dictionaryStore.add('飞轮');
    dictionaryStore.noteUsage('今天又提到了飞轮。');

    expect(dictionaryStore.list()[0]?.frequencyUsed).toBe(1);

    dictionaryStore.remove(dictionaryStore.list()[0]?.id ?? '');
    dictionaryStore.add('飞轮');

    expect(dictionaryStore.list()[0]?.frequencyUsed).toBe(1);
  });

  it('删除保留数据行而不是抹掉——它要能作为删除本身传播出去', () => {
    dictionaryStore.add('Pressay');
    dictionaryStore.remove(dictionaryStore.list()[0]?.id ?? '');

    expect(rawRows().filter((row) => row.deletedAt !== null)).toHaveLength(1);
  });
});

describe('去重与归一化', () => {
  it('大小写与全半角归一后视为同一个词', () => {
    dictionaryStore.add('Pressay');
    dictionaryStore.add('pressay');
    dictionaryStore.add('Ｐｒｅｓｓａｙ');

    expect(dictionaryStore.list()).toHaveLength(1);
  });
});

describe('注入', () => {
  it('取排序后的前 N 条，而不是插入顺序的最后 N 条', () => {
    for (let index = 0; index < DICTIONARY_INJECTION_LIMIT + 5; index += 1) {
      dictionaryStore.add(`词条${String(index)}`, 'import');
    }
    dictionaryStore.add('手动词', 'manual');

    const words = dictionaryStore.injection().map((term) => term.word);

    expect(words).toHaveLength(DICTIONARY_INJECTION_LIMIT);
    // The manual entry is added last, and the insertion order will place it at the end; the sorting method must put it first.
    expect(words[0]).toBe('手动词');
  });

  it('命中回写让最近用过的词排到前面', () => {
    dictionaryStore.add('冷门词', 'import');
    dictionaryStore.add('热门词', 'import');
    dictionaryStore.noteUsage('今天又提到了热门词。');

    expect(dictionaryStore.injection()[0]?.word).toBe('热门词');
    expect(dictionaryStore.list().find((entry) => entry.word === '热门词')?.frequencyUsed).toBe(1);
  });
});

describe('坏行不拖垮整本词典', () => {
  it('一行读不出来只丢那一行，其余照常读出并写回', async () => {
    writeFileSync(
      dictionaryFile,
      JSON.stringify({
        revision: 3,
        entries: [
          {
            id: '1',
            word: 'Pressay',
            source: 'manual',
            createdAt: '2026-08-01T00:00:00.000Z',
            modifiedAt: '2026-08-01T00:00:00.000Z',
            heardAs: [],
            frequencyUsed: 0,
            lastUsedAt: null,
            pinned: false,
            deletedAt: null,
            revision: 3,
          },
          // Unknown field: The entry schema is strict, and the entire parsing will fail here.
          {
            id: '2',
            word: '飞轮',
            source: 'import',
            createdAt: '2026-08-01T00:00:00.000Z',
            未知: 1,
          },
          { id: '3', word: '麦克风', source: 'manual', createdAt: 'not-a-date' },
        ],
      }),
      'utf8',
    );
    // In real scenarios, a file with bad lines is read **at startup**, so the module is reloaded with an empty cache instance.
    vi.resetModules();
    (await import('../../src/main/storage/local-data.js')).localData.bind(OWNER);
    const fresh = await import('../../src/main/dictionary/dictionary-store.js');

    expect(fresh.dictionaryStore.list().map((entry) => entry.word)).toEqual(['Pressay']);

    // After writing back, everything is still there—previously, the entire book was overwritten to an empty array, with no errors reported.
    fresh.dictionaryStore.add('新词');

    expect(fresh.dictionaryStore.list().map((entry) => entry.word)).toEqual(['Pressay', '新词']);
  });
});

describe('整份读不出来不是空词典', () => {
  it('容器级损坏：改名保留原字节、以空态启动，之后的写入不覆盖隔离件', async () => {
    writeFileSync(dictionaryFile, '[{"id":"1","word":"Pressay"', 'utf8');
    vi.resetModules();
    (await import('../../src/main/storage/local-data.js')).localData.bind(OWNER);
    const fresh = await import('../../src/main/dictionary/dictionary-store.js');

    expect(fresh.dictionaryStore.list()).toEqual([]);
    expect(existsSync(dictionaryFile)).toBe(false);
    const kept = readdirSync(accountDirectory).filter((name) =>
      name.startsWith('dictionary.json.corrupt-'),
    );

    expect(kept).toHaveLength(1);

    fresh.dictionaryStore.add('新词');

    expect(fresh.dictionaryStore.list().map((entry) => entry.word)).toEqual(['新词']);
    expect(readFileSync(path.join(accountDirectory, kept[0] ?? ''), 'utf8')).toBe(
      '[{"id":"1","word":"Pressay"',
    );
  });
});

describe('手动加词与改词形的校验', () => {
  it('形态红线对手动来源同样有效：单字符、跨行、纯数字都拒，并说出原因', () => {
    expect(dictionaryStore.add('的').status).toBe('invalid');
    expect(dictionaryStore.add('的').reason).toBe('too-short');
    expect(dictionaryStore.add('飞轮\n麦克风').reason).toBe('multiline');
    expect(dictionaryStore.add('12345').reason).toBe('digits-only');
    expect(dictionaryStore.add('x'.repeat(101)).reason).toBe('too-long');
    expect(dictionaryStore.list()).toHaveLength(0);
  });

  it('超长不再静默截断——用户看到的词和存下来的词必须是同一个', () => {
    const long = 'a'.repeat(120);

    expect(dictionaryStore.add(long).status).toBe('invalid');
    expect(dictionaryStore.list()).toHaveLength(0);
  });

  it('添加和编辑允许 100 长度，重读文件与口述注入仍完整保留', () => {
    const added = 'a'.repeat(100);
    const edited = '𠀀'.repeat(50);

    expect(dictionaryStore.add(added).status).toBe('written');
    const id = dictionaryStore.list()[0]?.id ?? '';

    expect(dictionaryStore.update(id, { word: edited }).status).toBe('written');
    expect(dictionaryStore.update(id, { word: `${edited}a` }).reason).toBe('too-long');
    localData.bind('other-owner');
    localData.bind(OWNER);

    expect(dictionaryStore.list().map((row) => row.word)).toEqual([edited]);
    expect(dictionaryStore.injection().map((row) => row.word)).toEqual([edited]);
    expect(rawRows().map((row) => row.word)).toEqual([edited]);
  });

  it('加一个已经在词典里的词会说出来，而不是静默无反应', () => {
    dictionaryStore.add('Pressay');

    expect(dictionaryStore.add('ｐｒｅｓｓａｙ').status).toBe('exists');
    expect(dictionaryStore.list()).toHaveLength(1);
  });

  it('改成另一条已有的词形被拒：重名两条会各占一个注入名额、各记一次使用', () => {
    dictionaryStore.add('普瑞赛');
    dictionaryStore.add('飞轮');
    const target = dictionaryStore.list().find((entry) => entry.word === '飞轮');
    const result = dictionaryStore.update(target?.id ?? '', { word: '普瑞赛' });

    expect(result.status).toBe('duplicate');
    expect(
      dictionaryStore
        .list()
        .map((entry) => entry.word)
        .sort(),
    ).toEqual(['普瑞赛', '飞轮']);
  });
});

describe('批量删除', () => {
  it('一次删掉多条，全部立即从列表消失', () => {
    dictionaryStore.add('甲词');
    dictionaryStore.add('乙词');
    dictionaryStore.add('丙词');
    const ids = dictionaryStore
      .list()
      .slice(0, 2)
      .map((entry) => entry.id);

    expect(dictionaryStore.forget(ids).map((entry) => entry.word)).toEqual(['丙词']);
  });
});

describe('一次 run 只写一次', () => {
  function fileVersion(): string {
    const stat = statSync(dictionaryFile);
    return `${String(stat.ino)}:${String(stat.mtimeMs)}:${String(stat.size)}`;
  }

  it('使用统计、加词与同步回执在事务里合并，结束时只落盘一次、只广播一次', async () => {
    dictionaryStore.add('飞轮');
    const before = fileVersion();
    const versions = new Set<string>();
    const origins: string[] = [];
    const listener = (origin: string): void => {
      origins.push(origin);
      versions.add(fileVersion());
    };
    dictionaryStore.on('changed', listener);

    await dictionaryStore.transaction(async () => {
      dictionaryStore.noteUsage('我们在飞轮上做了实验');
      await Promise.resolve();
      dictionaryStore.add('深度飞轮');
      // The file remains unchanged during the transaction period.
      expect(fileVersion()).toBe(before);
      const pushed = dictionaryStore.dirty();
      dictionaryStore.applyReceipt(
        pushed,
        pushed.map((row, index) => ({ ...row, revision: index + 1 })),
      );
      expect(fileVersion()).toBe(before);
    });
    dictionaryStore.off('changed', listener);

    expect(origins).toHaveLength(1);
    expect(versions.size).toBe(1);
    expect(fileVersion()).not.toBe(before);
    expect(
      rawRows()
        .map((row) => row.word)
        .sort(),
    ).toEqual(['深度飞轮', '飞轮']);
    expect(dictionaryStore.dirty()).toEqual([]);
    // All dirty lines have been registered with the receipt: The broadcast will be triggered based on the sync source, and no further round of pushes will be initiated.
    expect(origins[0]).toBe('sync');
  });

  it('事务里什么都没改就不写文件', async () => {
    dictionaryStore.add('飞轮');
    const before = fileVersion();
    await dictionaryStore.transaction(() => {
      dictionaryStore.noteUsage('这句话里没有词典词');
    });

    expect(fileVersion()).toBe(before);
  });

  it('换账户时作废事务里的内存：前一账户的改动不会写进新目录', async () => {
    await dictionaryStore.transaction(() => {
      dictionaryStore.add('甲的词');
      localData.bind('someone-else');
    });

    expect(existsSync(path.join(userData, 'accounts', 'someone-else', 'dictionary.json'))).toBe(
      false,
    );
    localData.bind(OWNER);
  });
});

describe('容器与未知字段', () => {
  it('entries 不是数组按容器级损坏隔离：空态启动、原字节保留，不读成空词典再写回', () => {
    // Randomly sort test cases, and use tmpdir for module-level sharing: Count only the isolated components generated in this test case, and remove it first.
    const keptBefore = new Set(
      readdirSync(accountDirectory).filter((name) => name.startsWith('dictionary.json.corrupt-')),
    );
    const corruptBytes = JSON.stringify({ revision: 3, entries: { broken: true } });
    writeFileSync(dictionaryFile, corruptBytes, 'utf8');
    localData.bind('other-owner');
    localData.bind(OWNER);

    expect(dictionaryStore.list()).toEqual([]);
    // Isolated writer: The original file name is retained, the original bytes remain unchanged, and the next write will be a new file.
    expect(existsSync(dictionaryFile)).toBe(false);
    const kept = readdirSync(accountDirectory).filter(
      (name) => name.startsWith('dictionary.json.corrupt-') && !keptBefore.has(name),
    );

    expect(kept).toHaveLength(1);
    expect(readFileSync(path.join(accountDirectory, kept[0] ?? ''), 'utf8')).toBe(corruptBytes);
    for (const name of kept) rmSync(path.join(accountDirectory, name), { force: true });
  });

  it('整份重写以读到的文件对象打底：未知顶层字段与 revision 原样保留', () => {
    writeFileSync(
      dictionaryFile,
      JSON.stringify({ revision: 2, entries: [], futureField: { nested: 1 } }),
      'utf8',
    );
    localData.bind('other-owner');
    localData.bind(OWNER);

    dictionaryStore.add('飞轮词');

    const written = JSON.parse(readFileSync(dictionaryFile, 'utf8')) as Record<string, unknown>;

    expect(written.futureField).toEqual({ nested: 1 });
    expect(written.revision).toBe(2);
    expect(written.entries).toHaveLength(1);
  });
});

describe('观察窗学词', () => {
  it('undoes a committed batch without touching manual entries or later edits', () => {
    dictionaryStore.add('Pressay');
    let undo: () => boolean = () => false;
    dictionaryStore.once('learned', (_changes, action) => {
      undo = action;
    });
    dictionaryStore.learn([
      { word: 'Pressay', heardAs: 'Press say' },
      { word: 'Soniox', heardAs: 'Sonics' },
    ]);
    expect(undo()).toBe(true);
    expect(dictionaryStore.list()).toMatchObject([{ word: 'Pressay', heardAs: [] }]);
    expect(undo()).toBe(false);
    dictionaryStore.once('learned', (_changes, action) => {
      undo = action;
    });
    dictionaryStore.learn([{ word: 'Pressay', heardAs: 'Press say' }]);
    dictionaryStore.learn([{ word: 'Pressay', heardAs: 'Press way' }]);
    expect(undo()).toBe(false);
  });
  it('ignores case and compatibility-only changes from older servers', () => {
    expect(dictionaryStore.learn([{ word: 'Pressay', heardAs: 'ｐｒｅｓｓａｙ' }])).toEqual([]);
    expect(dictionaryStore.list()).toEqual([]);
  });
  it('学到的词来源为 learned、带上被替换掉的误听形；已有的词只补误听形', () => {
    dictionaryStore.add('普瑞赛');
    const learned = dictionaryStore.learn([
      { word: '共和国', heardAs: '共和过' },
      { word: '普瑞赛', heardAs: '普瑞塞' },
      { word: 'x', heardAs: 'y' },
    ]);

    expect(learned.map((entry) => entry.word)).toEqual(['共和国']);
    const entries = dictionaryStore.list();
    const republic = entries.find((entry) => entry.word === '共和国');

    expect(republic).toMatchObject({
      source: 'learned',
      heardAs: ['共和过'],
      frequencyUsed: 0,
      pinned: false,
    });
    expect(entries.find((entry) => entry.word === '普瑞赛')).toMatchObject({
      source: 'manual',
      heardAs: ['普瑞塞'],
    });
    expect(
      rawRows()
        .map((row) => row.source)
        .sort(),
    ).toEqual(['learned', 'manual']);
  });

  it('删过的词再被学到即复活，删除只是删除', () => {
    dictionaryStore.add('共和国');
    const [entry] = dictionaryStore.list();
    dictionaryStore.remove(entry!.id);

    expect(dictionaryStore.list()).toHaveLength(0);
    const learned = dictionaryStore.learn([{ word: '共和国', heardAs: '共和过' }]);

    expect(learned).toEqual([{ id: entry!.id, word: '共和国' }]);
    expect(dictionaryStore.list()[0]).toMatchObject({ source: 'learned', deletedAt: null });
  });
});

describe('逐任务使用统计', () => {
  it('同一任务 ID 重放交付结果时，使用次数只记一次', () => {
    dictionaryStore.add('飞轮');
    dictionaryStore.noteTaskUsage('task-replayed', '今天又提到了飞轮。');
    dictionaryStore.noteTaskUsage('task-replayed', '今天又提到了飞轮。');

    expect(dictionaryStore.list()[0]?.frequencyUsed).toBe(1);

    dictionaryStore.noteTaskUsage('task-next', '飞轮还在转。');

    expect(dictionaryStore.list()[0]?.frequencyUsed).toBe(2);
  });

  it('终稿没有命中词条时不写文件，也不发出本地变更', () => {
    dictionaryStore.add('飞轮');
    const before = readFileSync(dictionaryFile, 'utf8');
    const origins: string[] = [];
    const listener = (origin: string): void => {
      origins.push(origin);
    };
    dictionaryStore.on('changed', listener);
    dictionaryStore.noteTaskUsage('task-no-hit', '这句话里没有词典词');
    dictionaryStore.off('changed', listener);

    expect(readFileSync(dictionaryFile, 'utf8')).toBe(before);
    expect(origins).toEqual([]);
  });
});
