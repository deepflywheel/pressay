import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import type { DictionaryEntry, DictionaryFile } from '@pressay/contracts';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Dictionary cross-device synchronization wiring on desktop: with since pulling → merging → writing locally → pushing dirty lines → backfill overwriting.
 * The merging rules are inherent in the contract package testing; what matters here is the process sequence, cursor landing, switching accounts for termination, and "synchronous write-back to prevent further synchronization triggers."
 */

const userData = mkdtempSync(path.join(tmpdir(), 'pressay-dictionary-sync-'));

vi.mock('electron', () => ({
  app: { getPath: (): string => userData, getVersion: (): string => '0.0.0-test' },
  screen: { getPrimaryDisplay: () => ({ workArea: { x: 0, y: 0, width: 1_440, height: 900 } }) },
}));

const listMock = vi.fn();
const mergeMock = vi.fn();
vi.mock('../../src/main/api/api-client.js', () => ({
  apiClient: {
    listDictionaryEntries: (...args: unknown[]) => listMock(...args),
    mergeDictionaryEntries: (...args: unknown[]) => mergeMock(...args),
  },
}));

let ownerId = 'sync-user';
vi.mock('../../src/main/account/auth-store.js', () => ({
  authStore: {
    accessToken: async () => 'token',
    snapshot: () => ({ signedIn: true, user: { id: ownerId } }),
    on: () => undefined,
  },
}));

const { localData } = await import('../../src/main/storage/local-data.js');
const { dictionaryStore } = await import('../../src/main/dictionary/dictionary-store.js');
const { dictionarySync } = await import('../../src/main/dictionary/dictionary-sync.js');
// Unconnected synchronization is a null operation (E2E Profile); what is tested here is the process after wiring.
dictionarySync.wire();

const T0 = '2026-08-01T00:00:00.000Z';
const T1 = '2026-08-02T00:00:00.000Z';

function remote(
  overrides: Partial<DictionaryEntry> & { id: string; revision: number },
): DictionaryEntry {
  return {
    word: overrides.id,
    source: 'import',
    createdAt: T0,
    modifiedAt: T0,
    heardAs: [],
    frequencyUsed: 0,
    lastUsedAt: null,
    pinned: false,
    deletedAt: null,
    ...overrides,
  };
}

function file(owner: string): string {
  const directory = path.join(userData, 'accounts', owner);
  mkdirSync(directory, { recursive: true });
  return path.join(directory, 'dictionary.json');
}

function stored(owner: string): DictionaryFile {
  return JSON.parse(readFileSync(file(owner), 'utf8')) as DictionaryFile;
}

/** Server reply: Assign a new serial number to each row pushed up. */
let nextRevision = 100;
function receiptFor(entries: DictionaryEntry[]): DictionaryEntry[] {
  return entries.map((row) => ({ ...row, revision: (nextRevision += 1) }));
}

beforeEach(() => {
  ownerId = 'sync-user';
  writeFileSync(file(ownerId), JSON.stringify({ revision: 0, entries: [] }), 'utf8');
  localData.bind('reset');
  localData.bind(ownerId);
  listMock.mockReset();
  mergeMock.mockReset();
});

afterAll(() => {
  vi.useRealTimers();
  localData.unbind();
  rmSync(userData, { recursive: true, force: true });
});

describe('同步流程', () => {
  it('带游标拉取，合并落盘，只推脏行，回执定号，游标随文件落盘', async () => {
    dictionaryStore.add('本地词');
    listMock.mockResolvedValue({
      ok: true,
      data: {
        entries: [remote({ id: 'remote', word: '远端词', revision: 7, frequencyUsed: 2 })],
        revision: 7,
        full: true,
      },
    });
    mergeMock.mockImplementation(async (_token: string, entries: DictionaryEntry[]) => ({
      ok: true,
      data: { entries: receiptFor(entries) },
    }));

    await dictionarySync.request();

    expect(listMock).toHaveBeenCalledWith('token', 0);
    expect(mergeMock).toHaveBeenCalledTimes(1);
    const pushed = mergeMock.mock.calls[0]?.[1] as DictionaryEntry[];

    expect(pushed.map((row) => row.word)).toEqual(['本地词']);

    const saved = stored(ownerId);

    expect(saved.revision).toBe(7);
    expect(saved.entries.every((row) => row.revision !== null)).toBe(true);
    expect(saved.entries.map((row) => [row.word, row.frequencyUsed]).sort()).toEqual([
      ['本地词', 0],
      ['远端词', 2],
    ]);
    expect(dictionaryStore.dirty()).toEqual([]);

    // Second round: Using the last account number as the since value, no dirty lines will be pushed if there are none.
    listMock.mockResolvedValue({ ok: true, data: { entries: [], revision: 7, full: false } });
    await dictionarySync.request();

    expect(listMock).toHaveBeenLastCalledWith('token', 7);
    expect(mergeMock).toHaveBeenCalledTimes(1);
  });

  it('拉取失败即放弃这一次，本地不动、脏行留着、不推送', async () => {
    dictionaryStore.add('本地词');
    listMock.mockResolvedValue({ ok: false, status: 0, message: 'offline', action: 'network' });

    await dictionarySync.request();

    expect(mergeMock).not.toHaveBeenCalled();
    expect(dictionaryStore.dirty().map((row) => row.word)).toEqual(['本地词']);
  });

  it('拉取期间换了账户：远端副本不写进新账户的目录', async () => {
    dictionaryStore.add('甲的词');
    listMock.mockImplementation(async () => {
      ownerId = 'another-user';
      writeFileSync(file(ownerId), JSON.stringify({ revision: 0, entries: [] }), 'utf8');
      localData.bind(ownerId);
      return {
        ok: true,
        data: {
          entries: [remote({ id: 'remote', word: '甲的远端词', revision: 1 })],
          revision: 1,
          full: true,
        },
      };
    });

    await dictionarySync.request();

    expect(mergeMock).not.toHaveBeenCalled();
    expect(stored('another-user').entries).toEqual([]);
  });

  it('同步写回以 sync 为来源，本地写入以 local 为来源——去抖只认后者', async () => {
    const origins: string[] = [];
    const listener = (origin: string): void => {
      origins.push(origin);
    };
    dictionaryStore.on('changed', listener);
    listMock.mockResolvedValue({
      ok: true,
      data: {
        entries: [remote({ id: 'remote', word: '远端词', revision: 1 })],
        revision: 1,
        full: true,
      },
    });
    mergeMock.mockImplementation(async (_token: string, entries: DictionaryEntry[]) => ({
      ok: true,
      data: { entries: receiptFor(entries) },
    }));

    dictionaryStore.add('本地词');
    await dictionarySync.request();
    dictionaryStore.off('changed', listener);

    expect(origins[0]).toBe('local');
    expect(origins.slice(1).every((origin) => origin === 'sync')).toBe(true);
    expect(origins.length).toBeGreaterThan(1);
  });

  it('软删除、置顶与清空都是脏的内容变更，能作为墓碑或改动推送出去', async () => {
    vi.useFakeTimers({ now: Date.parse(T1) });
    dictionaryStore.add('要删的词');
    dictionaryStore.add('要清的词');
    const id = dictionaryStore.list().find((row) => row.word === '要删的词')?.id ?? '';
    dictionaryStore.remove(id);
    dictionaryStore.clear();
    vi.useRealTimers();

    listMock.mockResolvedValue({ ok: true, data: { entries: [], revision: 0, full: true } });
    mergeMock.mockImplementation(async (_token: string, entries: DictionaryEntry[]) => ({
      ok: true,
      data: { entries: receiptFor(entries) },
    }));
    await dictionarySync.request();

    const pushed = mergeMock.mock.calls[0]?.[1] as DictionaryEntry[];

    expect(pushed).toHaveLength(2);
    expect(pushed.every((row) => row.deletedAt === T1 && row.modifiedAt === T1)).toBe(true);
    expect(dictionaryStore.dirty()).toEqual([]);
  });

  it('全量对账：本地已同步而服务端没有的行被物理删除', async () => {
    writeFileSync(
      file(ownerId),
      JSON.stringify({
        revision: 5,
        entries: [
          remote({ id: 'pruned', word: '已回收的墓碑', deletedAt: T0, revision: 2 }),
          remote({ id: 'kept', word: '还在的词', revision: 5 }),
        ],
      }),
      'utf8',
    );
    localData.bind('reset');
    localData.bind(ownerId);
    listMock.mockResolvedValue({
      ok: true,
      data: {
        entries: [remote({ id: 'kept', word: '还在的词', revision: 5 })],
        revision: 9,
        full: true,
      },
    });

    await dictionarySync.request();

    expect(listMock).toHaveBeenCalledWith('token', 5);
    expect(stored(ownerId).entries.map((row) => row.id)).toEqual(['kept']);
    expect(stored(ownerId).revision).toBe(9);
  });
});
