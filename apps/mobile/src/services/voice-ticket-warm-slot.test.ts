import { SPEECH_FLOW_PROVIDER_SESSION_MAX_MS } from '@pressay/contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { voiceTicketWarmSlot } from './voice-ticket-warm-slot';

const now = new Date('2026-08-11T00:00:00.000Z').getTime();

function ticket(id: string, ttlMs = 600_000) {
  const expiresAt = new Date(Date.now() + ttlMs).toISOString();
  return {
    ticket: id,
    expiresAt,
    runId: 'run-warm',
    channelPath: '/ws/speech/runs/run-warm',
    providerGrant: {
      version: 1 as const,
      provider: 'soniox' as const,
      model: 'stt-rt-v5',
      region: 'us' as const,
      credentialSecret: 's'.repeat(32),
      websocketUrl: 'wss://stt-rt.soniox.com/transcribe-websocket',
      expiresAt,
      maxSessionSeconds: SPEECH_FLOW_PROVIDER_SESSION_MAX_MS / 1_000,
    },
  };
}

async function flush(): Promise<void> {
  for (let index = 0; index < 8; index += 1) await Promise.resolve();
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(now);
  voiceTicketWarmSlot.clear();
});

afterEach(() => {
  voiceTicketWarmSlot.clear();
  vi.useRealTimers();
});

describe('Mobile voice ticket warm slot', () => {
  it('配置账户后预热，确认领取不执行 cold loader', async () => {
    const warmLoader = vi.fn(async () => ticket('warm'));
    const coldLoader = vi.fn(async () => ticket('cold'));
    voiceTicketWarmSlot.configure('user-1:soniox', warmLoader);
    await flush();

    await expect(voiceTicketWarmSlot.claim(undefined, coldLoader)).resolves.toMatchObject({
      ticket: 'warm',
    });
    expect(warmLoader).toHaveBeenCalledOnce();
    expect(coldLoader).not.toHaveBeenCalled();
  });

  it('文件接管后才到的冷签票据在 run 结束时归还，下一次 run 直接复用而不再签发', async () => {
    const warmLoader = vi.fn(async () => ticket('prewarm'));
    voiceTicketWarmSlot.configure('user-1:soniox', warmLoader);
    await flush();
    await voiceTicketWarmSlot.claim(undefined, warmLoader);
    const late = await voiceTicketWarmSlot.claim(undefined, async () => ticket('late'));

    voiceTicketWarmSlot.resumeAfterRun(late);
    await flush();

    const next = vi.fn(async () => ticket('cold'));
    await expect(voiceTicketWarmSlot.claim(undefined, next)).resolves.toMatchObject({
      ticket: 'late',
    });
    expect(next).not.toHaveBeenCalled();
    expect(warmLoader).toHaveBeenCalledOnce();
  });

  it('run 终态后立即补齐下一张票据', async () => {
    const warmLoader = vi
      .fn()
      .mockResolvedValueOnce(ticket('first'))
      .mockResolvedValueOnce(ticket('second'));
    voiceTicketWarmSlot.configure('user-1:soniox', warmLoader);
    await flush();
    await voiceTicketWarmSlot.claim(undefined, warmLoader);

    voiceTicketWarmSlot.resumeAfterRun();
    await flush();

    expect(warmLoader).toHaveBeenCalledTimes(2);
    await expect(voiceTicketWarmSlot.claim(undefined, warmLoader)).resolves.toMatchObject({
      ticket: 'second',
    });
  });

  it('剩余 60 秒时滚动刷新', async () => {
    const warmLoader = vi
      .fn()
      .mockResolvedValueOnce(ticket('first'))
      .mockImplementationOnce(async () => ticket('second'));
    voiceTicketWarmSlot.configure('user-1:soniox', warmLoader);
    await flush();

    await vi.advanceTimersByTimeAsync(540_000);
    await flush();

    expect(warmLoader).toHaveBeenCalledTimes(2);
  });

  it('网络失败与短命票据都按 15 秒退避，不产生未处理拒绝', async () => {
    const warmLoader = vi
      .fn()
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce(ticket('short', 10_000))
      .mockResolvedValueOnce(ticket('usable'));
    voiceTicketWarmSlot.configure('user-1:soniox', warmLoader);
    await flush();

    expect(warmLoader).toHaveBeenCalledOnce();

    await vi.advanceTimersByTimeAsync(15_000);
    await flush();

    expect(warmLoader).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(15_000);
    await flush();

    expect(warmLoader).toHaveBeenCalledTimes(3);
  });

  it('run 领取在途请求后即使提前结束，也不把同一张票据回填给下一 run', async () => {
    let resolveFirst!: (value: ReturnType<typeof ticket>) => void;
    const warmLoader = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveFirst = resolve;
          }),
      )
      .mockResolvedValueOnce(ticket('next'));
    voiceTicketWarmSlot.configure('user-1:soniox', warmLoader);
    await flush();

    const claimed = voiceTicketWarmSlot.claim(undefined, warmLoader);
    voiceTicketWarmSlot.resumeAfterRun();
    resolveFirst(ticket('claimed'));
    await claimed;
    await flush();

    expect(warmLoader).toHaveBeenCalledTimes(2);
    await expect(voiceTicketWarmSlot.claim(undefined, warmLoader)).resolves.toMatchObject({
      ticket: 'next',
    });
  });

  it('连续八次暂停并回前台复用原票据，只有一次申请', async () => {
    const loader = vi.fn(async () => ticket('kept'));
    voiceTicketWarmSlot.configure('user-1:soniox', loader);
    await flush();
    for (let round = 0; round < 8; round++) {
      voiceTicketWarmSlot.pause();
      await vi.advanceTimersByTimeAsync(1_000);
      voiceTicketWarmSlot.configure('user-1:soniox', loader, true);
      await flush();
    }

    expect(loader).toHaveBeenCalledOnce();
    const cold = vi.fn(async () => ticket('cold'));

    await expect(voiceTicketWarmSlot.claim(undefined, cold)).resolves.toMatchObject({
      ticket: 'kept',
    });
    expect(cold).not.toHaveBeenCalled();
  });

  it('后台不滚动刷新；过期票据回前台只换一次', async () => {
    const loader = vi.fn(async () => ticket('warm'));
    voiceTicketWarmSlot.configure('user-1:soniox', loader);
    await flush();
    voiceTicketWarmSlot.pause();
    await vi.advanceTimersByTimeAsync(700_000);

    expect(loader).toHaveBeenCalledOnce();
    voiceTicketWarmSlot.configure('user-1:soniox', loader, true);
    await flush();

    expect(loader).toHaveBeenCalledTimes(2);
  });

  it('后台收到在途响应仍保留，回前台不会重复签发', async () => {
    let resolve!: (value: ReturnType<typeof ticket>) => void;
    const loader = vi.fn(
      () =>
        new Promise<ReturnType<typeof ticket>>((done) => {
          resolve = done;
        }),
    );
    voiceTicketWarmSlot.configure('user-1:soniox', loader);
    voiceTicketWarmSlot.pause();
    resolve(ticket('late'));
    await flush();
    await vi.advanceTimersByTimeAsync(30_000);
    voiceTicketWarmSlot.configure('user-1:soniox', loader, true);
    await flush();

    expect(loader).toHaveBeenCalledOnce();
    await expect(voiceTicketWarmSlot.claim(undefined, loader)).resolves.toMatchObject({
      ticket: 'late',
    });
  });

  it('后台 run 结束不补票，回前台才补回单槽', async () => {
    const loader = vi.fn(async () => ticket('warm'));
    voiceTicketWarmSlot.configure('user-1:soniox', loader);
    await flush();
    await voiceTicketWarmSlot.claim(undefined, loader);
    voiceTicketWarmSlot.pause();
    voiceTicketWarmSlot.resumeAfterRun();
    await flush();

    expect(loader).toHaveBeenCalledOnce();
    voiceTicketWarmSlot.configure('user-1:soniox', loader, true);
    await flush();

    expect(loader).toHaveBeenCalledTimes(2);
  });

  it('后台失败不重试，回前台重新申请', async () => {
    let reject!: (error: Error) => void;
    const loader = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise((_resolve, fail) => {
            reject = fail;
          }),
      )
      .mockImplementationOnce(async () => ticket('recovered'));
    voiceTicketWarmSlot.configure('user-1:soniox', loader);
    voiceTicketWarmSlot.pause();
    reject(new Error('offline'));
    await flush();
    await vi.advanceTimersByTimeAsync(45_000);

    expect(loader).toHaveBeenCalledOnce();
    voiceTicketWarmSlot.configure('user-1:soniox', loader, true);
    await flush();

    expect(loader).toHaveBeenCalledTimes(2);
  });

  it('后台换账户后旧响应不得填入新账户缓存', async () => {
    let resolve!: (value: ReturnType<typeof ticket>) => void;
    const oldLoader = vi.fn(
      () =>
        new Promise<ReturnType<typeof ticket>>((done) => {
          resolve = done;
        }),
    );
    const nextLoader = vi.fn(async () => ticket('new-account'));
    voiceTicketWarmSlot.configure('user-1:soniox', oldLoader);
    voiceTicketWarmSlot.pause();
    voiceTicketWarmSlot.configure('user-2:soniox', nextLoader, false);
    resolve(ticket('old-account'));
    await flush();

    expect(nextLoader).not.toHaveBeenCalled();
    voiceTicketWarmSlot.configure('user-2:soniox', nextLoader, true);
    await flush();

    await expect(voiceTicketWarmSlot.claim(undefined, nextLoader)).resolves.toMatchObject({
      ticket: 'new-account',
    });
  });

  it('后台冷签发的票据在 run 取消后交还，下一次口述直接复用，不再签发', async () => {
    // The host app does not preheat in the background: every oral command initiated from the keyboard results in a cold issuance.
    await voiceTicketWarmSlot.configure('user-1:soniox', vi.fn(), false);
    const cold = vi.fn(async () => ticket('cold-1'));
    const claimed = await voiceTicketWarmSlot.claim(undefined, cold);
    voiceTicketWarmSlot.resumeAfterRun();
    voiceTicketWarmSlot.returnUnused(claimed);

    await expect(voiceTicketWarmSlot.claim(undefined, cold)).resolves.toMatchObject({
      ticket: 'cold-1',
    });
    expect(cold).toHaveBeenCalledOnce();
  });

  it('换号后不收回上一账户的票据', async () => {
    await voiceTicketWarmSlot.configure('user-1:soniox', vi.fn(), false);
    const claimed = await voiceTicketWarmSlot.claim(undefined, async () => ticket('old'));
    voiceTicketWarmSlot.resumeAfterRun();
    await voiceTicketWarmSlot.configure('user-2:soniox', vi.fn(), false);
    voiceTicketWarmSlot.returnUnused(claimed);

    const cold = vi.fn(async () => ticket('new'));

    await expect(voiceTicketWarmSlot.claim(undefined, cold)).resolves.toMatchObject({
      ticket: 'new',
    });
    expect(cold).toHaveBeenCalledOnce();
  });
});
