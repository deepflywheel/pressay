import { describe, expect, it, vi } from 'vitest';

import { RequiredKeyboardResultDeliveryQueue } from './keyboard-result-delivery';

describe('required keyboard result delivery', () => {
  it('首次 result 写失败后以同一精确终稿重试，成功后额度与 finish 各运行一次', async () => {
    const queue = new RequiredKeyboardResultDeliveryQueue();
    const persisted: string[] = [];
    const finished: string[] = [];
    const blocked: string[] = [];
    const postDelivery = vi.fn();
    const completed = vi.fn();
    let attempts = 0;
    queue.stage({
      requestId: 'run-1',
      refinedText: '精确终稿 Pressay',
      persistExact: async (text) => {
        persisted.push(text);
        attempts += 1;
        if (attempts === 1) throw new Error('result fsync failed');
      },
      startPostDelivery: postDelivery,
      finishExact: async (text) => {
        finished.push(text);
      },
      onBlocked: (error) => {
        blocked.push(error instanceof Error ? error.message : String(error));
      },
      onCompleted: completed,
    });

    expect(await queue.flush('run-1')).toBe(false);
    expect(queue.has('run-1')).toBe(true);
    expect(persisted).toEqual(['精确终稿 Pressay']);
    expect(postDelivery).not.toHaveBeenCalled();
    expect(finished).toEqual([]);
    expect(completed).not.toHaveBeenCalled();

    expect(await queue.flush('run-1')).toBe(true);
    expect(persisted).toEqual(['精确终稿 Pressay', '精确终稿 Pressay']);
    expect(persisted).not.toContain('');
    expect(blocked).toEqual(['result fsync failed']);
    expect(postDelivery).toHaveBeenCalledTimes(1);
    expect(finished).toEqual(['精确终稿 Pressay']);
    expect(completed).toHaveBeenCalledTimes(1);
    expect(queue.has('run-1')).toBe(false);

    // Front-end replay or repeated native events must not exceed the quota/finish limit.
    expect(await queue.flush('run-1')).toBe(true);
    expect(postDelivery).toHaveBeenCalledTimes(1);
    expect(finished).toHaveLength(1);
  });

  it('取消 tombstone 赢过在途写回，绝不启动交付后动作', async () => {
    const queue = new RequiredKeyboardResultDeliveryQueue();
    let release!: () => void;
    const persisted = new Promise<void>((resolve) => {
      release = resolve;
    });
    const postDelivery = vi.fn();
    const finish = vi.fn(async () => undefined);
    queue.stage({
      requestId: 'run-cancelled',
      refinedText: '不得迟到交付',
      persistExact: () => persisted,
      startPostDelivery: postDelivery,
      finishExact: finish,
      onBlocked: vi.fn(),
      onCompleted: vi.fn(),
    });
    const flush = queue.flush('run-cancelled');
    queue.discard('run-cancelled');
    release();

    expect(await flush).toBe(false);
    expect(postDelivery).not.toHaveBeenCalled();
    expect(finish).not.toHaveBeenCalled();
  });

  it('并发 flush 复用同一个在途操作，副作用恰好一次', async () => {
    const queue = new RequiredKeyboardResultDeliveryQueue();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const persist = vi.fn(() => gate);
    const finish = vi.fn(async () => undefined);
    const completed = vi.fn();
    queue.stage({
      requestId: 'run-concurrent',
      refinedText: '唯一终稿',
      persistExact: persist,
      startPostDelivery: vi.fn(),
      finishExact: finish,
      onBlocked: vi.fn(),
      onCompleted: completed,
    });
    const first = queue.flush('run-concurrent');
    const second = queue.flush('run-concurrent');

    expect(second).toBe(first);
    release();

    await expect(Promise.all([first, second])).resolves.toEqual([true, true]);
    expect(persist).toHaveBeenCalledTimes(1);
    expect(finish).toHaveBeenCalledTimes(1);
    expect(completed).toHaveBeenCalledTimes(1);
  });

  it('重复 request 的不同终稿通知原任务，且 finish 失败重试不重写已提交结果', async () => {
    const queue = new RequiredKeyboardResultDeliveryQueue();
    const persist = vi.fn(async () => undefined);
    const post = vi.fn(() => {
      throw new Error('enhancement failed');
    });
    const blocked = vi.fn();
    const completed = vi.fn();
    let finishAttempts = 0;
    const finish = vi.fn(async () => {
      finishAttempts += 1;
      if (finishAttempts === 1) throw new Error('finish failed');
    });
    queue.stage({
      requestId: 'run-retry',
      refinedText: '原始终稿',
      persistExact: persist,
      startPostDelivery: post,
      finishExact: finish,
      onBlocked: blocked,
      onCompleted: completed,
    });
    queue.stage({
      requestId: 'run-retry',
      refinedText: '迟到改写',
      persistExact: vi.fn(),
      startPostDelivery: vi.fn(),
      finishExact: vi.fn(),
      onBlocked: vi.fn(),
      onCompleted: vi.fn(),
    });

    expect(blocked).toHaveBeenCalledWith(
      expect.objectContaining({ message: 'keyboard_result_changed_after_production' }),
    );
    expect(await queue.flush('run-retry')).toBe(false);
    expect(await queue.flush('run-retry')).toBe(true);
    expect(persist).toHaveBeenCalledTimes(1);
    expect(post).toHaveBeenCalledTimes(1);
    expect(finish).toHaveBeenCalledTimes(2);
    expect(finish).toHaveBeenNthCalledWith(2, '原始终稿');
    expect(completed).toHaveBeenCalledTimes(1);
  });
});
