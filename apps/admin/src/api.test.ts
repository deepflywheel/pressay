import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { EMAIL_OTP_PURPOSE_HEADER } from '@pressay/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  adminApi,
  ApiError,
  ENTITLEMENT_SOURCE_LABELS,
  subscribeAdminSessionFailure,
} from './api.js';

describe('Admin 展示口径', () => {
  // The source of rights was previously directly returned as plain literal values, and the English and Traditional Chinese interfaces still display "Overwrite Individually".
  // Now only the key text is returned. The three languages are provided by ADMIN_CATALOGS (i18n.test.ts holds a complete set of keys).
  it('Free / Pro 两档各自映射到文案 key，不返回任何字面量', () => {
    expect(ENTITLEMENT_SOURCE_LABELS).toEqual({
      free: 'entitlement.source.free',
      pro: 'entitlement.source.pro',
    });
  });
});

describe('发送前契约校验', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('权限拒绝只通知仍订阅相同凭据的后台，旧会话迟到响应不影响新会话', async () => {
    let finish!: (response: Response) => void;
    const pending = new Promise<Response>((resolve) => {
      finish = resolve;
    });
    vi.stubGlobal('fetch', vi.fn().mockReturnValue(pending));
    const oldDenied = vi.fn();
    const currentDenied = vi.fn();
    const removeOld = subscribeAdminSessionFailure('old-token', oldDenied);
    const request = adminApi.users('old-token');
    removeOld();
    const removeCurrent = subscribeAdminSessionFailure('current-token', currentDenied);
    try {
      finish(new Response(JSON.stringify({ code: 'forbidden' }), { status: 403 }));

      await expect(request).rejects.toMatchObject({ action: 'give_up' });
      expect(oldDenied).not.toHaveBeenCalled();
      expect(currentDenied).not.toHaveBeenCalled();
      vi.stubGlobal(
        'fetch',
        vi
          .fn()
          .mockResolvedValue(new Response(JSON.stringify({ code: 'forbidden' }), { status: 403 })),
      );

      await expect(adminApi.users('current-token')).rejects.toMatchObject({ action: 'give_up' });
      expect(currentDenied).toHaveBeenCalledTimes(1);
    } finally {
      removeCurrent();
    }
  });

  it('网关空白 401 触发重新登录，服务异常的错误体不终止会话', async () => {
    const notify = vi.fn();
    const dispose = subscribeAdminSessionFailure('token', notify);
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValueOnce(
          new Response(JSON.stringify({ code: 'unauthorized' }), { status: 503 }),
        )
        .mockResolvedValueOnce(new Response(null, { status: 401 })),
    );
    try {
      await expect(adminApi.users('token')).rejects.toMatchObject({ status: 503 });
      expect(notify).not.toHaveBeenCalled();
      await expect(adminApi.users('token')).rejects.toMatchObject({ action: 'reauth' });
      expect(notify).toHaveBeenCalledExactlyOnceWith('reauth');
    } finally {
      dispose();
    }
  });

  it('当前管理员会话收到 401 时通知重新登录', async () => {
    const notify = vi.fn();
    const dispose = subscribeAdminSessionFailure('token', notify);
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValue(new Response(JSON.stringify({ code: 'unauthorized' }), { status: 401 })),
    );
    try {
      await expect(adminApi.users('token')).rejects.toMatchObject({ action: 'reauth' });

      expect(notify).toHaveBeenLastCalledWith('reauth');
    } finally {
      dispose();
    }
  });

  it('当前管理员会话收到 403 时通知放弃操作，会话继续有效', async () => {
    const notify = vi.fn();
    const dispose = subscribeAdminSessionFailure('token', notify);
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValue(new Response(JSON.stringify({ code: 'forbidden' }), { status: 403 })),
    );
    try {
      await expect(adminApi.users('token')).rejects.toMatchObject({ action: 'give_up' });

      expect(notify).toHaveBeenCalledWith('give_up');
      expect(notify).not.toHaveBeenCalledWith('reauth');
    } finally {
      dispose();
    }
  });

  it('读取管理员列表遇到网络故障时保留原始错误和当前会话', async () => {
    const notify = vi.fn();
    const dispose = subscribeAdminSessionFailure('token', notify);
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')));
    try {
      await expect(adminApi.users('token')).rejects.toThrow('offline');

      expect(notify).not.toHaveBeenCalled();
    } finally {
      dispose();
    }
  });

  it('违约 body 不发出：fetch 未被调用，抛 report_defect 并记录 endpoint key 与 issue path', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    const attempt = adminApi.replaceSpeechPolicy('token', {
      enabledProviderIds: ['soniox'],
      expectedRevision: -1,
      reason: 'x',
    });

    await expect(attempt).rejects.toBeInstanceOf(ApiError);

    await attempt.catch((error: ApiError) => {
      expect(error.action).toBe('report_defect');
      expect(error.messageKey).toBe('error.report_defect');
      expect(error.status).toBe(0);
      // The details of the breach are no longer displayed on the wrong object: it only appears in the console, not on the interface.
      expect(error).not.toHaveProperty('detail');
    });

    expect(fetchMock).not.toHaveBeenCalled();
    expect(consoleError).toHaveBeenCalledTimes(1);
    expect(consoleError.mock.calls[0]?.[0]).toContain('admin.speechPolicy.replace');
    expect(consoleError.mock.calls[0]?.[1]).toEqual(
      expect.arrayContaining([expect.objectContaining({ path: 'body.expectedRevision' })]),
    );
  });

  it('无请求体端点不带 body 即合约，正常发出', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));
    vi.stubGlobal('fetch', fetchMock);

    await expect(adminApi.signOut('token')).resolves.toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('合约 body 正常发出', async () => {
    const policy = { enabledProviderIds: ['soniox'], revision: 1 };
    const fetchMock = vi
      .fn()
      .mockResolvedValue(new Response(JSON.stringify(policy), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const body = { enabledProviderIds: ['soniox'], expectedRevision: 0, reason: '策略更新' };

    await expect(adminApi.replaceSpeechPolicy('token', body)).resolves.toEqual(policy);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];

    expect(url).toContain('/admin/speech/policy');
    expect(init.body).toBe(JSON.stringify(body));
  });

  it('结构化错误按 code 映射行动，非 JSON 错误使用缺陷兜底', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ code: 'conflict', message: 'do not render me' }), {
          status: 409,
          headers: { 'content-type': 'application/json' },
        }),
      )
      .mockResolvedValueOnce(new Response('<html>bad gateway</html>', { status: 502 }));
    vi.stubGlobal('fetch', fetchMock);

    await expect(adminApi.signOut('token')).rejects.toMatchObject({
      status: 409,
      action: 'reread_then_retry',
      messageKey: 'error.conflict',
    });
    await expect(adminApi.signOut('token')).rejects.toMatchObject({
      status: 502,
      action: 'report_defect',
      messageKey: 'error.report_defect',
    });
  });

  it('client_unsupported 映射到 update_client 行动与更新文案', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(
      new Response(JSON.stringify({ code: 'client_unsupported' }), {
        status: 403,
        headers: { 'content-type': 'application/json' },
      }),
    );
    vi.stubGlobal('fetch', fetchMock);

    await expect(adminApi.signOut('token')).rejects.toMatchObject({
      status: 403,
      action: 'update_client',
      messageKey: 'error.update_client',
    });
  });

  it('管理端登录发码和重发均标明登录用途，创建会话不携带用途头', async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(Response.json({ challengeToken: 'first', resendAfterSeconds: 0 }))
      .mockResolvedValueOnce(Response.json({ challengeToken: 'second', resendAfterSeconds: 60 }))
      .mockResolvedValueOnce(Response.json({ code: 'otp_invalid' }, { status: 400 }));
    vi.stubGlobal('fetch', fetcher);
    await adminApi.requestCode('dev@df.test', 'en-US');
    const { challengeToken } = await adminApi.requestCode('dev@df.test', 'en-US');
    await expect(adminApi.verifyCode(challengeToken, '123456')).rejects.toMatchObject({
      action: 'fix_input',
    });
    const sent = fetcher.mock.calls.map(([url, init]) => ({
      url,
      purpose: new Headers(init.headers).get(EMAIL_OTP_PURPOSE_HEADER),
      body: JSON.parse(init.body),
    }));
    const challenge = {
      url: '/api/v1/browser/auth/email-otp/challenges',
      purpose: 'login',
      body: { email: 'dev@df.test', locale: 'en-US' },
    };
    expect(sent).toEqual([
      challenge,
      challenge,
      {
        url: '/api/v1/admin/auth/sessions',
        purpose: null,
        body: { grantType: 'email_otp', challengeToken: 'second', emailOtpCode: '123456' },
      },
    ]);
  });

  it('网络失败原样传播，2xx 响应不合 schema 时拒绝', async () => {
    const offline = new Error('offline');
    const fetchMock = vi
      .fn()
      .mockRejectedValueOnce(offline)
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ unexpected: true }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      );
    vi.stubGlobal('fetch', fetchMock);

    await expect(adminApi.requestCode('dev@df.test', 'en-US')).rejects.toBe(offline);
    await expect(adminApi.requestCode('dev@df.test', 'en-US')).rejects.toMatchObject({
      name: 'ZodError',
    });
  });
});

describe('会话落盘', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('只共享浏览器会话标识，邮箱从 /v1/me 回读', async () => {
    const main = readFileSync(
      path.join(path.dirname(fileURLToPath(import.meta.url)), 'main.tsx'),
      'utf8',
    );

    expect(main).toContain('interface StoredSession {\n  token: string;\n}');
    expect(main).toContain('onSignedIn({ token: result.session.accessToken });');
    expect(main).toContain('adminApi.me(session.token)');
    expect(main).not.toContain('session.email');

    const fetchMock = vi
      .fn()
      .mockResolvedValue(new Response(JSON.stringify({ ok: true }), { status: 500 }));
    vi.stubGlobal('fetch', fetchMock);
    await adminApi.me('token').catch(() => undefined);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];

    expect(url).toMatch(/\/v1\/admin\/me$/u);
    expect(new Headers(init.headers).get('authorization')).toBe('Bearer token');
  });
});

it('耗时详情按 event ID 发送带取消信号的 GET，并校验响应 schema', async () => {
  const eventId = '00000000-0000-4000-8000-000000000001';
  const sample = {
    clientEventId: eventId,
    userId: eventId,
    serverRunId: null,
    mode: 'dictation',
    platform: 'macos',
    stopKeyToAsrFinishedMs: null,
    asrFinishedToStopSentMs: null,
    stopKeyToStopSentMs: null,
    finalReceivedToDeliveryMs: null,
    stopKeyToDeliveryMs: 1000,
    stopSentToFinalReceivedMs: null,
    stopReceivedToFinalSendMs: null,
    tailMs: null,
    settlementMs: null,
    tailFullInputChars: null,
    tailFullOutputChars: null,
    calls: null,
  };
  const fetchMock = vi
    .fn()
    .mockResolvedValueOnce(new Response(JSON.stringify({ sample }), { status: 200 }))
    .mockResolvedValueOnce(
      new Response(JSON.stringify({ sample: { clientEventId: eventId } }), { status: 200 }),
    );
  vi.stubGlobal('fetch', fetchMock);
  try {
    const signal = new AbortController().signal;

    await expect(adminApi.timingSample('token', eventId, signal)).resolves.toEqual({ sample });
    expect(fetchMock).toHaveBeenCalledWith(
      `/api/v1/admin/timing-samples/${eventId}`,
      expect.objectContaining({
        method: 'GET',
        signal,
        headers: expect.objectContaining({ authorization: 'Bearer token' }),
      }),
    );
    await expect(adminApi.timingSample('token', eventId)).rejects.toThrow();
  } finally {
    vi.unstubAllGlobals();
  }
});

describe('反馈端点', () => {
  const feedbackId = '00000000-0000-4000-8000-000000000101';
  const summary = {
    id: feedbackId,
    createdAt: '2026-11-16T08:00:00.000Z',
    email: 'user@example.com',
    platform: 'macos',
    clientVersion: '1.4.0',
    mode: 'dictation',
    entryStatus: 'inserted',
    message: 'It dropped a word',
    audioState: 'attached',
    status: 'open',
  };
  const full = {
    ...summary,
    entry: {
      id: 'entry-1',
      recordingId: null,
      mode: 'dictation',
      inputMode: null,
      status: 'inserted',
      delivery: null,
      text: 'result',
      transcript: null,
      original: null,
      instruction: null,
      appName: null,
      context: null,
      detectedLanguage: null,
      durationMs: 1200,
      wordCount: 3,
      createdAt: '2026-11-16T07:59:00.000Z',
      asrComplete: null,
      recording: null,
    },
    environment: {
      platform: 'macos',
      clientVersion: '1.4.0',
      osVersion: '27.2',
      deviceModel: null,
      locale: 'en-US',
      microphoneName: null,
      microphonePermission: null,
      accessibilityPermission: null,
      keyboardEnabled: null,
      keyboardFullAccess: null,
    },
    audioBytes: 2048,
    expiresAt: '2027-02-14T08:00:00.000Z',
    resolvedAt: null,
    resolvedByEmail: null,
  };
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('列表从契约派生路径、查询串与取消信号，成功响应经 schema 校验，不合 schema 时拒绝', async () => {
    const page = { items: [summary], openCount: 4, nextBefore: '2026-11-16T08:00:00.000Z' };
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(json(page))
      .mockResolvedValueOnce(json({ items: [], openCount: 0, nextBefore: null }))
      .mockResolvedValueOnce(json({ items: [{ id: feedbackId }], openCount: 1, nextBefore: null }))
      .mockResolvedValueOnce(json({ items: [], nextBefore: null }));
    vi.stubGlobal('fetch', fetchMock);
    const signal = new AbortController().signal;

    await expect(
      adminApi.feedbackList(
        'token',
        { status: 'resolved', platform: 'ios', before: '2026-11-16T09:00:00.000Z' },
        signal,
      ),
    ).resolves.toEqual(page);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const parsed = new URL(url, 'https://admin.invalid');

    expect(parsed.pathname).toBe('/api/v1/admin/feedback');
    expect(Object.fromEntries(parsed.searchParams)).toEqual({
      status: 'resolved',
      platform: 'ios',
      before: '2026-11-16T09:00:00.000Z',
    });
    expect(init.method).toBe('GET');
    expect(init.signal).toBe(signal);
    expect(init.body).toBeUndefined();
    expect(new Headers(init.headers).get('authorization')).toBe('Bearer token');

    // No filtering, query parameters: The default value for the processing status (open) is determined by the server.
    await adminApi.feedbackList('token');

    expect(new URL(fetchMock.mock.calls[1]![0] as string, 'https://admin.invalid').search).toBe('');

    await expect(adminApi.feedbackList('token')).rejects.toMatchObject({ name: 'ZodError' });
    await expect(adminApi.feedbackList('token')).rejects.toMatchObject({ name: 'ZodError' });
  });

  it('详情、处理状态、录音地址与删除各自从契约派生方法、路径与请求体', async () => {
    const audio = {
      url: 'https://recordings.example.com/a.ogg?sig=1',
      expiresAt: '2026-11-16T08:05:00.000Z',
    };
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(json(full))
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockResolvedValueOnce(json(audio))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    vi.stubGlobal('fetch', fetchMock);

    await expect(adminApi.feedback('token', feedbackId)).resolves.toEqual(full);
    await expect(adminApi.setFeedbackStatus('token', feedbackId, 'resolved')).resolves.toBeNull();
    await expect(adminApi.feedbackAudioUrl('token', feedbackId)).resolves.toEqual(audio);
    await expect(
      adminApi.deleteFeedback('token', feedbackId, 'User asked for deletion'),
    ).resolves.toBeNull();

    const calls = fetchMock.mock.calls as Array<[string, RequestInit]>;

    expect(calls.map(([url, init]) => [init.method, url, init.body])).toEqual([
      ['GET', `/api/v1/admin/feedback/${feedbackId}`, undefined],
      [
        'PUT',
        `/api/v1/admin/feedback/${feedbackId}/status`,
        JSON.stringify({ status: 'resolved' }),
      ],
      ['POST', `/api/v1/admin/feedback/${feedbackId}/audio-urls`, undefined],
      [
        'POST',
        `/api/v1/admin/feedback/${feedbackId}/deletions`,
        JSON.stringify({ reason: 'User asked for deletion' }),
      ],
    ]);
    for (const [, init] of calls)
      expect(new Headers(init.headers).get('authorization')).toBe('Bearer token');
  });

  it('成功响应不合 schema 时拒绝：详情缺随附内容、录音地址不是 URL', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(json(summary))
      .mockResolvedValueOnce(json({ url: 'not a url', expiresAt: '2026-11-16T08:05:00.000Z' }));
    vi.stubGlobal('fetch', fetchMock);

    await expect(adminApi.feedback('token', feedbackId)).rejects.toMatchObject({
      name: 'ZodError',
    });
    await expect(adminApi.feedbackAudioUrl('token', feedbackId)).rejects.toMatchObject({
      name: 'ZodError',
    });
  });

  it('结构化错误按 code 映射行动，非 JSON 错误走缺陷兜底，网络失败原样传播', async () => {
    const offline = new Error('offline');
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(json({ code: 'conflict', message: 'do not render me' }, 409))
      .mockResolvedValueOnce(
        json({ code: 'upstream_unavailable', message: 'do not render me' }, 503),
      )
      .mockResolvedValueOnce(json({ code: 'not_found', message: 'do not render me' }, 404))
      .mockResolvedValueOnce(json({ code: 'unauthorized', message: 'do not render me' }, 401))
      .mockResolvedValueOnce(new Response('<html>bad gateway</html>', { status: 502 }))
      .mockRejectedValueOnce(offline);
    vi.stubGlobal('fetch', fetchMock);

    await expect(adminApi.feedbackAudioUrl('token', feedbackId)).rejects.toMatchObject({
      status: 409,
      action: 'reread_then_retry',
      messageKey: 'error.conflict',
    });
    await expect(adminApi.feedbackAudioUrl('token', feedbackId)).rejects.toMatchObject({
      status: 503,
      action: 'retry_later',
      messageKey: 'error.retry_later',
    });
    await expect(
      adminApi.deleteFeedback('token', feedbackId, 'Duplicate report'),
    ).rejects.toMatchObject({
      status: 404,
      action: 'give_up',
      messageKey: 'error.not_found',
    });
    await expect(adminApi.feedbackList('token')).rejects.toMatchObject({
      status: 401,
      action: 'reauth',
    });
    const defect = adminApi.setFeedbackStatus('token', feedbackId, 'open');

    await expect(defect).rejects.toBeInstanceOf(ApiError);
    await expect(defect).rejects.toMatchObject({
      status: 502,
      action: 'report_defect',
      messageKey: 'error.report_defect',
    });
    await expect(adminApi.feedback('token', feedbackId)).rejects.toBe(offline);
  });

  it('违约请求不发出：删除原因不足 3 字或超过 500 字、未知处理状态', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    for (const attempt of [
      adminApi.deleteFeedback('token', feedbackId, '  ab  '),
      adminApi.deleteFeedback('token', feedbackId, 'x'.repeat(501)),
      adminApi.setFeedbackStatus('token', feedbackId, 'archived' as never),
    ]) {
      await expect(attempt).rejects.toMatchObject({
        status: 0,
        action: 'report_defect',
        messageKey: 'error.report_defect',
      });
    }

    expect(fetchMock).not.toHaveBeenCalled();
  });
});

it('验证码登录要求浏览器模式，拒绝将旧服务器的独立凭据交给持久化层', async () => {
  const response = (accessToken: string) =>
    new Response(
      JSON.stringify({
        session: { accessToken, expiresAt: '2027-02-14T08:00:00.000Z' },
        user: {
          id: '11111111-1111-4111-8111-111111111111',
          email: 'admin@example.com',
          createdAt: '2026-01-01T00:00:00.000Z',
        },
      }),
    );
  const binding = 'browser.' + 'a'.repeat(43);
  const fetchMock = vi
    .fn()
    .mockResolvedValueOnce(response('b'.repeat(43)))
    .mockResolvedValueOnce(response(binding));
  vi.stubGlobal('fetch', fetchMock);
  try {
    await expect(adminApi.verifyCode('challenge', '123456')).rejects.toThrow(
      'Expected browser session',
    );
    await expect(adminApi.verifyCode('challenge', '123456')).resolves.toMatchObject({
      session: { accessToken: binding },
    });
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/v1/admin/auth/sessions',
      expect.objectContaining({
        credentials: 'same-origin',
        headers: expect.objectContaining({ 'x-pressay-admin-browser': '1' }),
      }),
    );
  } finally {
    vi.unstubAllGlobals();
  }
});
