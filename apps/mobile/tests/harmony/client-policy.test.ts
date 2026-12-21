import { CLIENT_DOWNLOAD_URLS } from '@pressay/contracts';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';

const { request } = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock('@ohos.util', () => ({ default: { generateRandomUUID: () => randomUUID() } }));
vi.mock('@ohos.bundle.bundleManager', () => ({
  default: { BundleFlag: {}, getBundleInfoForSelfSync: () => ({ versionName: '1.0.0-qa' }) },
}));
vi.mock('@ohos.net.http', () => ({
  default: {
    RequestMethod: { GET: 'GET' },
    HttpDataType: {},
    createHttp: () => ({ request, destroy: vi.fn() }),
  },
}));

const modulePath = '../../harmony/entry/src/main/ets/pressay/ClientPolicy';
const files = new Map<string, string>();
let locked = false;
function withLock<T>(_: string, operation: () => T): T {
  expect(locked).toBe(false);
  locked = true;
  try {
    return operation();
  } finally {
    locked = false;
  }
}
const store = {
  root: 'test',
  withLock,
  withPolicyLock: async <T>(operation: () => T) => withLock('client-policy.lock', operation),
  remove: (name: string) => files.delete(name),
  statePending: (name: string) => files.has(name + '.pending'),
  writeState: (name: string, text: string) => {
    if (!store.writeAtomic(name, text)) {
      files.set(name + '.pending', '');
      throw new Error('state_write_failed');
    }
    files.delete(name + '.pending');
  },
  readText: (name: string) => {
    if (name.endsWith('.turn')) expect(locked).toBe(true);
    return files.get(name) ?? null;
  },
  writeAtomic: (name: string, text: string) => {
    expect(locked).toBe(true);
    files.set(name, text);
    return true;
  },
};

async function processPolicy() {
  vi.resetModules();
  const { ClientPolicy } = await import(modulePath);
  return new ClientPolicy(store);
}

function pending(downloadUrl: string = CLIENT_DOWNLOAD_URLS['pressay-harmony']) {
  let respond!: (status: string) => void;
  request.mockReturnValueOnce(
    new Promise((resolve) => {
      respond = (status) =>
        resolve({
          responseCode: status === 'error' ? 503 : 200,
          result: JSON.stringify({
            status,
            minimumVersion: '1.0.0',
            recommendedVersion: '2.0.0',
            downloadUrl,
          }),
        });
    }),
  );
  return (status: string) => respond(status);
}

describe('HarmonyOS client policy', () => {
  beforeEach(() => {
    request.mockReset();
    files.clear();
  });
  it('鸿蒙主应用与输入法按独立分组查询，其他商店的策略不能解除阻断或替换官网更新入口', async () => {
    const app = await processPolicy();
    const ime = await processPolicy();
    const respond = pending();
    const check = app.check('manual');
    respond('unsupported');
    const blocked = await check;
    expect(blocked).toMatchObject({
      status: 'unsupported',
      downloadUrl: CLIENT_DOWNLOAD_URLS['pressay-harmony'],
    });
    expect(ime.blocked()).toBe(true);

    const wrongChannel = pending(CLIENT_DOWNLOAD_URLS['pressay-android-play']);
    const refresh = ime.check('auto');
    wrongChannel('supported');
    expect(await refresh).toBeNull();
    expect(app.cached()).toMatchObject({ blocked: true, policy: blocked });
    expect(request).toHaveBeenCalledTimes(2);
    for (const [url, options] of request.mock.calls) {
      expect(new URL(url).pathname).toBe('/api/client-policy');
      expect(options.method).toBe('GET');
      expect(options.header).toEqual({ 'X-DF-Client': 'pressay-harmony/1.0.0' });
    }
  });

  it('业务拒绝的快照写盘失败时，重启仍阻断，直至新查询成功提交支持结果', async () => {
    const app = await processPolicy();
    const force = pending();
    const publish = store.writeAtomic;
    const write = vi
      .spyOn(store, 'writeAtomic')
      .mockImplementationOnce(publish)
      .mockReturnValueOnce(false);
    try {
      const rejected = app.check('rejected');
      force('error');
      await rejected;
      const restarted = await processPolicy();
      expect(restarted.blocked()).toBe(true);
      const fresh = pending();
      const recovering = restarted.check('manual');
      fresh('supported');
      await recovering;
      expect(restarted.blocked()).toBe(false);
    } finally {
      write.mockRestore();
    }
  });

  it('键盘发布拒绝代次时写盘失败，主应用在途支持结果也不能解除阻断', async () => {
    const app = await processPolicy();
    const ime = await processPolicy();
    const respond = pending();
    const old = app.check('auto');
    const write = vi.spyOn(store, 'writeAtomic').mockReturnValueOnce(false);
    try {
      expect(await ime.check('rejected')).toBeNull();
      respond('supported');
      expect(await old).toBeNull();
      expect(app.blocked()).toBe(true);
    } finally {
      write.mockRestore();
    }
  });

  it('查询明确支持但提交失败时不向主应用报告已解锁', async () => {
    const policy = await processPolicy();
    const respond = pending();
    const check = policy.check('rejected');
    const write = vi.spyOn(store, 'writeAtomic').mockReturnValueOnce(false);
    try {
      respond('supported');
      expect(await check).toBeNull();
      expect(policy.blocked()).toBe(true);
    } finally {
      write.mockRestore();
    }
  });

  it.each(['unsupported', 'error'])(
    '自动查询先发，业务拒绝后强制刷新返回 %s，迟到的受支持结果不能解除阻断，重启仍保留',
    async (status) => {
      const policy = await processPolicy();
      const previous = pending();
      const old = policy.check('auto');
      const latest = pending();
      const forced = policy.check('rejected');
      expect(policy.blocked()).toBe(true);
      latest(status);
      await forced;
      previous('supported');
      expect(await old).toBeNull();
      expect((await processPolicy()).blocked()).toBe(true);
    },
  );
  it('键盘因业务拒绝开始强制刷新后，主应用的旧结果不能解除阻断，新查询明确支持后才能恢复', async () => {
    const app = await processPolicy();
    const ime = await processPolicy();
    const previous = pending();
    const old = app.check('manual');
    const latest = pending();
    const forced = ime.check('rejected');
    previous('supported');
    expect(await old).toBeNull();
    expect(app.blocked()).toBe(true);
    latest('supported');
    await forced;
    expect(app.blocked()).toBe(false);
  });
});
