import { beforeEach, describe, expect, it, vi } from 'vitest';

const { request, files } = vi.hoisted(() => ({
  request: vi.fn(),
  files: new Map<string, string>(),
}));
vi.mock('@ohos.net.http', () => ({
  default: {
    RequestMethod: {},
    HttpDataType: {},
    createHttp: () => ({ request, destroy: vi.fn() }),
  },
}));
vi.mock('@ohos.file.fs', () => ({
  default: {
    OpenMode: { CREATE: 1, WRITE_ONLY: 2 },
    openSync: (name: string) => {
      files.set(name, '');
      return { fd: 1, tryLock: vi.fn() };
    },
    closeSync: vi.fn(),
    accessSync: (name: string) => name === 'root' || files.has(name),
    readTextSync: (name: string) => files.get(name),
    renameSync: (from: string, to: string) => {
      files.set(to, files.get(from)!);
      files.delete(from);
    },
    unlinkSync: (name: string) => files.delete(name),
  },
}));
vi.mock('@ohos.hilog', () => ({ default: {} }));
vi.mock('@ohos.util', () => ({ default: {} }));
vi.mock('../../harmony/entry/src/main/ets/ime/ImeVoiceSession', () => ({
  API_BASE_URL: 'https://example.test',
}));
vi.mock('../../harmony/entry/src/main/ets/ime/ProviderAdapters', () => ({
  SUPPORTED_PROVIDER_IDS: ['test'],
}));

const quotaPath = '../../harmony/entry/src/main/ets/ime/ImeQuota';
const storePath = '../../harmony/entry/src/main/ets/pressay/PressayStore';

describe('HarmonyOS IME session', () => {
  beforeEach(() => {
    request.mockReset();
    files.clear();
  });
  it.each([
    [401, 'current', true],
    [401, 'old', false],
    [503, 'current', false],
  ] as const)(
    '键盘预热配额请求返回 %i 时按请求凭据 %s 判定是否清理当前会话及停止任务',
    async (responseCode, accessToken, expired) => {
      const { requestQuotaSnapshot } = await import(quotaPath);
      const { PressayStore } = await import(storePath);
      const store = new PressayStore('root');
      store.onSessionInvalidated = vi.fn();
      files.set(
        store.authFile,
        JSON.stringify({ userId: 'owner', session: { accessToken: 'current' } }),
      );
      files.set(store.accountFile('owner'), '{}');
      request.mockResolvedValue({ responseCode });
      await requestQuotaSnapshot(store, accessToken, 'client');
      expect(store.authSnapshot().accessToken).toBe(expired ? null : 'current');
      expect(store.onSessionInvalidated).toHaveBeenCalledTimes(expired ? 1 : 0);
      expect(files.has(store.accountFile('owner'))).toBe(true);
    },
  );
});

it('键盘先收到删除回执时，旧会话不能登记，新会话按账号登记后才清理凭据', async () => {
  files.clear();
  const { PressayStore } = await import(storePath);
  const store = new PressayStore('root');
  store.writeAtomic = (name: string, value: string) => {
    files.set(name, value);
    return true;
  };
  const receipt = { 'X-Pressay-Account-Deleted': '1' };
  files.set(
    store.authFile,
    JSON.stringify({ userId: 'owner', session: { accessToken: 'current' } }),
  );
  expect(store.invalidateSession('old', receipt)).toBe(false);
  expect(store.hasPendingDeletion('owner')).toBe(false);
  expect(store.invalidateSession('current', receipt)).toBe(true);
  expect(store.hasPendingDeletion('owner')).toBe(true);
  expect(files.has(store.authFile)).toBe(false);
});

it('删除凭据失败时旧登录对重启后的键盘不可用，重试完成后才能使用新会话', async () => {
  files.clear();
  const { PressayStore } = await import(storePath);
  const store = new PressayStore('root');
  const auth = JSON.stringify({ userId: 'owner', session: { accessToken: 'old' } });
  files.set(store.authFile, auth);
  vi.spyOn(store, 'remove').mockImplementationOnce(() => {
    throw new Error('unlink failed');
  });
  expect(() => store.writeState(store.authFile, null)).toThrow('state_write_failed');
  expect(files.get(store.authFile)).toBe(auth);
  const restarted = new PressayStore('root');
  expect(restarted.authSnapshot().accessToken).toBeNull();
  restarted.writeState(store.authFile, null);
  expect(files.has(store.authFile)).toBe(false);
  expect(restarted.statePending(store.authFile)).toBe(false);
  files.set(store.authFile, JSON.stringify({ userId: 'owner', session: { accessToken: 'new' } }));
  expect(restarted.authSnapshot().accessToken).toBe('new');
});

it('偏好写盘失败后保留原件并锁定旧许可，成功重试后键盘才能恢复工作', async () => {
  files.clear();
  const { PressayStore } = await import(storePath);
  const store = new PressayStore('root');
  const path = store.accountFile('owner');
  const value = JSON.stringify({ preferences: { historyRetention: 'forever' } });
  files.set(path, value);
  files.set(
    store.authFile,
    JSON.stringify({ userId: 'owner', session: { accessToken: 'current' } }),
  );
  store.writeAtomic = () => false;
  expect(() => store.writeState(path, '{}')).toThrow('state_write_failed');
  expect(files.get(path)).toBe(value);
  expect(store.authSnapshot().accessToken).toBeNull();
  expect(store.preferences('owner')).toEqual({});
  store.writeAtomic = (name: string, text: string) => {
    files.set(name, text);
    return true;
  };
  store.writeState(path, JSON.stringify({ preferences: { historyRetention: 'none' } }));
  expect(store.authSnapshot().accessToken).toBe('current');
  expect(store.preferences('owner').historyRetention).toBe('none');
});

it('旧历史中较早的副本和无效的新行都不能覆盖合法记录，改写保留原始坏行和截断尾行', async () => {
  files.clear();
  const { PressayStore } = await import(storePath);
  const store = new PressayStore('root');
  store.writeAtomic = (name: string, text: string) => {
    files.set(name, text);
    return true;
  };
  const path = store.historyFile('owner');
  const valid = {
    id: 'same',
    status: 'closed',
    text: '原文',
    appName: null,
    detectedLanguage: null,
    wordCount: 1,
    durationMs: 0,
    createdAt: '2024-02-29T23:59:59.250Z',
  };
  const newer = { ...valid, createdAt: '2026-01-02T00:00:00Z', text: '无效' };
  const bad = [
    JSON.stringify({ ...newer, status: 'unknown' }),
    JSON.stringify({ ...newer, wordCount: -1 }),
    JSON.stringify({ ...newer, durationMs: undefined }),
    JSON.stringify({ ...newer, appName: false }),
    JSON.stringify({ ...newer, status: false, deletedAt: newer.createdAt }),
    JSON.stringify({ ...newer, createdAt: '2026-02-29T00:00:00Z' }),
    'null',
    '{',
  ].join('\n');
  const old = { ...valid, text: '过期版本', createdAt: '2020-01-01T00:00:00Z' };
  files.set(path, [JSON.stringify(valid), JSON.stringify(old), bad].join('\n'));
  expect(JSON.parse(store.history('owner'))).toEqual(valid);
  expect(() => store.writeHistory('owner', JSON.stringify({ ...newer, wordCount: '0' }))).toThrow(
    'invalid_history_row',
  );
  store.writeHistory('owner', JSON.stringify({ id: 'another', deletedAt: newer.createdAt }));
  expect(JSON.parse(store.history('owner'))).toEqual(valid);
  expect(files.get(path)?.endsWith(bad)).toBe(true);
  store.writeHistory('owner', JSON.stringify({ id: 'same', deletedAt: newer.createdAt }));
  expect(store.history('owner')).toBe('');
  expect(files.get(path)?.endsWith(bad)).toBe(true);
  store.pruneHistory('owner', 'none');
  expect(files.get(path)).not.toContain(bad);
});

it('键盘压缩保留坏行，主 App 不会用无效的同编号过期行隐藏新记录', async () => {
  files.clear();
  const { PressayStore } = await import(storePath);
  const store = new PressayStore('root');
  store.writeAtomic = (name: string, text: string) => {
    files.set(name, text);
    return true;
  };
  files.set(
    store.authFile,
    JSON.stringify({ userId: 'owner', session: { accessToken: 'current' } }),
  );
  files.set(
    store.accountFile('owner'),
    JSON.stringify({ preferences: { historyRetention: '1d' } }),
  );
  const path = store.keyboardHistoryFile('owner');
  const valid = {
    id: 'same',
    status: 'closed',
    text: '新记录',
    appName: null,
    detectedLanguage: null,
    wordCount: 1,
    durationMs: 0,
    createdAt: new Date().toISOString(),
  };
  const old = { ...valid, id: 'old', createdAt: '2020-01-01T00:00:00Z' };
  const bad = JSON.stringify({ ...old, id: 'same', status: 'unknown' });
  const duplicate = JSON.stringify({ ...old, id: 'same', text: '过期副本' });
  const malformed = JSON.stringify({
    ...old,
    id: 'same',
    status: 'unknown',
    deletedAt: old.createdAt,
  });
  files.set(
    path,
    [JSON.stringify(valid), JSON.stringify(old), duplicate, bad, malformed, 'null', '{'].join('\n'),
  );
  store.pruneHistory('owner', '1d');
  expect(JSON.parse(store.keyboardHistory('owner'))).toEqual(valid);
  expect(store.keyboardHistory('owner')).not.toContain('"id":"old"');
  store.compactKeyboardHistory('owner');
  expect(files.get(path)).toContain(bad);
  expect(files.get(path)).not.toContain('"id":"old"');
  expect(files.get(path)).toContain('null\n{');
});
