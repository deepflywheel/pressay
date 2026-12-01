import Fastify from 'fastify';
import { afterEach, expect, it, vi } from 'vitest';

vi.mock('../../src/data-access/dictionary.repository.js', () => ({
  dictionaryRepository: { pruneExpired: vi.fn() },
}));
vi.mock('../../src/platform/logger.js', () => ({ logServerEvent: vi.fn() }));

import { dictionaryRepository } from '../../src/data-access/dictionary.repository.js';
import { registerDictionaryCleanup } from '../../src/modules/dictionary/cleanup.js';
import { logServerEvent } from '../../src/platform/logger.js';

afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
});

it('启动即回收、每 24 小时重试失败任务，关闭后不再执行', async () => {
  vi.useFakeTimers();
  const error = new Error('database unavailable');
  const prune = vi
    .mocked(dictionaryRepository.pruneExpired)
    .mockRejectedValueOnce(error)
    .mockResolvedValue(undefined);
  const app = Fastify();
  registerDictionaryCleanup(app);
  await vi.advanceTimersByTimeAsync(0);

  expect(prune).toHaveBeenCalledTimes(1);
  expect(logServerEvent).toHaveBeenCalledWith('error', {
    eventName: 'dictionary.cleanup.failed',
    error,
  });

  await vi.advanceTimersByTimeAsync(86_400_000 - 1);

  expect(prune).toHaveBeenCalledTimes(1);

  await vi.advanceTimersByTimeAsync(1);

  expect(prune).toHaveBeenCalledTimes(2);
  await app.close();
  await vi.advanceTimersByTimeAsync(86_400_000);

  expect(prune).toHaveBeenCalledTimes(2);
});

it('慢任务不重叠，关闭等待在途回收完成', async () => {
  vi.useFakeTimers();
  let finish!: () => void;
  const prune = vi.mocked(dictionaryRepository.pruneExpired).mockReturnValue(
    new Promise<void>((resolve) => {
      finish = resolve;
    }),
  );
  const app = Fastify();
  registerDictionaryCleanup(app);
  await vi.advanceTimersByTimeAsync(2 * 86_400_000);

  expect(prune).toHaveBeenCalledTimes(1);
  let closed = false;
  const closing = app.close().then(() => {
    closed = true;
  });
  await vi.advanceTimersByTimeAsync(0);

  expect(closed).toBe(false);
  finish();
  await closing;

  expect(closed).toBe(true);
});
