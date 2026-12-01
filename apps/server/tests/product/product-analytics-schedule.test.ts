import Fastify from 'fastify';
import { afterEach, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ maintain: vi.fn(async () => {}), log: vi.fn() }));
vi.mock('../../src/data-access/product-analytics.repository.js', () => ({
  productAnalyticsRepository: { maintain: mocks.maintain },
}));
vi.mock('../../src/platform/logger.js', () => ({ logServerEvent: mocks.log }));
import { registerProductAnalytics } from '../../src/modules/product/analytics.js';
afterEach(() => {
  vi.useRealTimers();
  vi.resetAllMocks();
});
it('启动立即维护，每小时运行，重叠不重入，关闭等待在途并撤销定时器', async () => {
  vi.useFakeTimers();
  let finish!: () => void;
  mocks.maintain.mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
  );
  const app = Fastify();
  registerProductAnalytics(app);

  expect(mocks.maintain).toHaveBeenCalledTimes(1);

  await vi.advanceTimersByTimeAsync(3_600_000);

  expect(mocks.maintain).toHaveBeenCalledTimes(1);
  finish();
  await vi.advanceTimersByTimeAsync(3_600_000);

  expect(mocks.maintain).toHaveBeenCalledTimes(2);
  await app.close();
  await vi.advanceTimersByTimeAsync(3_600_000);

  expect(mocks.maintain).toHaveBeenCalledTimes(2);
});
it('失败写固定诊断，下一小时仍可继续', async () => {
  vi.useFakeTimers();
  mocks.maintain.mockRejectedValueOnce(new Error('database unavailable'));
  const app = Fastify();
  registerProductAnalytics(app);
  await vi.advanceTimersByTimeAsync(3_600_000);

  expect(mocks.log).toHaveBeenCalledWith(
    'error',
    expect.objectContaining({ eventName: 'product.analytics.failed' }),
  );
  expect(mocks.maintain).toHaveBeenCalledTimes(2);
  await app.close();
});
