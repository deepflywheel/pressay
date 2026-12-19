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
      return { fd: 1 };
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
