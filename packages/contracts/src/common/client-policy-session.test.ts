import { afterEach, expect, it, vi } from 'vitest';
import { ClientPolicySession, CLIENT_POLICY_COOLDOWN_MS } from './client-policy-session.js';
import { type ClientPolicy } from './client-policy.js';

const deprecated: ClientPolicy = {
  status: 'deprecated',
  minimumVersion: '1.0.0',
  recommendedVersion: '2.0.0',
  downloadUrl: 'https://pressay.ai/en/download/',
};
afterEach(() => vi.useRealTimers());
it('关闭后跨进程保留 24 小时，仅在下一个事件检查，手动检查及再次关闭各自独立', async () => {
  vi.useFakeTimers();
  const read = vi.fn(async () => deprecated);
  let cached: unknown;
  const start = () =>
    new ClientPolicySession(
      cached,
      (state) => {
        cached = state;
      },
      read,
    );
  let session = start();
  await session.check('auto');
  session.dismiss();
  session = start();
  vi.advanceTimersByTime(CLIENT_POLICY_COOLDOWN_MS - 1);

  expect(await session.check('auto')).toBeNull();
  expect(await session.check('manual')).toEqual(deprecated);
  session.dismiss();
  vi.advanceTimersByTime(1);

  expect(await session.check('auto')).toBeNull();
  vi.advanceTimersByTime(CLIENT_POLICY_COOLDOWN_MS - 1);

  expect(read).toHaveBeenCalledTimes(2);

  await session.check('auto');

  expect(session.snapshot().dismissedAt).toBeNull();
  expect(read).toHaveBeenCalledTimes(3);
});
it('403 立即阻断；并发旧响应及新查询失败都不能解除限制，成功重试才恢复', async () => {
  let finish!: (policy: ClientPolicy) => void;
  const read = vi
    .fn<() => Promise<ClientPolicy>>()
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    )
    .mockRejectedValueOnce(Error('offline'))
    .mockResolvedValue({ ...deprecated, status: 'supported' });
  const session = new ClientPolicySession(null, () => {}, read);
  const older = session.check('auto');

  expect(session.check('auto')).toBe(older);
  const refresh = session.businessRejected();

  expect(session.snapshot().blocked).toBe(true);
  finish({ ...deprecated, status: 'supported' });
  await Promise.all([older, refresh]);
  session.dismiss();

  expect(session.snapshot().blocked).toBe(true);

  await session.check('auto');

  expect(session.snapshot().blocked).toBe(false);
});

it('版本线倒置的响应不能解除已知阻断', async () => {
  const cached = {
    blocked: true,
    dismissedAt: null,
    policy: { ...deprecated, status: 'unsupported' },
  };
  const read = async () => ({
    ...deprecated,
    status: 'supported' as const,
    minimumVersion: '3.0.0',
  });
  const session = new ClientPolicySession(cached, () => {}, read);

  expect(await session.check('manual')).toBeNull();
  expect(session.snapshot()).toEqual(cached);
});
