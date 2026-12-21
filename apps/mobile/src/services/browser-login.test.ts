import { HANDOFF_TICKET_TTL_SECONDS } from '@pressay/contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const probes = vi.hoisted(() => {
  (globalThis as { __DEV__?: boolean }).__DEV__ = false;
  return {
    createOAuthSecrets: vi.fn(),
    openBrowserSignIn: vi.fn(),
    developmentWebsiteOrigin: vi.fn(() => 'http://127.0.0.1:10041'),
    exchangeHandoffTicket: vi.fn(),
    deleteSession: vi.fn(),
    appStateListeners: new Set<(next: string) => void>(),
  };
});

vi.mock('react-native', () => ({
  AppState: {
    addEventListener: (_event: 'change', listener: (next: string) => void) => {
      probes.appStateListeners.add(listener);
      return { remove: () => probes.appStateListeners.delete(listener) };
    },
  },
}));
vi.mock('../native/mobile-runtime', () => ({
  mobileRuntime: {
    get developmentBuild() {
      return __DEV__;
    },
    createOAuthSecrets: probes.createOAuthSecrets,
    openBrowserSignIn: probes.openBrowserSignIn,
    developmentWebsiteOrigin: probes.developmentWebsiteOrigin,
  },
}));
vi.mock('./api-client', () => ({
  exchangeHandoffTicket: probes.exchangeHandoffTicket,
  deleteSession: probes.deleteSession,
}));

import { ApiError, NoResponseError } from './api-error';
import { abandonBrowserLogin, signInWithWebsite, ticketFromCallback } from './browser-login';
import { recentDevlog, resetDevlogForTests } from './devlog';

const secrets = { verifier: 'v'.repeat(43), challenge: 'c'.repeat(43), flowId: 'f'.repeat(43) };
const ticket = 't'.repeat(43);
const session = {
  session: { accessToken: 'token-1', expiresAt: '2099-01-01T00:00:00.000Z' },
  user: { id: 'user-1', email: 'g@example.com' },
};
const returned = (fragment: string) => `pressay://auth/browser#${fragment}`;

/** The first request from the app on the GuoXing iPhone is blocked by the system's network inquiry. */
const blocked = () => new NoResponseError('Network request failed');
/** Only microtasks are advanced: the backoff timer is controlled by the fake clocks of each test case. */
const settle = () => new Promise<void>((resolve) => setImmediate(resolve));
const appBecomesActive = () => {
  for (const listener of [...probes.appStateListeners]) listener('active');
};

beforeEach(() => {
  probes.createOAuthSecrets.mockReset().mockResolvedValue(secrets);
  probes.openBrowserSignIn.mockReset();
  probes.exchangeHandoffTicket.mockReset().mockResolvedValue(session);
  probes.deleteSession.mockReset().mockResolvedValue(undefined);
  probes.appStateListeners.clear();
  resetDevlogForTests();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('移动端经官网登录（handoff「App 发起登录」与「移动端入口」）', () => {
  it.each([
    ['google', 'zh-TW', 'zh-hant'],
    ['apple', 'zh-CN', 'zh-hans'],
    ['email', 'en-US', 'en'],
  ] as const)(
    '%s：在系统授权页打开官网交接页，带上 flow、challenge 与方式；回跳票据连同 verifier 兑换会话',
    async (method, locale, prefix) => {
      probes.openBrowserSignIn.mockResolvedValue(
        returned(`flow=${secrets.flowId}&ticket=${ticket}`),
      );

      await expect(signInWithWebsite(method, locale)).resolves.toEqual({
        kind: 'signed-in',
        result: session,
      });
      expect(probes.openBrowserSignIn).toHaveBeenCalledWith(
        `https://pressay.ai/${prefix}/desktop-login/#flow=${secrets.flowId}&challenge=${secrets.challenge}&method=${method}`,
        'pressay',
      );
      expect(probes.exchangeHandoffTicket).toHaveBeenCalledWith(ticket, secrets.verifier);
    },
  );

  it.each([null, undefined, 'pressay://auth/browser'])(
    '关闭授权页或点官网「返回 Pressay」即取消，不兑换（%s）',
    async (closed) => {
      probes.openBrowserSignIn.mockResolvedValue(closed);

      await expect(signInWithWebsite('google', 'en-US')).resolves.toEqual({ kind: 'cancelled' });
      expect(probes.exchangeHandoffTicket).not.toHaveBeenCalled();
    },
  );

  it.each([
    [
      '其他协议',
      `pressay-dev://auth/browser#flow=${'f'.repeat(43)}&ticket=${'t'.repeat(43)}`,
      'unexpected return url',
    ],
    [
      '其他路径',
      `pressay://auth/handoff#flow=${'f'.repeat(43)}&ticket=${'t'.repeat(43)}`,
      'unexpected return url',
    ],
    [
      '带 query',
      `pressay://auth/browser?next=evil#flow=${'f'.repeat(43)}&ticket=${'t'.repeat(43)}`,
      'unexpected return url',
    ],
    ['旧流程', returned(`flow=${'x'.repeat(43)}&ticket=${'t'.repeat(43)}`), 'stale login flow'],
    [
      '多余参数',
      returned(`flow=${'f'.repeat(43)}&ticket=${'t'.repeat(43)}&extra=1`),
      'stale login flow',
    ],
    ['重复参数', returned(`flow=${'f'.repeat(43)}&flow=${'f'.repeat(43)}`), 'stale login flow'],
    ['票据格式不对', returned(`flow=${'f'.repeat(43)}&ticket=short`), 'invalid handoff ticket'],
  ])('回跳严格比对：%s', (_name, callback, message) => {
    expect(() => ticketFromCallback(callback, secrets.flowId)).toThrow(message);
  });

  it('回跳不合法时不兑换，日志只记环节与固定原因', async () => {
    probes.openBrowserSignIn.mockResolvedValue(
      returned(`flow=${secrets.flowId}&ticket=${ticket}&extra=1`),
    );

    await expect(signInWithWebsite('google', 'en-US')).rejects.toThrow('stale login flow');
    expect(probes.exchangeHandoffTicket).not.toHaveBeenCalled();
    expect(recentDevlog().map((entry) => [entry.event, entry.details])).toEqual([
      ['auth.browser_login.failed', { stage: 'callback', reason: 'stale login flow' }],
    ]);
  });

  it('先到上一轮登录迟到的回跳、再到本次回跳：旧回跳不兑换也不结束本次尝试，本次回跳以本次 verifier 完成登录', async () => {
    const staleTicket = 's'.repeat(43);
    probes.openBrowserSignIn
      .mockResolvedValueOnce(returned(`flow=${'x'.repeat(43)}&ticket=${staleTicket}`))
      .mockResolvedValueOnce(returned(`flow=${secrets.flowId}&ticket=${ticket}`));

    await expect(signInWithWebsite('google', 'en-US')).resolves.toEqual({
      kind: 'signed-in',
      result: session,
    });

    // After the old jump, the authorization page opened again, still belonging to this process.
    expect(probes.openBrowserSignIn).toHaveBeenCalledTimes(2);
    expect(probes.openBrowserSignIn.mock.calls[1]).toEqual(probes.openBrowserSignIn.mock.calls[0]);
    expect(probes.exchangeHandoffTicket.mock.calls).toEqual([[ticket, secrets.verifier]]);
    expect(recentDevlog().map((entry) => entry.event)).toEqual([
      'auth.browser_login.stale_callback_ignored',
    ]);
  });

  it('旧回跳到达后用户关闭了重新打开的授权页：按关闭静默结束，不兑换旧票据', async () => {
    probes.openBrowserSignIn
      .mockResolvedValueOnce(returned(`flow=${'x'.repeat(43)}&ticket=${ticket}`))
      .mockResolvedValueOnce(null);

    await expect(signInWithWebsite('apple', 'en-US')).resolves.toEqual({ kind: 'cancelled' });
    expect(probes.exchangeHandoffTicket).not.toHaveBeenCalled();
  });

  it('授权页打开期间离开登录页：结果作废且不兑换', async () => {
    probes.openBrowserSignIn.mockImplementation(async () => {
      abandonBrowserLogin();
      return returned(`flow=${secrets.flowId}&ticket=${ticket}`);
    });

    await expect(signInWithWebsite('google', 'en-US')).resolves.toEqual({ kind: 'superseded' });
    expect(probes.exchangeHandoffTicket).not.toHaveBeenCalled();
  });

  it('兑换返回时已被取代：迟到会话立即吊销且不交出', async () => {
    probes.openBrowserSignIn.mockResolvedValue(returned(`flow=${secrets.flowId}&ticket=${ticket}`));
    probes.exchangeHandoffTicket.mockImplementation(async () => {
      abandonBrowserLogin();
      return session;
    });

    await expect(signInWithWebsite('email', 'en-US')).resolves.toEqual({ kind: 'superseded' });
    expect(probes.deleteSession).toHaveBeenCalledWith('token-1');
  });

  it('首个请求被联网询问拦下：兑换未得到回应，询问关闭、App 回到前台即用同一票据重试并登录', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    probes.openBrowserSignIn.mockResolvedValue(returned(`flow=${secrets.flowId}&ticket=${ticket}`));
    probes.exchangeHandoffTicket.mockRejectedValueOnce(blocked());
    const outcome = signInWithWebsite('google', 'zh-CN');
    while (probes.appStateListeners.size === 0) await settle();

    // Escalation timer does not advance: Retrying can only occur by returning to the foreground.
    appBecomesActive();

    await expect(outcome).resolves.toEqual({ kind: 'signed-in', result: session });
    expect(probes.exchangeHandoffTicket).toHaveBeenCalledTimes(2);
    expect(probes.exchangeHandoffTicket).toHaveBeenNthCalledWith(2, ticket, secrets.verifier);
    expect(probes.appStateListeners.size).toBe(0);
    expect(recentDevlog().map((entry) => [entry.event, entry.details])).toEqual([
      ['auth.browser_login.exchange_retry', { attempt: 1 }],
    ]);
  });

  it('旧版邮箱交接未收到回应，应用暂停至票据过期才回前台时不再兑换或报告登录成功', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    probes.openBrowserSignIn.mockResolvedValue(returned(`flow=${secrets.flowId}&ticket=${ticket}`));
    const error = blocked();
    probes.exchangeHandoffTicket.mockRejectedValueOnce(error);
    const outcome = signInWithWebsite('email', 'en-US');
    while (probes.appStateListeners.size === 0) await settle();

    vi.setSystemTime(Date.now() + HANDOFF_TICKET_TTL_SECONDS * 1_000);
    appBecomesActive();

    await expect(outcome).rejects.toBe(error);
    expect(probes.exchangeHandoffTicket).toHaveBeenCalledOnce();
    expect(probes.appStateListeners.size).toBe(0);
  });

  it('一直没有回应：只在票据有效期内退避重试，过期前停下并照常失败', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    const startedAt = Date.now();
    const attempts: number[] = [];
    probes.openBrowserSignIn.mockResolvedValue(returned(`flow=${secrets.flowId}&ticket=${ticket}`));
    probes.exchangeHandoffTicket.mockImplementation(async () => {
      attempts.push(Date.now() - startedAt);
      throw blocked();
    });
    const outcome = expect(signInWithWebsite('email', 'en-US')).rejects.toBeInstanceOf(
      NoResponseError,
    );
    await vi.advanceTimersByTimeAsync(120_000);
    await outcome;

    expect(attempts.length).toBeGreaterThan(3);
    expect(attempts.at(-1)).toBeLessThan(60_000);
    expect(recentDevlog().at(-1)).toMatchObject({
      event: 'auth.browser_login.failed',
      details: { stage: 'exchange', reason: 'no_response' },
    });
  });

  it('服务端已回应的失败不重试：原样抛出，日志只记状态与契约行动、不含票据', async () => {
    const rejected = new ApiError('handoff ticket expired', 401, 'unauthorized');
    probes.openBrowserSignIn.mockResolvedValue(returned(`flow=${secrets.flowId}&ticket=${ticket}`));
    probes.exchangeHandoffTicket.mockRejectedValue(rejected);

    await expect(signInWithWebsite('google', 'en-US')).rejects.toBe(rejected);

    expect(probes.exchangeHandoffTicket).toHaveBeenCalledOnce();
    expect(recentDevlog().map((entry) => [entry.event, entry.details])).toEqual([
      [
        'auth.browser_login.failed',
        { stage: 'exchange', reason: 'rejected', status: 401, action: 'reauth' },
      ],
    ]);
    expect(JSON.stringify(recentDevlog())).not.toContain(ticket);
  });

  it('退避期间离开登录页：不再重试，结果作废', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    probes.openBrowserSignIn.mockResolvedValue(returned(`flow=${secrets.flowId}&ticket=${ticket}`));
    probes.exchangeHandoffTicket.mockRejectedValueOnce(blocked());
    const outcome = signInWithWebsite('google', 'en-US');
    while (probes.appStateListeners.size === 0) await settle();

    abandonBrowserLogin();
    appBecomesActive();

    await expect(outcome).resolves.toEqual({ kind: 'superseded' });
    expect(probes.exchangeHandoffTicket).toHaveBeenCalledOnce();
  });

  it('Debug 连开发机上的开发站并回 pressay-dev，与官网按主机选的协议一致', async () => {
    vi.resetModules();
    (globalThis as { __DEV__?: boolean }).__DEV__ = true;
    try {
      const debug = await import('./browser-login');
      probes.openBrowserSignIn.mockResolvedValue(
        `pressay-dev://auth/browser#flow=${secrets.flowId}&ticket=${ticket}`,
      );

      await expect(debug.signInWithWebsite('google', 'zh-CN')).resolves.toEqual({
        kind: 'signed-in',
        result: session,
      });
      expect(probes.openBrowserSignIn).toHaveBeenCalledWith(
        `http://127.0.0.1:10041/zh-hans/desktop-login/#flow=${secrets.flowId}&challenge=${secrets.challenge}&method=google`,
        'pressay-dev',
      );
    } finally {
      (globalThis as { __DEV__?: boolean }).__DEV__ = false;
    }
  });
});
