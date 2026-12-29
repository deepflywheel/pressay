import { applyDictionaryLog } from '@pressay/local-storage';
import { expect, it, vi } from 'vitest';

vi.mock('@ohos.file.fs', () => ({ default: { accessSync: () => false } }));
vi.mock('@ohos.hilog', () => ({ default: {} }));
vi.mock('@ohos.util', () => ({ default: { generateRandomUUID: () => crypto.randomUUID() } }));

it('merges a mixed keyboard batch, cancels it once and isolates owners', async () => {
  const path = '../../harmony/entry/src/main/ets/pressay/PressayStore';
  const { PressayStore } = await import(path);
  let owner = 'a';
  let log = '';
  let snapshot: unknown = null;
  const store = Object.assign(Object.create(PressayStore.prototype), {
    root: 'test',
    authSnapshot: () => ({ ownerId: owner }),
    readObject: () => snapshot,
    readText: () => log,
    writeAtomic: (_path: string, value: string) => {
      log = value;
      return true;
    },
  });
  expect(store.appendLearned(owner, [{ word: 'Pressay', heardAs: 'ｐｒｅｓｓａｙ' }])).toEqual([]);
  expect(log).toBe('');
  const first = { word: 'Pressay', heardAs: 'Press say' };
  expect(store.appendLearned(owner, [first])).toHaveLength(1);
  expect(store.appendLearned(owner, [first])).toHaveLength(0);
  const changes = store.appendLearned(owner, [
    { word: 'Pressay', heardAs: 'Press way' },
    { word: 'Soniox', heardAs: 'Sonics' },
  ]);
  expect(changes[0].previous).toEqual(['Press say']);
  const merged = applyDictionaryLog([], log);
  snapshot = { entries: merged.rows, keyboardLogConsumed: merged.consumed };
  owner = 'b';
  expect(store.undoLearning('a', changes)).toBe(false);
  owner = 'a';
  expect(store.undoLearning('a', changes)).toBe(true);
  const result = applyDictionaryLog(merged.rows, log, merged.consumed);
  expect(result.rows.filter((row) => !row.deletedAt)).toMatchObject([
    { word: 'Pressay', heardAs: ['Press say'] },
  ]);
  expect(applyDictionaryLog(result.rows, log, result.consumed).changed).toBe(false);
});
