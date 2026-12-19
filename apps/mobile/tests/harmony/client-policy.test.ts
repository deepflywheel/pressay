import { beforeEach, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';

const { request } = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock('@ohos.util', () => ({ default: { generateRandomUUID: () => randomUUID() } }));
vi.mock('@ohos.bundle.bundleManager', () => ({
  default: { BundleFlag: {}, getBundleInfoForSelfSync: () => ({ versionName: '1.0.0' }) },
}));
vi.mock('@ohos.net.http', () => ({
  default: {
    RequestMethod: {},
    HttpDataType: {},
    createHttp: () => ({ request, destroy: vi.fn() }),
  },
}));

const modulePath = '../../harmony/entry/src/main/ets/pressay/ClientPolicy';
const files = new Map<string, string>();
const store = {
  root: 'test',
  readText: (name: string) => files.get(name) ?? null,
  writeAtomic: (name: string, text: string) => {
    files.set(name, text);
    return true;
  },
};

async function processPolicy() {
  vi.resetModules();
  const { ClientPolicy } = await import(modulePath);
  return new ClientPolicy(store);
}

function pending() {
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
            downloadUrl: 'https://pressay.ai/en/download/',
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
