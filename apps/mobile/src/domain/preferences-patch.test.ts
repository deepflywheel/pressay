import { DEFAULT_MY_PREFERENCES, type MyPreferences } from '@pressay/contracts';
import { describe, expect, it, vi } from 'vitest';

import { ApiError } from '../services/api-error';
import { PreferencesPatchQueue } from './preferences-patch';

/** Sent in the queue, waiting for a round of event loop to actually deliver it. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

/** storage「Account Preferences」: Local modification → Write to cache and apply immediately → PATCH; If failed, reattempt next time (or return to the foreground) to resend. */
describe('偏好 PATCH 队列', () => {
  const classify = (error: unknown) => {
    const action = error instanceof ApiError ? error.action : null;
    return action === null || action === 'retry_later' || action === 'reauth'
      ? ('retry' as const)
      : ('drop' as const);
  };

  it('网络失败后补丁留着，下一次 flush 原样重发；回执后清空', async () => {
    const send = vi.fn<(owner: string, patch: Partial<MyPreferences>) => Promise<MyPreferences>>();
    const queue = new PreferencesPatchQueue(send, classify);
    queue.apply('u1', { historyRetention: '7d' });
    queue.apply('u1', { locale: 'zh-TW' });

    send.mockRejectedValueOnce(new TypeError('Network request failed'));
    const failed = await queue.flush('u1');

    expect(failed.status).toBe('failed');
    if (failed.status === 'failed') expect(failed.disposition).toBe('retry');

    expect(queue.peek('u1')).toEqual({ historyRetention: '7d', locale: 'zh-TW' });

    send.mockResolvedValueOnce({
      ...DEFAULT_MY_PREFERENCES,
      historyRetention: '7d',
      locale: 'zh-TW',
    });
    const sent = await queue.flush('u1');

    expect(send).toHaveBeenLastCalledWith('u1', { historyRetention: '7d', locale: 'zh-TW' });
    expect(sent.status).toBe('sent');
    expect(queue.peek('u1')).toEqual({});
  });

  it('从 account.json 装回的补丁与新修改合并后一起重发', async () => {
    const send = vi.fn().mockResolvedValue(DEFAULT_MY_PREFERENCES);
    const queue = new PreferencesPatchQueue(send, classify);
    queue.load('u1', { onboardingCompleted: true });
    queue.apply('u1', { spokenLanguages: ['ja'] });
    await queue.flush('u1');

    expect(send).toHaveBeenCalledWith('u1', { onboardingCompleted: true, spokenLanguages: ['ja'] });
  });

  it('服务端明确拒绝的字段不再重发', async () => {
    const send = vi
      .fn()
      .mockRejectedValue(new ApiError('bad provider', 409, 'speech_provider_changed'));
    const queue = new PreferencesPatchQueue(send, classify);
    queue.apply('u1', { speechProvider: 'nope' });
    const outcome = await queue.flush('u1');

    expect(outcome.status).toBe('failed');
    if (outcome.status === 'failed') expect(outcome.disposition).toBe('drop');

    expect(queue.peek('u1')).toEqual({});
  });

  it('在途期间的新修改不随这次发送，回执上仍以它为准；失败时两者合并保留', async () => {
    let resolve: (value: MyPreferences) => void = () => undefined;
    let reject: (error: unknown) => void = () => undefined;
    const send = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise<MyPreferences>((ok, fail) => {
            resolve = ok;
            reject = fail;
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise<MyPreferences>((ok, fail) => {
            resolve = ok;
            reject = fail;
          }),
      );
    const queue = new PreferencesPatchQueue(send, classify);
    queue.apply('u1', { historyRetention: '1d' });
    const first = queue.flush('u1');
    await settle();
    queue.apply('u1', { locale: 'en-US' });
    resolve({ ...DEFAULT_MY_PREFERENCES, historyRetention: '1d' });
    const outcome = await first;

    expect(outcome.status).toBe('sent');
    if (outcome.status === 'sent') expect(outcome.stillPending).toEqual({ locale: 'en-US' });

    const second = queue.flush('u1');
    await settle();
    queue.apply('u1', { historyRetention: '30d' });
    reject(new TypeError('offline'));
    await second;

    expect(queue.peek('u1')).toEqual({ locale: 'en-US', historyRetention: '30d' });
  });

  it('owner 变化即丢弃：前一账户的补丁不会发到新账户名下', async () => {
    const send = vi.fn().mockResolvedValue(DEFAULT_MY_PREFERENCES);
    const queue = new PreferencesPatchQueue(send, classify);
    queue.apply('u1', { historyRetention: '7d' });
    queue.apply('u2', { locale: 'zh-CN' });

    expect(queue.peek('u1')).toEqual({});
    expect(await queue.flush('u1')).toEqual({ status: 'idle' });

    await queue.flush('u2');

    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith('u2', { locale: 'zh-CN' });
  });
});
