import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { COMMAND_TEXT_MAX_LENGTH, SPEECH_RUN_DEV_CONFIG_HEADER } from '@pressay/contracts';

import {
  beginSpeechTrace,
  withTicketTrace,
  freezeSpeechTrace,
} from '../../src/main/diagnostics/speech-trace.js';
const logger = { event: vi.fn(), log: vi.fn() };
let runtimeKind = 'production';
vi.mock('../../src/main/diagnostics/logger.js', () => ({ logger }));
vi.mock('../../src/main/runtime/runtime-profile.js', () => ({
  getRuntimeProfile: () => ({
    apiBaseUrl: 'https://pressay.invalid',
    allowsApiOverride: false,
    kind: runtimeKind,
  }),
}));

const { apiClient, createApiClient } = await import('../../src/main/api/api-client.js');
const { ticketStatsOf } = await import('../../src/main/api/ticket-stats.js');

const fetchMock = vi.fn();

it.each(['development', 'production'])('语音配置标记只用于开发客户端（%s）', async (kind) => {
  runtimeKind = kind;
  fetchMock.mockResolvedValueOnce(
    Response.json(
      { code: 'upstream_unavailable', message: 'missing configuration' },
      { status: 503, headers: { [SPEECH_RUN_DEV_CONFIG_HEADER]: 'missing-asr' } },
    ),
  );

  const result = await apiClient.createVoiceRun('token', 'request-1');

  expect(result).toMatchObject({ ok: false, code: 'upstream_unavailable' });
  expect('devSpeechConfigMissing' in result).toBe(kind === 'development');
});

it('文件任务缺席保留失败，认证失败仍保留重新登录行动', async () => {
  const taskId = '539d3965-42c8-41eb-9e07-d2ba9fedbd6f';
  fetchMock.mockResolvedValueOnce(
    Response.json({ code: 'not_found', message: 'missing' }, { status: 404 }),
  );

  expect(
    await apiClient.completeSpeechFile('token', {
      requestId: taskId,
      status: 'succeeded',
      mode: 'dictation',
      durationMs: 1000,
    }),
  ).toMatchObject({ ok: false, status: 404, code: 'not_found' });
  fetchMock.mockResolvedValueOnce(
    Response.json({ code: 'unauthorized', message: 'expired' }, { status: 401 }),
  );

  expect(
    await apiClient.completeSpeechFile('token', {
      requestId: taskId,
      status: 'succeeded',
      mode: 'dictation',
      durationMs: 1000,
    }),
  ).toMatchObject({ ok: false, action: 'reauth' });
});

it.each(['task_pending', 'daily_budget', 'request_rate', 'unknown', null])(
  '[pressay-rf-2026-10-23-6] Grant 限制头 %s 校验后传递，其他端点忽略',
  async (reason) => {
    fetchMock.mockImplementation(
      async () =>
        new Response(JSON.stringify({ code: 'rate_limited', message: 'limited' }), {
          status: 429,
          headers: reason ? { 'X-DF-Speech-File-Limit': reason } : {},
        }),
    );
    const result = await apiClient.grantSpeechFile('token', { requestId: 'recording' });

    expect(result).toMatchObject({ ok: false, status: 429, code: 'rate_limited' });
    expect('speechFileLimit' in result ? result.speechFileLimit : undefined).toBe(
      reason === 'request_rate' ? reason : undefined,
    );
    expect(
      await apiClient.completeSpeechFile('token', { requestId: 'recording', status: 'abandoned' }),
    ).not.toHaveProperty('speechFileLimit');
  },
);

beforeEach(() => {
  runtimeKind = 'production';
  vi.stubGlobal('fetch', fetchMock);
  fetchMock.mockResolvedValue(new Response(null, { status: 204 }));
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('历史记录反馈', () => {
  const feedbackId = '0f6d3a5e-6f0b-4c0c-9a55-2c1d8a2f3b10';
  const entry = {
    id: 'run-1',
    recordingId: null,
    mode: 'dictation',
    inputMode: 'dictation',
    status: 'inserted',
    delivery: null,
    text: '正文',
    transcript: null,
    original: null,
    instruction: null,
    appName: null,
    context: null,
    detectedLanguage: null,
    durationMs: 1_000,
    wordCount: 2,
    createdAt: '2026-11-16T08:00:00.000Z',
    asrComplete: null,
    recording: null,
  } as const;
  const environment = {
    platform: 'macos',
    clientVersion: '1.3.1',
    osVersion: '15.1',
    deviceModel: null,
    locale: 'zh-CN',
    microphoneName: null,
    microphonePermission: 'granted',
    accessibilityPermission: true,
    keyboardEnabled: null,
    keyboardFullAccess: null,
  } as const;

  it('提交带 Bearer 与版本自报头；确认把 feedbackId 填进路径且不带请求体', async () => {
    fetchMock.mockResolvedValueOnce(Response.json({ audioUpload: null }));
    const created = await apiClient.createFeedback('token', {
      feedbackId,
      message: '识别错了',
      entry,
      environment,
      audioBytes: null,
    });

    expect(created).toEqual({ ok: true, data: { audioUpload: null } });
    const [createUrl, createInit] = fetchMock.mock.calls[0] as [string, RequestInit];

    expect(createUrl).toBe('https://pressay.invalid/api/v1/feedback');
    expect(createInit.method).toBe('POST');
    const headers = new Headers(createInit.headers);

    expect(headers.get('authorization')).toBe('Bearer token');
    expect(headers.get('x-df-client')).toMatch(/^pressay-(macos|windows)\//u);

    fetchMock.mockResolvedValueOnce(new Response(null, { status: 204 }));

    expect(await apiClient.confirmFeedbackAudio('token', feedbackId)).toEqual({
      ok: true,
      data: null,
    });
    const [confirmUrl, confirmInit] = fetchMock.mock.calls[1] as [string, RequestInit];

    expect(confirmUrl).toBe(`https://pressay.invalid/api/v1/feedback/${feedbackId}/audio`);
    expect(confirmInit.method).toBe('POST');
    expect(confirmInit.body).toBeUndefined();
    expect(logger.event).not.toHaveBeenCalled();
  });

  it('超出契约上限的反馈文字在本地拦下，诊断只有端点与字段路径', async () => {
    const result = await apiClient.createFeedback('token', {
      feedbackId,
      message: '字'.repeat(2_001),
      entry,
      environment,
      audioBytes: null,
    });
    expectContractViolation(result, 'feedback.create', 'body.message');
  });

  it('录音直传只带签名绑定的两个头：不带会话凭据与版本自报，字节原样', async () => {
    const audio = new Uint8Array(1_234).fill(9);
    const upload = {
      url: 'https://uploads.invalid/feedback/object?signature=secret',
      contentType: 'audio/ogg' as const,
      expiresAt: '2026-11-16T08:15:00.000Z',
    };
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 200 }));

    expect(await apiClient.uploadFeedbackAudio(upload, audio)).toBe(true);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];

    expect(url).toBe(upload.url);
    expect(init.method).toBe('PUT');
    expect(init.body).toBe(audio);
    expect(Object.fromEntries(new Headers(init.headers))).toEqual({
      'content-type': 'audio/ogg',
      'content-length': '1234',
    });

    // Storage rejection or network failures only return false: The upload address is a one-time credential and does not enter any logs.
    fetchMock.mockResolvedValueOnce(new Response('SignatureDoesNotMatch', { status: 403 }));

    expect(await apiClient.uploadFeedbackAudio(upload, audio)).toBe(false);
    fetchMock.mockRejectedValueOnce(new Error(`connect failed ${upload.url}`));

    expect(await apiClient.uploadFeedbackAudio(upload, audio)).toBe(false);
    expect(logger.event).not.toHaveBeenCalled();
    expect(logger.log).not.toHaveBeenCalled();
  });
});

/** Failure to comply with the contract is similar to the 400 error on the server side: the action is report_defect, and the devlog only contains the endpoint key and field paths. */
function expectContractViolation(result: unknown, endpointKey: string, issuePath: string): void {
  expect(result).toMatchObject({
    ok: false,
    action: 'report_defect',
    code: 'invalid_request',
    status: 400,
  });
  expect(fetchMock).not.toHaveBeenCalled();
  expect(logger.event).toHaveBeenCalledWith('error', {
    eventName: 'api.request.contract_violation',
    attrs: { 'api.endpoint': endpointKey, 'api.issue_paths': issuePath },
  });
}

describe('发送前契约校验', () => {
  it('指令请求同样过校验：超长正文不发出', async () => {
    const result = await apiClient.command('token', {
      requestId: 'req-1',
      text: 'x'.repeat(COMMAND_TEXT_MAX_LENGTH + 1),
      instruction: '翻译成英文',
      vocabulary: [],
    });
    expectContractViolation(result, 'commands.create', 'body.text');
  });

  it('票据申请同样过校验：非法 requestId 不发出', async () => {
    const result = await apiClient.createVoiceRun('token', '');

    expect(result).toMatchObject({ ok: false, action: 'report_defect' });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(logger.event).toHaveBeenCalledWith(
      'error',
      expect.objectContaining({
        eventName: 'api.request.contract_violation',
        attrs: expect.objectContaining({ 'api.endpoint': 'speech.runs.create' }),
      }),
    );
  });

  it('合规请求体原样发出：无体端点以空对象过校验', async () => {
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 204 }));
    const result = await apiClient.signOut('token');

    expect(result).toEqual({ ok: true, data: null });
    expect(fetchMock).toHaveBeenCalledOnce();
  });
});

const commandRequest = {
  requestId: 'command-1',
  text: '请整理这句话',
  instruction: '翻译成英文',
  vocabulary: [],
};

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

describe('指令网络语义：一次请求完整返回', () => {
  it('200 JSON 即结果，按契约 response schema 校验', async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({ requestId: 'command-1', text: 'Hello world', wordCount: 2 }),
    );

    await expect(apiClient.command('token', commandRequest)).resolves.toEqual({
      ok: true,
      data: { requestId: 'command-1', text: 'Hello world', wordCount: 2 },
    });
    expect(fetchMock.mock.calls[0]?.[0]).toBe('https://pressay.invalid/api/v1/commands');
  });

  it('HTTP 拒绝保留状态、错误码与统一行动', async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({ code: 'quota_exhausted', message: 'quota exhausted' }, 402),
    );

    await expect(apiClient.command('token', commandRequest)).resolves.toMatchObject({
      ok: false,
      status: 402,
      code: 'quota_exhausted',
    });
  });

  it('指令不明确的 422 走 fix_input，不与服务故障混淆', async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({ code: 'command_instruction_unclear', message: 'unclear' }, 422),
    );

    await expect(apiClient.command('token', commandRequest)).resolves.toMatchObject({
      ok: false,
      status: 422,
      code: 'command_instruction_unclear',
      action: 'fix_input',
    });
  });

  it('不合契约的 200 体按客户端契约缺陷处理，不把半份数据当结果', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ requestId: 'command-1', text: 4 }));

    await expect(apiClient.command('token', commandRequest)).resolves.toMatchObject({
      ok: false,
      status: 0,
      action: 'report_defect',
      message: expect.stringContaining('返回了不兼容的数据'),
    });
  });

  it('调用方 abort 真实传到 fetch，并收敛为网络中止', async () => {
    fetchMock.mockImplementationOnce(
      (_url: string, init: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true });
        }),
    );
    const controller = new AbortController();
    const result = apiClient.command('token', commandRequest, controller.signal);
    controller.abort(new Error('cancelled by caller'));

    await expect(result).resolves.toMatchObject({
      ok: false,
      status: 0,
      action: 'network',
      transportFailure: 'cancelled',
    });
    expect((fetchMock.mock.calls[0]?.[1] as RequestInit).signal?.aborted).toBe(true);
  });
});

describe('网络 deadline 与响应契约', () => {
  it.each([
    [
      '普通 HTTP',
      10_000,
      (client: typeof apiClient) => client.requestEmailCode('dev@df.test', 'zh-CN', 'login'),
    ],
    ['指令', 30_000, (client: typeof apiClient) => client.command('token', commandRequest)],
  ])('%s 在精确 deadline 中止 transport，并统一收敛为 network', async (_name, deadline, invoke) => {
    vi.useFakeTimers();
    const transportFetch = vi.fn(
      (_url: string, init: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          const signal = init.signal;
          if (!signal) return reject(new Error('missing signal'));
          signal.addEventListener('abort', () => reject(signal.reason), { once: true });
        }),
    );
    const timeoutSignal = vi.fn((milliseconds: number) => {
      const controller = new AbortController();
      setTimeout(
        () => controller.abort(new DOMException(`deadline:${milliseconds}`, 'TimeoutError')),
        milliseconds,
      );
      return controller.signal;
    });
    const client = createApiClient({ fetch: transportFetch, timeoutSignal });
    let settled = false;
    const pending = invoke(client).finally(() => {
      settled = true;
    });

    await vi.advanceTimersByTimeAsync(deadline - 1);

    expect(settled).toBe(false);
    expect((transportFetch.mock.calls[0]?.[1] as RequestInit).signal?.aborted).toBe(false);

    await vi.advanceTimersByTimeAsync(1);

    await expect(pending).resolves.toMatchObject({
      ok: false,
      status: 0,
      action: 'network',
      transportFailure: 'timeout',
    });
    expect(timeoutSignal).toHaveBeenCalledWith(deadline);
    expect((transportFetch.mock.calls[0]?.[1] as RequestInit).signal?.aborted).toBe(true);
  });

  it.each([
    [
      '认证',
      'auth.emailOtpChallenges.create',
      (client: typeof apiClient) => client.requestEmailCode('dev@df.test', 'zh-CN', 'login'),
    ],
    ['账户', 'me.get', (client: typeof apiClient) => client.me('token')],
    [
      '词典',
      'dictionary.entries.list',
      (client: typeof apiClient) => client.listDictionaryEntries('token', 0),
    ],
    [
      '语音',
      'speech.runs.create',
      (client: typeof apiClient) => client.createVoiceRun('token', 'request-1'),
    ],
    ['无内容', 'auth.sessions.delete', (client: typeof apiClient) => client.signOut('token')],
  ])('%s endpoint 拒绝 HTTP 200 的畸形成功体', async (_name, endpoint, invoke) => {
    fetchMock.mockResolvedValueOnce(new Response('{}', { status: 200 }));

    await expect(invoke(apiClient)).resolves.toEqual({
      ok: false,
      status: 0,
      message: `${endpoint} 返回了不兼容的数据`,
      action: 'report_defect',
    });
  });
});

describe('语音票据对冲重发', () => {
  function hangingTransport(answers: Array<Response | null>) {
    const transportFetch = vi.fn(
      (_url: string, init: RequestInit) =>
        new Promise<Response>((resolve, reject) => {
          const signal = init.signal!;
          signal.addEventListener('abort', () => reject(signal.reason), { once: true });
          const answer = answers.shift();
          if (answer) resolve(answer);
        }),
    );
    const timeoutSignal = vi.fn((milliseconds: number) => {
      const controller = new AbortController();
      setTimeout(
        () => controller.abort(new DOMException(`deadline:${milliseconds}`, 'TimeoutError')),
        milliseconds,
      );
      return controller.signal;
    });
    return { transportFetch, timeoutSignal };
  }
  const requestIdOf = (call: unknown[]) =>
    (JSON.parse(String((call[1] as RequestInit).body)) as { requestId: string }).requestId;

  afterEach(() => vi.useRealTimers());

  it('首个请求 2.5 秒无应答即以同一 requestId 重发，先到的应答胜出并中止另一条', async () => {
    vi.useFakeTimers();
    const rejection = Response.json(
      { code: 'upstream_unavailable', message: 'busy' },
      { status: 503 },
    );
    const { transportFetch, timeoutSignal } = hangingTransport([null, rejection]);
    const client = createApiClient({ fetch: transportFetch, timeoutSignal });
    beginSpeechTrace('hedge');
    const pending = withTicketTrace('hedge', 'ticket', () =>
      client.createVoiceRun('token', 'request-1'),
    );

    await vi.advanceTimersByTimeAsync(2_499);
    expect(transportFetch).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(1);

    const result = await pending;
    expect(result).toMatchObject({ ok: false, status: 503 });
    expect(ticketStatsOf(result)).toEqual({ attempts: 2, elapsedMs: 2_500 });
    expect(freezeSpeechTrace('hedge').speechTrace).toMatchObject([
      { kind: 'ticket', error: 'cancelled' },
      { kind: 'ticket', status: 503, error: 'http_error' },
    ]);
    expect(transportFetch).toHaveBeenCalledTimes(2);
    expect(transportFetch.mock.calls.map(requestIdOf)).toEqual(['request-1', 'request-1']);
    expect(timeoutSignal.mock.calls.map(([ms]) => ms)).toEqual([10_000, 7_500]);
    expect((transportFetch.mock.calls[0]?.[1] as RequestInit).signal?.aborted).toBe(true);
  });

  it('所有重发都无应答时在共享的 10 秒预算内以超时收敛', async () => {
    vi.useFakeTimers();
    const { transportFetch, timeoutSignal } = hangingTransport([]);
    const client = createApiClient({ fetch: transportFetch, timeoutSignal });
    let settled = false;
    const pending = client.createVoiceRun('token', 'request-1').finally(() => {
      settled = true;
    });

    await vi.advanceTimersByTimeAsync(9_999);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);

    await expect(pending).resolves.toMatchObject({
      ok: false,
      status: 0,
      action: 'network',
      transportFailure: 'timeout',
    });
    expect(transportFetch).toHaveBeenCalledTimes(3);
  });
});

describe('服务端之前一层的裸错误', () => {
  it.each([
    ['空体', ''],
    ['空 JSON', 'null'],
    ['HTML 体', '<html><body><h1>401 Unauthorized</h1></body></html>'],
  ])('裸 401（%s，无契约错误体）仍是 reauth：失效 token 必须清得掉', async (_name, body) => {
    fetchMock.mockResolvedValueOnce(new Response(body, { status: 401 }));

    await expect(apiClient.me('stale-token')).resolves.toMatchObject({
      ok: false,
      status: 401,
      code: 'unauthorized',
      action: 'reauth',
    });
  });

  it('带有效 code 的 401 仍按 code 派生，不被状态码兜底覆盖', async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ message: 'no', code: 'unauthorized' }), { status: 401 }),
    );

    await expect(apiClient.me('stale-token')).resolves.toMatchObject({
      code: 'unauthorized',
      action: 'reauth',
    });
  });

  it('其余状态码不补兜底 code：裸 500 仍按客户端缺陷处理', async () => {
    fetchMock.mockResolvedValueOnce(new Response('<html>oops</html>', { status: 500 }));
    const result = await apiClient.me('token');

    expect(result).toMatchObject({ ok: false, status: 500, action: 'report_defect' });
    expect(result).not.toHaveProperty('code');
  });
});

it('头像请求仅携带当前账户凭据访问 Pressay 并读取二进制图片', async () => {
  fetchMock.mockResolvedValueOnce(
    new Response(new Uint8Array([255, 216, 255]), { headers: { 'content-type': 'image/jpeg' } }),
  );
  expect(await apiClient.avatar('token')).toEqual({
    ok: true,
    data: new Uint8Array([255, 216, 255]),
  });
  const [url, options] = fetchMock.mock.calls[0]!;
  expect(new URL(url).pathname).toBe('/api/v1/me/avatar');
  expect(new Headers(options.headers).get('authorization')).toBe('Bearer token');
});

it('旧服务拒绝链路字段时保留原事件标识且仅去除诊断重发一次', async () => {
  const body = {
    name: 'run_failed',
    mode: 'dictation',
    eventId: '00000000-0000-4000-8000-000000000001',
    platform: 'macos',
    clientVersion: '1.8.0',
    reason: 'timeout',
  } as const;
  fetchMock
    .mockResolvedValueOnce(Response.json({ code: 'bad_request' }, { status: 400 }))
    .mockResolvedValueOnce(new Response(null, { status: 204 }));
  await apiClient.recordClientEvent('token', {
    ...body,
    speechTrace: [{ kind: 'ticket', stage: 'dns', durationMs: 900, startMs: 0, error: 'timeout' }],
  });
  expect(fetchMock).toHaveBeenCalledTimes(2);
  expect(JSON.parse(fetchMock.mock.calls[1]![1].body)).toEqual(body);
});
