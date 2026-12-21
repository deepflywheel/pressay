import { SPEECH_FLOW_PROVIDER_SESSION_MAX_MS } from '@pressay/contracts';
import { EventEmitter } from 'node:events';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const now = new Date('2026-08-11T00:00:00.000Z').getTime();
const authStore = Object.assign(new EventEmitter(), {
  snapshot: vi.fn(() => ({
    signedIn: true,
    quota: {
      wordsUsedThisPeriod: 0,
      wordsLimitPerPeriod: 50_000,
      periodEndsAt: new Date(now + 86_400_000).toISOString(),
      noticeLevel: 'none' as const,
    },
    quotaBackupEnabled: false,
    stats: null,
    entitlement: null,
    user: { id: 'user-1' },
    preferences: { displayName: null, locale: 'zh-CN', speechProvider: 'soniox' },
  })),
  accessToken: vi.fn(async () => 'access-token'),
  invalidateSession: vi.fn(),
});
const apiClient = {
  createVoiceRun: vi.fn(),
  prepareVoiceGrant: vi.fn(),
};
const logger = { log: vi.fn() };

vi.mock('../../../src/main/account/auth-store.js', () => ({ authStore }));
vi.mock('../../../src/main/api/api-client.js', () => ({ apiClient }));
vi.mock('../../../src/main/diagnostics/logger.js', () => ({ logger }));

const { voiceChannelWarmSlot } = await import('../../../src/main/voice/voice-channel-warm-slot.js');

function ticket(id: string, ttlMs = 600_000) {
  const expiresAt = new Date(Date.now() + ttlMs).toISOString();
  return {
    runId: `run-${id}`,
    ticket: id,
    expiresAt,
    channelPath: `/ws/speech/runs/run-${id}`,
    providerGrant: {
      version: 1 as const,
      provider: 'soniox' as const,
      model: 'stt-rt-v5',
      region: 'us' as const,
      credentialSecret: 'soniox'.repeat(6),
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
  vi.clearAllMocks();
  apiClient.createVoiceRun.mockResolvedValue({ ok: true, data: ticket('warm-1') });
  voiceChannelWarmSlot.stop();
});

afterEach(() => {
  voiceChannelWarmSlot.stop();
  vi.useRealTimers();
});

describe('Desktop voice channel warm slot', () => {
  it('voice-ready 时预热一次，T_confirm 领取不再请求 HTTP', async () => {
    voiceChannelWarmSlot.start();
    await flush();

    expect(apiClient.createVoiceRun).toHaveBeenCalledOnce();
    const onSource = vi.fn();
    const claimed = await voiceChannelWarmSlot.claim(undefined, undefined, onSource);

    expect(onSource).toHaveBeenCalledExactlyOnceWith('warm_hit');
    expect(claimed).toMatchObject({ ok: true, data: { ticket: 'warm-1' } });
    expect(apiClient.createVoiceRun).toHaveBeenCalledOnce();
    expect(logger.log).toHaveBeenCalledWith('voice-warm', expect.stringContaining('hit'));
  });

  it('额度备用只在待命时准备服务端凭据，业务终态后立即补回', async () => {
    const snapshot = { ...authStore.snapshot(), quotaBackupEnabled: true };
    authStore.snapshot.mockReturnValueOnce(snapshot);
    apiClient.prepareVoiceGrant.mockResolvedValue({
      ok: true,
      data: { expiresAt: ticket('prepared').expiresAt },
    });
    voiceChannelWarmSlot.start();
    await flush();

    expect(apiClient.prepareVoiceGrant).toHaveBeenCalledExactlyOnceWith('access-token', 'soniox');
    expect(apiClient.createVoiceRun).not.toHaveBeenCalled();

    voiceChannelWarmSlot.beginFormalRun();
    await vi.advanceTimersByTimeAsync(600_000);

    expect(apiClient.prepareVoiceGrant).toHaveBeenCalledTimes(1);
    voiceChannelWarmSlot.resumeAfterRun();
    await flush();

    expect(apiClient.prepareVoiceGrant).toHaveBeenCalledTimes(2);
    expect(apiClient.createVoiceRun).not.toHaveBeenCalled();
  });

  it('剩余 60 秒时滚动换新，并只向下一 run 交付新票据', async () => {
    apiClient.createVoiceRun
      .mockResolvedValueOnce({ ok: true, data: ticket('warm-1') })
      .mockImplementationOnce(async () => ({ ok: true, data: ticket('warm-2') }));
    voiceChannelWarmSlot.start();
    await flush();

    await vi.advanceTimersByTimeAsync(540_000);
    await flush();

    expect(apiClient.createVoiceRun).toHaveBeenCalledTimes(2);

    await expect(voiceChannelWarmSlot.claim()).resolves.toMatchObject({
      ok: true,
      data: { ticket: 'warm-2' },
    });
  });

  it('自动首选失败后下一轮绕过旧票并软避让，冷却期满恢复首选', async () => {
    const previous = authStore.snapshot();
    authStore.snapshot.mockReturnValue({
      ...previous,
      preferences: { ...previous.preferences, speechProvider: 'auto' },
    });
    try {
      apiClient.createVoiceRun.mockResolvedValue({ ok: true, data: ticket('cached') });
      voiceChannelWarmSlot.start();
      await flush();
      voiceChannelWarmSlot.noteFailure('soniox');
      await voiceChannelWarmSlot.claim();
      expect(apiClient.createVoiceRun.mock.calls.at(-1)?.[2]).toBeUndefined();
      expect(apiClient.createVoiceRun.mock.calls.at(-1)?.[8]).toBe('soniox');
      vi.advanceTimersByTime(60_000);
      expect(voiceChannelWarmSlot.coolingProvider()).toBeUndefined();
    } finally {
      authStore.snapshot.mockReturnValue(previous);
    }
  });

  it('首帧前避让当前供应商时不误用 warm ticket', async () => {
    apiClient.createVoiceRun
      .mockResolvedValueOnce({ ok: true, data: ticket('warm-1') })
      .mockResolvedValueOnce({ ok: true, data: ticket('fallback') });
    voiceChannelWarmSlot.start();
    await flush();

    const onSource = vi.fn();

    await expect(voiceChannelWarmSlot.claim('soniox', undefined, onSource)).resolves.toMatchObject({
      ok: true,
      data: { ticket: 'fallback' },
    });
    expect(onSource).toHaveBeenCalledExactlyOnceWith('online');
    expect(apiClient.createVoiceRun).toHaveBeenLastCalledWith(
      'access-token',
      expect.any(String),
      'soniox',
      undefined,
      undefined,
      undefined,
      false,
      'soniox',
      undefined,
    );
  });

  it('返回的短命票据不紧密重试，15 秒后再补槽', async () => {
    apiClient.createVoiceRun
      .mockResolvedValueOnce({ ok: true, data: ticket('short', 10_000) })
      .mockResolvedValueOnce({ ok: true, data: ticket('usable') });
    voiceChannelWarmSlot.start();
    await flush();

    expect(apiClient.createVoiceRun).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(15_000);
    await flush();

    expect(apiClient.createVoiceRun).toHaveBeenCalledTimes(2);
  });

  it('换票失败后的重试复用同一枚幂等键，成功后才换新', async () => {
    apiClient.createVoiceRun
      .mockResolvedValueOnce({
        ok: false,
        status: 503,
        message: '上游不可用',
        action: 'retry_later',
      })
      .mockResolvedValueOnce({ ok: true, data: ticket('warm-1') })
      .mockResolvedValueOnce({ ok: true, data: ticket('warm-2') });
    voiceChannelWarmSlot.start();
    await flush();

    await vi.advanceTimersByTimeAsync(15_000);
    await flush();
    const [first, retry] = apiClient.createVoiceRun.mock.calls;
    // The server may have checked out the ticket, but no response has come back; retrying with the same key will prevent double-checking the grant.
    expect(retry?.[1]).toBe(first?.[1]);
    expect(retry?.[1]).toEqual(expect.any(String));

    await vi.advanceTimersByTimeAsync(540_000);
    await flush();
    const refresh = apiClient.createVoiceRun.mock.calls[2];

    expect(refresh?.[1]).not.toBe(retry?.[1]);
  });

  it('run 领取在途请求后即使提前结束，也不把同一张票据回填给下一 run', async () => {
    let resolveFirst!: (value: { ok: true; data: ReturnType<typeof ticket> }) => void;
    apiClient.createVoiceRun
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveFirst = resolve;
          }),
      )
      .mockResolvedValueOnce({ ok: true, data: ticket('next') });
    voiceChannelWarmSlot.start();
    await flush();

    const onSource = vi.fn();
    const claimed = voiceChannelWarmSlot.claim(undefined, undefined, onSource);

    expect(onSource).toHaveBeenCalledExactlyOnceWith('warm_in_flight');
    voiceChannelWarmSlot.resumeAfterRun();
    resolveFirst({ ok: true, data: ticket('claimed') });
    await claimed;
    // Run did not return the ticket: The single slot will reissue tickets after this round of micro-tasks.
    await vi.advanceTimersByTimeAsync(0);
    await flush();

    expect(apiClient.createVoiceRun).toHaveBeenCalledTimes(2);
    await expect(voiceChannelWarmSlot.claim()).resolves.toMatchObject({
      ok: true,
      data: { ticket: 'next' },
    });
  });

  it('在途预热交给 run 后候选作废：迟到的票据交还单槽，不再另签一张', async () => {
    let resolve!: (value: unknown) => void;
    apiClient.createVoiceRun.mockReset();
    apiClient.createVoiceRun.mockImplementationOnce(
      () =>
        new Promise((done) => {
          resolve = done;
        }),
    );
    voiceChannelWarmSlot.start();
    await flush();

    const claiming = voiceChannelWarmSlot.claim();
    // Candidate invalidation occurs before the ticket arrives: The run has ended, but the pending requests are still processed.
    voiceChannelWarmSlot.resumeAfterRun();
    resolve({ ok: true, data: ticket('late') });
    const claimed = await claiming;
    if (!claimed.ok) throw new Error('unreachable');
    voiceChannelWarmSlot.returnUnused(claimed.data);
    await vi.advanceTimersByTimeAsync(0);
    await flush();

    expect(apiClient.createVoiceRun).toHaveBeenCalledOnce();
    await expect(voiceChannelWarmSlot.claim()).resolves.toMatchObject({
      ok: true,
      data: { ticket: 'late' },
    });
    expect(apiClient.createVoiceRun).toHaveBeenCalledOnce();
  });

  it('在途预热交给 run 后没有交还：单槽自行补票，不一直空着', async () => {
    let resolve!: (value: unknown) => void;
    apiClient.createVoiceRun.mockReset();
    apiClient.createVoiceRun
      .mockImplementationOnce(
        () =>
          new Promise((done) => {
            resolve = done;
          }),
      )
      .mockResolvedValueOnce({ ok: true, data: ticket('refill') });
    voiceChannelWarmSlot.start();
    await flush();

    const claiming = voiceChannelWarmSlot.claim();
    voiceChannelWarmSlot.resumeAfterRun();
    resolve({ ok: true, data: ticket('late') });
    await claiming;
    await vi.advanceTimersByTimeAsync(0);
    await flush();

    expect(apiClient.createVoiceRun).toHaveBeenCalledTimes(2);
  });

  it('身份变化后不收回旧身份的票据', async () => {
    apiClient.createVoiceRun.mockReset();
    apiClient.createVoiceRun
      .mockResolvedValueOnce({ ok: true, data: ticket('old') })
      .mockResolvedValueOnce({ ok: true, data: ticket('new') });
    voiceChannelWarmSlot.start();
    await flush();
    const claimed = await voiceChannelWarmSlot.claim();
    if (!claimed.ok) throw new Error('unreachable');

    voiceChannelWarmSlot.stop();
    voiceChannelWarmSlot.start();
    voiceChannelWarmSlot.returnUnused(claimed.data);
    await flush();

    await expect(voiceChannelWarmSlot.claim()).resolves.toMatchObject({
      ok: true,
      data: { ticket: 'new' },
    });
  });
});

it('空闲预热声明 app 恢复槽，重启单槽仍使用同一槽名', async () => {
  voiceChannelWarmSlot.start();
  await flush();
  voiceChannelWarmSlot.stop();
  voiceChannelWarmSlot.start();
  await flush();

  expect(apiClient.createVoiceRun.mock.calls.map((call) => call[4])).toEqual(['app', 'app']);
});

it.each([401, 503, 200])('换号后旧票据刷新返回 %i，不回填旧票或登出新用户', async (status) => {
  let finish!: (value: unknown) => void;
  apiClient.createVoiceRun
    .mockResolvedValueOnce({ ok: true, data: ticket('old') })
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    )
    .mockResolvedValueOnce({ ok: true, data: ticket('new') });
  voiceChannelWarmSlot.start();
  await flush();
  await vi.advanceTimersByTimeAsync(540_000);
  authStore.emit('changed', { ...authStore.snapshot(), user: { id: 'other' } });
  await flush();
  finish(
    status === 200
      ? { ok: true, data: ticket('stale') }
      : {
          ok: false,
          action: status === 401 ? 'reauth' : 'retry_later',
          status,
        },
  );
  await flush();
  expect(authStore.invalidateSession).not.toHaveBeenCalled();
  await expect(voiceChannelWarmSlot.claim()).resolves.toMatchObject({
    ok: true,
    data: { ticket: 'new' },
  });
});

it('领票已开始但换号后才收到旧票，领取方只得到已取消结果', async () => {
  let finish!: (value: unknown) => void;
  apiClient.createVoiceRun.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  voiceChannelWarmSlot.start();
  await flush();
  const pending = voiceChannelWarmSlot.claim();
  authStore.emit('changed', { ...authStore.snapshot(), user: { id: 'other' } });
  finish({ ok: true, data: ticket('stale') });
  await expect(pending).resolves.toMatchObject({ ok: false, transportFailure: 'cancelled' });
});

it('取预热凭据期间退出再登录同一账户，只向服务端提交新凭据', async () => {
  const snapshot = { ...authStore.snapshot(), quotaBackupEnabled: true };
  authStore.snapshot.mockReturnValueOnce(snapshot);
  let reply!: (value: string) => void;
  authStore.accessToken
    .mockImplementationOnce(
      () =>
        new Promise<string>((resolve) => {
          reply = resolve;
        }),
    )
    .mockResolvedValueOnce('new-session');
  apiClient.prepareVoiceGrant.mockResolvedValue({
    ok: true,
    data: { expiresAt: ticket('prepared').expiresAt },
  });
  voiceChannelWarmSlot.start();
  authStore.emit('changed', { ...snapshot, user: null, quota: null });
  authStore.emit('changed', snapshot);
  await flush();
  reply('old-session');
  await flush();
  expect(apiClient.prepareVoiceGrant).toHaveBeenCalledExactlyOnceWith('new-session', 'soniox');
});

it('已取票后退出再登录同一账户，迟到的退票不能恢复旧会话凭据', async () => {
  apiClient.createVoiceRun
    .mockResolvedValueOnce({ ok: true, data: ticket('old') })
    .mockResolvedValueOnce({ ok: true, data: ticket('fresh') });
  voiceChannelWarmSlot.start();
  await flush();
  const old = await voiceChannelWarmSlot.claim();
  expect(old.ok).toBe(true);
  authStore.emit('changed', { ...authStore.snapshot(), user: null, quota: null });
  authStore.emit('changed', authStore.snapshot());
  if (old.ok) voiceChannelWarmSlot.returnUnused(old.data);
  await flush();
  await expect(voiceChannelWarmSlot.claim()).resolves.toMatchObject({
    ok: true,
    data: { ticket: 'fresh' },
  });
});
