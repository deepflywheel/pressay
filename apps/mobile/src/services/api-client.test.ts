import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('react-native', () => ({
  NativeModules: {},
  Platform: { OS: 'ios', select: (spec: { ios?: unknown }) => spec.ios },
}));
vi.hoisted(() => {
  (globalThis as { __DEV__?: boolean }).__DEV__ = false;
});

import { mobileRuntime } from '../native/mobile-runtime';
import {
  AccountDeletedError,
  ApiError,
  NoResponseError,
  isSessionExpiredError,
  onSessionRejected,
} from './api-error';
import { recentDevlog, resetDevlogForTests } from './devlog';
import packageJson from '../../package.json';

import {
  CLIENT_EVENT_ORIGIN,
  executeCommand,
  createVoiceRun,
  grantSpeechFile,
  resetPendingVoiceRunRequestId,
  deleteAccount,
  deleteSession,
  getClientPolicy,
  probeNetworkAccess,
  mobilePolicy,
  openMobileUpdate,
  checkMobileActivation,
  getAvatar,
  getMe,
  listDictionaryEntries,
  reportClientEvent,
  requestEmailOtp,
  getStorePurchase,
  recordStorePurchaseOutcome,
  reconcileStorePurchases,
  createFeedback,
  confirmFeedbackAudio,
} from './api-client';
import { ticketStatsOf } from './ticket-stats';

const fetchMock = vi.fn<(url: string, init: RequestInit) => Promise<Response>>();

beforeEach(() => {
  resetDevlogForTests();
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const EVENT_ID = '3f0a9b6c-2d4e-4f11-8a7b-0c1d2e3f4a5b';

it('中止指令执行会取消在途 fetch', async () => {
  fetchMock.mockImplementationOnce(
    (_url, init) =>
      new Promise((_resolve, reject) => {
        init.signal?.addEventListener('abort', () => reject(new Error('fetch aborted')), {
          once: true,
        });
      }),
  );
  const controller = new AbortController();
  const result = executeCommand(
    'token',
    {
      requestId: EVENT_ID,
      text: '',
      semantics: 'writing',
      instruction: '写一句问候',
      vocabulary: [],
    },
    controller.signal,
  );
  const rejection = expect(result).rejects.toBeInstanceOf(NoResponseError);

  expect(fetchMock.mock.calls[0]?.[1].signal?.aborted).toBe(false);
  controller.abort();

  expect(fetchMock.mock.calls[0]?.[1].signal?.aborted).toBe(true);
  await rejection;
});

describe('发送前契约 request schema 校验', () => {
  it('购买结果只提交本人意图与有限outcome；查意图路径来自契约，前台同步保持无请求体', async () => {
    const account = {
      entitlement: { source: 'free', paidThrough: null },
      subscription: null,
      purchasableOfferIds: [],
      switchableOfferIds: [],
      actions: [],
      availability: 'available',
    };
    const purchase = {
      id: EVENT_ID,
      state: 'pending',
      expiresAt: '2030-01-01T00:00:00.000Z',
      account,
    };
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify(purchase), { status: 202 }));
    await recordStorePurchaseOutcome('token', EVENT_ID, 'started');
    const [url, init] = fetchMock.mock.calls[0]!;

    expect(url).toContain(`/api/v1/billing/store-orders/${EVENT_ID}/outcome`);
    expect(JSON.parse(init.body as string)).toEqual({ outcome: 'started' });
    expect(new Headers(init.headers).get('authorization')).toBe('Bearer token');
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify(purchase)));
    await getStorePurchase('token', EVENT_ID);

    expect(fetchMock.mock.calls[1]?.[0]).toContain(`/api/v1/billing/store-orders/${EVENT_ID}`);
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify(account), { status: 202 }));
    await reconcileStorePurchases('token');

    expect(fetchMock.mock.calls[2]?.[1].body).toBeUndefined();
    expect(new Headers(fetchMock.mock.calls[2]?.[1].headers).get('content-type')).toBeNull();
  });
  it('反馈：提交与确认的路径来自契约；确认端点的路径参数不被空请求 schema 当成协议外字段', async () => {
    const body = {
      feedbackId: EVENT_ID,
      message: '少了一句话',
      audioBytes: 4096,
      entry: {
        id: 'run-1',
        recordingId: null,
        mode: 'dictation',
        inputMode: null,
        status: 'inserted',
        delivery: null,
        text: '正文',
        transcript: null,
        original: null,
        instruction: null,
        appName: null,
        context: null,
        detectedLanguage: null,
        durationMs: 1,
        wordCount: 1,
        createdAt: '2026-11-16T03:00:00.000Z',
        asrComplete: null,
        recording: null,
      },
      environment: {
        platform: 'ios',
        clientVersion: '1.2.1',
        osVersion: '18.1',
        deviceModel: null,
        locale: 'zh-CN',
        microphoneName: null,
        microphonePermission: 'granted',
        accessibilityPermission: null,
        keyboardEnabled: true,
        keyboardFullAccess: true,
      },
    } as const;
    const audioUpload = {
      url: 'https://feedback.example.test/audio?signature=secret',
      contentType: 'audio/ogg',
      expiresAt: '2026-11-16T03:15:00.000Z',
    };
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ audioUpload })));

    await expect(createFeedback('token', body)).resolves.toEqual({ audioUpload });
    const [url, init] = fetchMock.mock.calls[0]!;

    expect(url).toMatch(/\/api\/v1\/feedback$/u);
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body as string)).toEqual(body);
    expect(new Headers(init.headers).get('authorization')).toBe('Bearer token');

    fetchMock.mockResolvedValueOnce(new Response(null, { status: 204 }));

    await expect(confirmFeedbackAudio('token', EVENT_ID)).resolves.toBeNull();
    expect(fetchMock.mock.calls[1]?.[0]).toMatch(
      new RegExp(`/api/v1/feedback/${EVENT_ID}/audio$`, 'u'),
    );
    expect(fetchMock.mock.calls[1]?.[1].method).toBe('POST');
    expect(fetchMock.mock.calls[1]?.[1].body).toBeUndefined();

    // External fields are still blocked locally, and the text and feedback messages are not included in the Devlog.
    await expect(createFeedback('token', { ...body, audio: 'bytes' } as never)).rejects.toSatisfy(
      (error: unknown) => error instanceof ApiError && error.action === 'report_defect',
    );
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(recentDevlog())).not.toMatch(/少了一句话|正文/u);
  });
  it('不合规请求根本不发出：抛 report_defect，本地 Devlog 只记端点与字段路径', async () => {
    await expect(
      reportClientEvent('token', {
        eventId: 'not-a-uuid',
        // Non-client event name not in enumeration: Contract rejected locally.
        name: 'dictation_started' as never,
        platform: 'ios',
        clientVersion: '0.6.0',
      }),
    ).rejects.toSatisfy(
      (error: unknown) => error instanceof ApiError && error.action === 'report_defect',
    );
    expect(fetchMock).not.toHaveBeenCalled();
    const [entry] = recentDevlog();

    expect(entry?.level).toBe('error');
    expect(entry?.event).toBe('api.request.contract_violation');
    // Discriminative union first parsing `name`: Short-circuit when the discrimination value is invalid; other fields have not yet been verified.
    expect(entry?.details).toEqual({ endpoint: 'POST /v1/events', issues: ['body.name'] });
    expect(JSON.stringify(entry)).not.toContain('not-a-uuid');
  });

  it('协议外字段同样在本地拦下（strict）', async () => {
    await expect(
      reportClientEvent('token', {
        eventId: EVENT_ID,
        name: 'run_editable_inserted',
        mode: 'dictation',
        platform: 'ios',
        clientVersion: '0.6.0',
        text: '正文绝不能上 wire',
      } as never),
    ).rejects.toBeInstanceOf(ApiError);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(recentDevlog()[0]?.details.issues).toEqual(['body']);
  });

  it('合规请求按契约元数据发出：路径、方法、Bearer 与 JSON 体逐字一致', async () => {
    fetchMock.mockResolvedValue(new Response(null, { status: 204 }));
    await reportClientEvent('token-1', {
      eventId: EVENT_ID,
      name: 'run_failed',
      reason: 'unknown',
      mode: 'command',
      platform: 'ios',
      clientVersion: '0.6.0',
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0]!;

    expect(url).toMatch(/\/api\/v1\/events$/u);
    expect(init.method).toBe('POST');
    expect(new Headers(init.headers).get('authorization')).toBe('Bearer token-1');
    expect(JSON.parse(init.body as string)).toEqual({
      eventId: EVENT_ID,
      name: 'run_failed',
      reason: 'unknown',
      mode: 'command',
      platform: 'ios',
      clientVersion: '0.6.0',
    });
    expect(recentDevlog()).toEqual([]);
  });

  it('实时连接失败事件按契约发出：平台与版本和版本自报头同源', async () => {
    fetchMock.mockResolvedValue(new Response(null, { status: 204 }));

    expect(CLIENT_EVENT_ORIGIN).toEqual({ platform: 'ios', clientVersion: packageJson.version });
    const body = {
      eventId: EVENT_ID,
      name: 'speech_connect_failed',
      ...CLIENT_EVENT_ORIGIN,
      speechProvider: 'soniox',
      reason: 'service_unavailable',
    } as const;
    await reportClientEvent('token-1', body);
    const [url, init] = fetchMock.mock.calls[0]!;

    expect(url).toMatch(/\/api\/v1\/events$/u);
    expect(JSON.parse(init.body as string)).toEqual(body);
    expect(
      new Headers(init.headers)
        .get('x-df-client')
        ?.startsWith(`pressay-ios/${packageJson.version}`),
    ).toBe(true);
    expect(recentDevlog()).toEqual([]);
  });

  it('无请求体端点的校验不误伤', async () => {
    fetchMock.mockResolvedValue(new Response(null, { status: 204 }));
    await deleteSession('token-1');

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [, init] = fetchMock.mock.calls[0]!;

    expect(init.method).toBe('DELETE');
    expect(init.body).toBeUndefined();
    expect(new Headers(init.headers).get('content-type')).toBeNull();
    expect(recentDevlog()).toEqual([]);
  });

  it('带查询串的端点连同 query 一起校验：词典拉取不被误判违约', async () => {
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify({ entries: [], revision: 7, full: false }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    );

    await expect(listDictionaryEntries('token-1', 3)).resolves.toEqual({
      entries: [],
      revision: 7,
      full: false,
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0]!;

    expect(url).toMatch(/\/api\/v1\/dictionary\/entries\?sinceRevision=3$/u);
    expect(init.method).toBe('GET');
    expect(recentDevlog()).toEqual([]);
  });

  it('版本策略读取走公开端点：不带凭据，只带版本自报头', async () => {
    const policy = {
      status: 'supported',
      minimumVersion: '0.0.0',
      recommendedVersion: '1.0.0',
      downloadUrl: 'https://pressay.ai/en/download/',
    };
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify(policy), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    );

    await expect(getClientPolicy()).resolves.toEqual(policy);
    const [url, init] = fetchMock.mock.calls[0]!;

    expect(url).toMatch(/\/api\/client-policy$/u);
    expect(init.method).toBe('GET');
    const headers = new Headers(init.headers);

    expect(headers.get('authorization')).toBeNull();
    expect(headers.get('x-df-client')).toMatch(/^pressay-ios\/\d+\.\d+\.\d+/u);
  });

  it('联网许可探测只取响应头；收到 HTTP 错误也证明网络可达', async () => {
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 403 }));

    await expect(probeNetworkAccess()).resolves.toBeUndefined();
    const [url, init] = fetchMock.mock.calls[0]!;

    expect(new URL(url).pathname).toBe('/api/client-policy');
    expect(init.method).toBe('HEAD');
    expect(new Headers(init.headers).get('authorization')).toBeNull();
    expect(mobilePolicy.snapshot().blocked).toBe(false);
    fetchMock.mockRejectedValueOnce(new TypeError('offline'));

    await expect(probeNetworkAccess()).rejects.toBeInstanceOf(NoResponseError);
  });

  it('业务淘汰后立即刷新，策略不可用时在本地拒绝后续业务，手动确认后恢复', async () => {
    const persist = vi.spyOn(mobileRuntime, 'writeClientPolicy').mockImplementation(() => {});
    const supported = {
      status: 'supported',
      minimumVersion: '0.0.0',
      recommendedVersion: '1.0.0',
      downloadUrl: 'https://apps.apple.com/app/id6793432219',
    };
    try {
      fetchMock
        .mockResolvedValueOnce(Response.json({ code: 'client_unsupported' }, { status: 403 }))
        .mockRejectedValueOnce(new TypeError('offline'));

      await expect(getMe('token')).rejects.toMatchObject({ code: 'client_unsupported' });
      expect(fetchMock.mock.calls.map(([url]) => new URL(url).pathname)).toEqual([
        '/api/v1/me',
        '/api/client-policy',
      ]);
      await expect(getMe('token')).rejects.toMatchObject({ code: 'client_unsupported' });
      expect(fetchMock).toHaveBeenCalledTimes(2);
      fetchMock.mockResolvedValueOnce(Response.json(supported));

      await expect(mobilePolicy.check('manual')).resolves.toEqual(supported);
      fetchMock.mockResolvedValueOnce(new Response(null, { status: 204 }));
      await deleteSession('token');

      expect(fetchMock).toHaveBeenCalledTimes(4);
    } finally {
      persist.mockRestore();
    }
  });

  it('超时主动 abort，并给出稳定的连接恢复提示', async () => {
    vi.useFakeTimers();
    fetchMock.mockImplementation(
      (_url, init) =>
        new Promise<Response>((_resolve, reject) => {
          init.signal?.addEventListener('abort', () => reject(new Error('aborted')));
        }),
    );
    const pending = expect(requestEmailOtp('dev@df.test', 'zh-CN', 'login')).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof NoResponseError && error.message === '网络请求超时，请检查连接后重试',
    );
    await vi.advanceTimersByTimeAsync(20_000);
    await pending;
  });

  it('请求被拦下（国行联网询问、断网）归为未得到回应，与服务端已回应的 ApiError 互斥', async () => {
    fetchMock.mockRejectedValueOnce(new TypeError('Network request failed'));

    await expect(requestEmailOtp('dev@df.test', 'zh-CN', 'login')).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof NoResponseError &&
        !(error instanceof ApiError) &&
        error.message === 'Network request failed',
    );

    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ code: 'rate_limited' }), { status: 429 }),
    );

    await expect(requestEmailOtp('dev@df.test', 'zh-CN', 'login')).rejects.toSatisfy(
      (error: unknown) => error instanceof ApiError && !(error instanceof NoResponseError),
    );
  });

  it('非 JSON 错误保留 HTTP 状态，成功响应不合契约则显性拒绝', async () => {
    fetchMock.mockResolvedValueOnce(new Response('<html>down</html>', { status: 503 }));

    await expect(requestEmailOtp('dev@df.test', 'zh-CN', 'login')).rejects.toSatisfy(
      (error: unknown) => error instanceof ApiError && error.status === 503 && error.code === null,
    );

    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ challengeToken: '' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    );

    await expect(requestEmailOtp('dev@df.test', 'zh-CN', 'login')).rejects.toThrow(
      '服务返回了无法识别的数据',
    );
  });

  it('裸 401（空体 / 非 JSON / 未知 code）一律补齐 unauthorized：行动是 reauth 而非 report_defect', async () => {
    // When the gateway or reverse proxy receives a request, it only returns a status code without any contract errors.
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 401 }));

    await expect(getMe('token')).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof ApiError &&
        error.status === 401 &&
        error.code === 'unauthorized' &&
        isSessionExpiredError(error),
    );

    fetchMock.mockResolvedValueOnce(new Response('<html>denied</html>', { status: 401 }));

    await expect(getMe('token')).rejects.toSatisfy(isSessionExpiredError);

    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ message: 'nope', code: 'gateway_denied' }), {
        status: 401,
        headers: { 'content-type': 'application/json' },
      }),
    );

    await expect(getMe('token')).rejects.toSatisfy(isSessionExpiredError);
  });

  it('受保护请求只按 HTTP 401 通知原凭据，公开接口及错误标为 unauthorized 的 503 不通知', async () => {
    const refusal = vi.fn();
    const unsubscribe = onSessionRejected(refusal);
    try {
      fetchMock.mockResolvedValueOnce(new Response('{"code":"forbidden"}', { status: 401 }));
      await expect(getMe('first')).rejects.toSatisfy(isSessionExpiredError);
      expect(refusal).toHaveBeenCalledWith(
        expect.objectContaining({ code: 'unauthorized' }),
        'first',
      );
      fetchMock.mockResolvedValueOnce(new Response(null, { status: 401 }));
      await expect(
        requestEmailOtp('user@example.com', 'zh-CN', 'delete_account'),
      ).rejects.toThrow();
      fetchMock.mockResolvedValueOnce(new Response('{"code":"unauthorized"}', { status: 503 }));
      await expect(getMe('second')).rejects.toMatchObject({ status: 503, code: null });
      expect(refusal).toHaveBeenCalledOnce();
    } finally {
      unsubscribe();
    }
  });

  it('非 401 的无 code 错误不被误判为会话失效', async () => {
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 500 }));

    await expect(getMe('token')).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof ApiError && error.code === null && !isSessionExpiredError(error),
    );
  });
});

describe('注销双重确认的 wire', () => {
  it('注销重试收到已删除回执时按成功处理，其他受保护请求将回执交给原会话', async () => {
    const receipt = () =>
      new Response('{"code":"unauthorized"}', {
        status: 401,
        headers: { 'X-Pressay-Account-Deleted': '1' },
      });
    const refusal = vi.fn();
    const unsubscribe = onSessionRejected(refusal);
    try {
      fetchMock.mockResolvedValueOnce(receipt());
      await expect(deleteAccount('token-1', 'deletion-1', '123456')).resolves.toBeUndefined();
      expect(refusal).not.toHaveBeenCalled();
      fetchMock.mockResolvedValueOnce(receipt());
      await expect(getMe('token-1')).rejects.toBeInstanceOf(AccountDeletedError);
      expect(refusal).toHaveBeenCalledWith(expect.any(AccountDeletedError), 'token-1');
      fetchMock.mockResolvedValueOnce(receipt());
      await expect(
        requestEmailOtp('user@example.com', 'zh-CN', 'delete_account'),
      ).rejects.not.toBeInstanceOf(AccountDeletedError);
      expect(refusal).toHaveBeenCalledTimes(1);
    } finally {
      unsubscribe();
    }
  });
  it.each([
    [401, '0'],
    [401, 'true'],
    [503, '1'],
  ] as const)('注销重试遇到 %i 和标记 %s 仍不确认删除', async (status, marker) => {
    fetchMock.mockResolvedValueOnce(
      new Response(null, { status, headers: { 'X-Pressay-Account-Deleted': marker } }),
    );
    await expect(deleteAccount('token-1', 'deletion-1', '123456')).rejects.toBeInstanceOf(ApiError);
  });

  it('删除以 challengeToken 与六位验证码为请求体；错码与挑战失效原样抛出，不当作确认', async () => {
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 204 }));
    await deleteAccount('token-1', 'deletion-1', '123456');
    const [url, init] = fetchMock.mock.calls[0]!;

    expect(url).toMatch(/\/api\/v1\/me$/u);
    expect(init.method).toBe('DELETE');
    expect(new Headers(init.headers).get('content-type')).toBe('application/json');
    expect(JSON.parse(init.body as string)).toEqual({
      challengeToken: 'deletion-1',
      emailOtpCode: '123456',
    });

    for (const code of ['otp_invalid', 'otp_expired'] as const) {
      fetchMock.mockResolvedValueOnce(
        new Response(JSON.stringify({ message: code, code }), {
          status: 400,
          headers: { 'content-type': 'application/json' },
        }),
      );
      await expect(deleteAccount('token-1', 'deletion-1', '123456')).rejects.toSatisfy(
        (error: unknown) => error instanceof ApiError && error.code === code,
      );
    }
  });

  it('非六位数字的验证码在本地按契约拦下，不发出删除请求', async () => {
    await expect(deleteAccount('token-1', 'deletion-1', '12345')).rejects.toSatisfy(
      (error: unknown) => error instanceof ApiError && error.action === 'report_defect',
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

it('仅空闲预热声明 app 恢复槽，冷签发与备用换票不声明', async () => {
  resetPendingVoiceRunRequestId();
  fetchMock.mockResolvedValue(
    new Response(JSON.stringify({ code: 'upstream_unavailable', message: 'test' }), {
      status: 503,
    }),
  );
  await createVoiceRun('token', undefined, true).catch(() => undefined);
  await createVoiceRun('token').catch(() => undefined);
  await createVoiceRun('token', 'soniox').catch(() => undefined);

  expect(
    fetchMock.mock.calls.map(([, init]) => JSON.parse(init.body as string).warmHolder),
  ).toEqual(['app', undefined, undefined]);
  resetPendingVoiceRunRequestId();
});

describe('实时票据对冲（hedgeTicketRequest）', () => {
  const hangUntilAborted = (_url: string, init: RequestInit) =>
    new Promise<Response>((_resolve, reject) => {
      init.signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
    });
  const upstream503 = () =>
    Promise.resolve(
      new Response(JSON.stringify({ code: 'upstream_unavailable', message: 'test' }), {
        status: 503,
      }),
    );
  const requestIds = () =>
    fetchMock.mock.calls.map(
      ([, init]) => (JSON.parse(init.body as string) as { requestId: string }).requestId,
    );

  it('iOS 共享连接无响应时第二次领票改用独立会话，沿用身份和剩余预算并取消首发', async () => {
    vi.useFakeTimers();
    resetPendingVoiceRunRequestId();
    fetchMock.mockImplementation(hangUntilAborted);
    const ticket = {
      runId: EVENT_ID,
      ticket: 't'.repeat(32),
      expiresAt: '2099-01-01T00:00:00.000Z',
      channelPath: '/ws/speech/runs/' + EVENT_ID,
      providerGrant: null,
    };
    const send = vi
      .fn()
      .mockResolvedValue({ status: 200, headers: '{}', body: JSON.stringify(ticket) });
    const spy = vi
      .spyOn(mobileRuntime, 'isolatedGrantTransport', 'get')
      .mockReturnValue({ send, cancel: vi.fn() });
    try {
      const result = createVoiceRun('token', undefined, false, undefined, true);
      await vi.advanceTimersByTimeAsync(2500);
      expect(send).toHaveBeenCalledOnce();
      await expect(result).resolves.toEqual(ticket);
      const [url, first] = fetchMock.mock.calls[0]!;
      expect(send).toHaveBeenCalledWith(
        expect.stringMatching(/^grant:/),
        url,
        expect.objectContaining({ authorization: 'Bearer token', 'x-df-speech-flow': 'segmented' }),
        first.body,
        7500,
      );
      expect(first.signal?.aborted).toBe(true);
      expect(fetchMock).toHaveBeenCalledOnce();
    } finally {
      spy.mockRestore();
    }
  });

  it('iOS 原生文件授权先于 JS 定时器超时，保留传输超时分类且不重复申请', async () => {
    const send = vi.fn().mockResolvedValue({ timedOut: true });
    const spy = vi
      .spyOn(mobileRuntime, 'isolatedGrantTransport', 'get')
      .mockReturnValue({ send, cancel: vi.fn() });
    try {
      await expect(grantSpeechFile('token', { requestId: EVENT_ID })).rejects.toMatchObject({
        timedOut: true,
      });
      expect(send).toHaveBeenCalledOnce();
      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      spy.mockRestore();
    }
  });

  it('iOS 文件授权仅发一次独立请求，取消时中止对应原生任务', async () => {
    const send = vi.fn().mockImplementation(() => new Promise(() => undefined));
    const cancel = vi.fn().mockResolvedValue(undefined);
    const spy = vi
      .spyOn(mobileRuntime, 'isolatedGrantTransport', 'get')
      .mockReturnValue({ send, cancel });
    try {
      const controller = new AbortController();
      const result = grantSpeechFile('token', { requestId: EVENT_ID }, controller.signal);
      controller.abort();
      await expect(result).rejects.toBeInstanceOf(NoResponseError);
      expect(fetchMock).not.toHaveBeenCalled();
      expect(send).toHaveBeenCalledOnce();
      expect(send.mock.calls[0]?.[1]).toMatch(/\/speech\/files\/grant$/);
      expect(cancel).toHaveBeenCalledWith(send.mock.calls[0]?.[0]);
    } finally {
      spy.mockRestore();
    }
  });

  it('2.5 秒无回应即并发第二次，同一 requestId；服务端回应即收口并中止落后的尝试', async () => {
    vi.useFakeTimers();
    resetPendingVoiceRunRequestId();
    fetchMock.mockImplementationOnce(hangUntilAborted).mockImplementationOnce(upstream503);
    let thrown: unknown;
    const result = createVoiceRun('token').catch((error: unknown) => {
      thrown = error;
    });
    await vi.advanceTimersByTimeAsync(2_499);
    expect(fetchMock).toHaveBeenCalledOnce();

    await vi.advanceTimersByTimeAsync(1);
    await result;

    expect(thrown instanceof ApiError && thrown.status === 503).toBe(true);
    // The wait and request count travel with the outcome, for the run's realtimeGrantWaitMs / Attempts.
    expect(ticketStatsOf(thrown)).toEqual({ attempts: 2, elapsedMs: 2_500 });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(new Set(requestIds()).size).toBe(1);
    expect(fetchMock.mock.calls[0]![1].signal?.aborted).toBe(true);
    resetPendingVoiceRunRequestId();
  });

  it('无回应（断网）立即换下一次尝试；HTTP 回应（ApiError）不再重试', async () => {
    vi.useFakeTimers();
    resetPendingVoiceRunRequestId();
    fetchMock
      .mockRejectedValueOnce(new TypeError('Network request failed'))
      .mockImplementationOnce(upstream503);
    const result = expect(createVoiceRun('token')).rejects.toBeInstanceOf(ApiError);
    await vi.advanceTimersByTimeAsync(0);
    await result;

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(new Set(requestIds()).size).toBe(1);

    fetchMock.mockReset().mockImplementation(upstream503);
    await expect(createVoiceRun('token')).rejects.toBeInstanceOf(ApiError);
    expect(fetchMock).toHaveBeenCalledOnce();
    resetPendingVoiceRunRequestId();
  });

  it('三次尝试共享 10 秒预算：全部无回应时报超时，requestId 留给下一次签发复用', async () => {
    vi.useFakeTimers();
    resetPendingVoiceRunRequestId();
    fetchMock.mockImplementation(hangUntilAborted);
    const result = expect(createVoiceRun('token')).rejects.toSatisfy(
      (error: unknown) => error instanceof NoResponseError && error.timedOut,
    );
    await vi.advanceTimersByTimeAsync(9_999);
    expect(fetchMock).toHaveBeenCalledTimes(3);

    await vi.advanceTimersByTimeAsync(1);
    await result;
    const [first] = requestIds();

    expect(new Set(requestIds()).size).toBe(1);

    fetchMock.mockReset().mockImplementation(upstream503);
    await expect(createVoiceRun('token')).rejects.toBeInstanceOf(ApiError);
    expect(requestIds()).toEqual([first]);
    resetPendingVoiceRunRequestId();
  });
});

it('移动端：同一张接续票据的重试（含换供应商）复用 requestId，换票后另起', async () => {
  resetPendingVoiceRunRequestId();
  fetchMock.mockResolvedValue(
    new Response(JSON.stringify({ code: 'upstream_unavailable', message: 'test' }), {
      status: 503,
    }),
  );
  await createVoiceRun('token', undefined, false, 'continuation-ticket-0').catch(() => undefined);
  await createVoiceRun('token', 'soniox', false, 'continuation-ticket-0').catch(() => undefined);
  await createVoiceRun('token', undefined, false, 'continuation-ticket-1').catch(() => undefined);
  await createVoiceRun('token').catch(() => undefined);
  const bodies = fetchMock.mock.calls.map(
    ([, init]) =>
      JSON.parse(init.body as string) as { requestId: string; continuationTicket?: string },
  );

  expect(bodies.map((body) => body.continuationTicket)).toEqual([
    'continuation-ticket-0',
    'continuation-ticket-0',
    'continuation-ticket-1',
    undefined,
  ]);
  expect(bodies[1]!.requestId).toBe(bodies[0]!.requestId);
  expect(bodies[2]!.requestId).not.toBe(bodies[0]!.requestId);
  expect(bodies[3]!.requestId).not.toBe(bodies[2]!.requestId);
  resetPendingVoiceRunRequestId();
});

it('头像请求仅携带当前账户凭据访问 Pressay 并读取二进制图片', async () => {
  fetchMock.mockResolvedValueOnce(
    new Response(new Uint8Array([255, 216, 255]), { headers: { 'content-type': 'image/jpeg' } }),
  );
  expect(await getAvatar('token')).toEqual('data:image/jpeg;base64,/9j/');
  const [url, options] = fetchMock.mock.calls[0]!;
  expect(new URL(url).pathname).toBe('/api/v1/me/avatar');
  expect(new Headers(options.headers).get('authorization')).toBe('Bearer token');
});

it('rechecks once after an explicit store visit and resumes automatic checks', async () => {
  const check = vi.spyOn(mobilePolicy, 'check').mockResolvedValue(null);
  const open = vi.spyOn(mobileRuntime, 'openUrl').mockResolvedValue(undefined);
  try {
    await openMobileUpdate('https://apps.apple.com/app/id6793432219');
    checkMobileActivation();
    checkMobileActivation();
    expect(check.mock.calls).toEqual([['manual'], ['auto']]);
  } finally {
    open.mockRestore();
    check.mockRestore();
  }
});
