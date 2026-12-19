import type * as RewriteEngineModule from '../../src/modules/writing/rewrite-engine.js';
import { DEFAULT_MY_PREFERENCES } from '@pressay/contracts';

import type { CommandRequestLookup } from '../../src/data-access/command-request.repository.js';

import Fastify, { type onRequestHookHandler } from 'fastify';
import { createFakeLlmRuntime } from '../helpers/llm-runtime-fake.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Routing-level tests for /api/v1/commands.
 *
 * Replace authentication, quota, and execution engine with controllable proxies, and validate the contract behavior of endpoints.
 * Parameter validation, quota rejection, successful measurement, and failed cases do not result in degradation.
 * Complete JSON response per request, failure will be indicated by HTTP status code and error body.
 */

const {
  executeRewriteMock,
  recordMock,
  quotaMock,
  requireSessionMock,
  textLookupMock,
  textClaimMock,
  textCompleteMock,
} = vi.hoisted(() => ({
  executeRewriteMock: vi.fn(),
  recordMock: vi.fn(async (_input?: unknown) => {}),
  quotaMock: vi.fn(async () => true),
  requireSessionMock: vi.fn(),
  textLookupMock: vi.fn(async (): Promise<CommandRequestLookup> => ({ kind: 'missing' })),
  textClaimMock: vi.fn(
    async (): Promise<CommandRequestLookup> => ({ kind: 'known', completed: false }),
  ),
  textCompleteMock: vi.fn(async () => {}),
}));

vi.mock('../../src/modules/writing/rewrite-engine.js', async (importOriginal) => ({
  ...(await importOriginal<typeof RewriteEngineModule>()),
  executeRewrite: executeRewriteMock,
}));
vi.mock('../../src/data-access/usage-record.repository.js', () => ({
  usageRecordRepository: { record: recordMock },
}));
vi.mock('../../src/data-access/command-request.repository.js', () => ({
  commandRequestRepository: {
    acquire: vi.fn(async () => 'execution-1'),
    release: vi.fn(),
    lookup: textLookupMock,
    claim: textClaimMock,
    complete: textCompleteMock,
  },
}));
vi.mock('../../src/modules/speech-runs/quota.js', () => ({
  hasQuotaRemaining: quotaMock,
}));
vi.mock('../../src/modules/metering/record-usage.js', () => ({
  recordCosts: vi.fn(async () => {}),
  recordOperationUsage: vi.fn(async (input: unknown, complete: () => Promise<void>) => {
    await complete();
    await recordMock(input);
    return { recorded: true };
  }),
}));
vi.mock('../../src/platform/http/authenticate.js', () => ({
  requireSession: requireSessionMock,
}));

const { executeRewrite, RewriteUnavailableError } = await vi.importActual<
  typeof RewriteEngineModule
>('../../src/modules/writing/rewrite-engine.js');
const { registerCommandRoutes, __resetCommandRateLimitForTests } =
  await import('../../src/modules/writing/route.js');
let userSequence = 0;

const validBody = {
  requestId: 'request-1',
  text: '我觉得我们可能应该考虑下周发布。',
  instruction: '写得更坚定、更简洁',
} as const;

function buildApp(): ReturnType<typeof Fastify> {
  const app = Fastify({ logger: false });
  registerCommandRoutes(app);
  return app;
}

async function post(app: ReturnType<typeof Fastify>, payload: unknown) {
  return app.inject({ method: 'POST', url: '/v1/commands', payload });
}

beforeEach(() => {
  userSequence += 1;
  // The throttling window and concurrency counting are module-level: if not clarified, the "number of times rejected" will depend on the order in which the test cases are written.
  __resetCommandRateLimitForTests();
  executeRewriteMock
    .mockReset()
    .mockResolvedValue({ text: '先订停车位，然后值机。', wordCount: 10 });
  recordMock.mockClear();
  quotaMock.mockReset();
  quotaMock.mockResolvedValue(true);
  requireSessionMock.mockReset();
  textLookupMock.mockReset().mockResolvedValue({ kind: 'missing' });
  textClaimMock.mockReset().mockResolvedValue({ kind: 'known', completed: false });
  textCompleteMock.mockReset().mockResolvedValue(undefined);
  requireSessionMock.mockImplementation(async (request: { authUser?: unknown }) => {
    request.authUser = {
      id: `user-${userSequence}`,
      email: 'test@example.com',
      plan: 'free',
      preferences: { ...DEFAULT_MY_PREFERENCES, locale: 'zh-CN' },
      createdAt: '2026-07-22T00:00:00.000Z',
    };
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

/** Prevent the model from being called. */
function failRewrite(error: Error): void {
  executeRewriteMock.mockRejectedValue(error);
}

describe('POST /v1/commands', () => {
  it('旧 /v1/writing/rewrites 路径不再暴露', async () => {
    const app = buildApp();
    const response = await app.inject({
      method: 'POST',
      url: '/v1/writing/rewrites',
      payload: validBody,
    });

    expect(response.statusCode).toBe(404);
    expect(executeRewriteMock).not.toHaveBeenCalled();
    await app.close();
  });

  it('[command.rate-limited-per-account] 逐账户 20 次/分钟、同时至多 3 条在途，超出时拒绝且不调用模型', async () => {
    const app = buildApp();

    // Rate: The same account is allowed to pass 20 times in a row, but the 21st time is rejected.
    for (let attempt = 0; attempt < 20; attempt += 1) {
      const allowed = await post(app, { ...validBody, requestId: `rate-${attempt}` });
      expect(allowed.statusCode, `第 ${attempt + 1} 次`).toBe(200);
    }
    const callsBefore = executeRewriteMock.mock.calls.length;
    const limited = await post(app, { ...validBody, requestId: 'rate-final' });

    expect(limited.statusCode).toBe(429);
    expect(limited.json()).toMatchObject({ code: 'rate_limited' });
    expect(Number(limited.headers['retry-after'])).toBeGreaterThan(0);
    // The quota gate does not have a reserved pure read, and the token cost does not incur any charges when the package pool is not fully utilized:
    // A request that is rate-limited must never still drive a model call.
    expect(executeRewriteMock.mock.calls.length, '被限流的请求仍然调用了模型').toBe(callsBefore);
    await app.close();
  });

  it('[command.concurrency-capped-per-account] 同账户第 4 条并发指令在模型调用前被拒', async () => {
    const app = buildApp();
    // Hold the model in focus to create a realistic "in transit" state.
    let release = (): void => {};
    const pending = new Promise<void>((resolve) => {
      release = () => resolve();
    });
    executeRewriteMock.mockImplementation(async () => {
      await pending;
      return { text: '停车位先订，再值机。', wordCount: 10 };
    });

    const inflight = [0, 1, 2].map((index) =>
      post(app, { ...validBody, requestId: `concurrent-${index}` }),
    );
    // Only the fourth one is meaningful after all three have entered the processor (each occupying a slot).
    await new Promise((resolve) => setImmediate(resolve));

    const rejected = await post(app, { ...validBody, requestId: 'concurrent-3' });

    expect(rejected.statusCode).toBe(429);
    expect(rejected.json()).toMatchObject({ code: 'rate_limited' });

    release();
    const settled = await Promise.all(inflight);

    expect(settled.map((response) => response.statusCode)).toEqual([200, 200, 200]);
    await app.close();
  });

  it('[command.meters-as-command] 指令成功：一次返回整体替换文本并按 command 计量', async () => {
    const app = buildApp();
    const response = await post(app, validBody);

    expect(response.statusCode).toBe(200);
    expect(response.headers['content-type']).toMatch(/application\/json/);
    expect(response.json()).toEqual({
      requestId: 'request-1',
      text: '先订停车位，然后值机。',
      wordCount: 10,
    });
    expect(recordMock).toHaveBeenCalledOnce();
    expect(recordMock).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: expect.stringMatching(/^user-/),
        feature: 'command',
        asrDurationMs: 0,
        requestId: 'command:request-1',
      }),
    );
    expect(recordMock.mock.calls[0]?.[0]).not.toHaveProperty('completionEvent');
    await app.close();
  });

  it('执行引擎只收到指令形态，不存在 action 或 translateTarget 分支', async () => {
    const app = buildApp();
    const response = await post(app, validBody);

    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ requestId: 'request-1' });
    expect(executeRewriteMock.mock.calls[0]?.[0]).toMatchObject({
      instruction: '写得更坚定、更简洁',
    });
    expect(executeRewriteMock.mock.calls[0]?.[0]).not.toHaveProperty('action');
    expect(executeRewriteMock.mock.calls[0]?.[0]).not.toHaveProperty('translateTarget');
    expect(executeRewriteMock.mock.calls[0]?.[0]).not.toHaveProperty('cursorOffset');
    expect(recordMock).toHaveBeenCalledWith(expect.objectContaining({ feature: 'command' }));
    await app.close();
  });

  it('写作请求将相邻文字送给引擎，空选区保持为空', async () => {
    const app = buildApp();
    const context = { before: '阿桃放飞风筝。', after: '天色暗了。' };
    await post(app, { ...validBody, semantics: 'writing', text: '', context });
    expect(executeRewriteMock.mock.calls[0]?.[0]).toMatchObject({ text: '', context });
    await app.close();
  });

  it.each([{ before: 'x'.repeat(2001) }, { after: '😀'.repeat(501) }, { appId: 'forbidden' }])(
    '拒绝越界或含宿主标识的补写上下文（第 %# 组）',
    async (context) => {
      const app = buildApp();
      expect((await post(app, { ...validBody, semantics: 'writing', context })).statusCode).toBe(
        400,
      );
      expect(executeRewriteMock).not.toHaveBeenCalled();
      await app.close();
    },
  );

  it('cursorOffset 不再属于请求契约，传入时直接拒绝', async () => {
    const app = buildApp();
    const response = await post(app, { ...validBody, cursorOffset: 2 });

    expect(response.statusCode).toBe(400);
    expect(executeRewriteMock).not.toHaveBeenCalled();
    await app.close();
  });

  it('缺少或传入空白指令时 400', async () => {
    const app = buildApp();
    for (const instruction of [undefined, '   ']) {
      const response = await post(app, { ...validBody, instruction });
      expect(response.statusCode).toBe(400);
    }

    expect(executeRewriteMock).not.toHaveBeenCalled();
    await app.close();
  });

  it('[command.independent-of-realtime-quota] 实时额度用尽仍可执行文本指令', async () => {
    quotaMock.mockResolvedValue(false);
    const app = buildApp();
    const response = await post(app, validBody);

    expect(response.statusCode).toBe(200);
    expect(executeRewriteMock).toHaveBeenCalledOnce();
    expect(quotaMock).not.toHaveBeenCalled();
    await app.close();
  });

  it('另一服务实例持有同一指令的租约时不再执行模型或计量', async () => {
    const { commandRequestRepository } =
      await import('../../src/data-access/command-request.repository.js');
    vi.mocked(commandRequestRepository.acquire).mockResolvedValueOnce(null);
    const app = buildApp();
    const response = await post(app, validBody);
    expect(response.statusCode).toBe(409);
    expect(executeRewriteMock).not.toHaveBeenCalled();
    expect(recordMock).not.toHaveBeenCalled();
    await app.close();
  });

  it('[command.completed-id-is-spent] 已完成的 requestId 再次到达返回 409，不调用模型', async () => {
    textLookupMock.mockResolvedValue({ kind: 'known', completed: true });
    const app = buildApp();
    const response = await post(app, validBody);

    expect(response.statusCode).toBe(409);
    expect(response.json()).toMatchObject({ code: 'conflict' });
    // If replay is allowed, it refers to a paid call where the gate is passed without recording the cost.
    expect(executeRewriteMock, '重放已完成的 requestId 仍然调用了模型').not.toHaveBeenCalled();
    expect(recordMock).not.toHaveBeenCalled();
    await app.close();
  });

  it('[command.retry-keeps-usage-separate] 已认领未完成的指令仍可重试并结算', async () => {
    textLookupMock.mockResolvedValue({ kind: 'known', completed: false });
    quotaMock.mockResolvedValue(false);
    const app = buildApp();
    const response = await post(app, validBody);

    expect(response.statusCode).toBe(200);
    expect(executeRewriteMock).toHaveBeenCalledOnce();
    expect(recordMock).toHaveBeenCalledOnce();
    expect(quotaMock).not.toHaveBeenCalled();
    await app.close();
  });

  it('[command.failure-is-http-status] 上游不可用：503 错误体，不计量', async () => {
    failRewrite(new RewriteUnavailableError('LlmError: unavailable'));
    const app = buildApp();
    const response = await post(app, validBody);

    expect(response.statusCode).toBe(503);
    expect(response.headers['content-type']).toMatch(/application\/json/);
    expect(response.json()).toMatchObject({ code: 'upstream_unavailable' });
    expect(recordMock).not.toHaveBeenCalled();
    await app.close();
  });

  it('意外异常是 500 internal_error，不冒充上游不可用', async () => {
    failRewrite(new Error('a bug'));
    const app = buildApp();
    const response = await post(app, validBody);

    expect(response.statusCode).toBe(500);
    expect(response.json()).toMatchObject({ code: 'internal_error' });
    expect(recordMock).not.toHaveBeenCalled();
    await app.close();
  });

  it.each(['missing_info', 'capability_unavailable'])(
    '[command.instruction-unclear-is-422] 写作失败 %s 返回 422 且不计量',
    async (fail) => {
      const runtime = createFakeLlmRuntime({ respond: () => ({ text: JSON.stringify({ fail }) }) });
      executeRewriteMock.mockImplementation((input) => executeRewrite(input, runtime));
      const app = buildApp();
      const response = await post(app, { ...validBody, semantics: 'writing' });

      expect(response.statusCode).toBe(422);
      expect(response.json()).toMatchObject({ code: 'command_instruction_unclear' });
      expect(recordMock).not.toHaveBeenCalled();
      await app.close();
    },
  );

  it('[command.inflight-retry-joins-model-call] 同一请求并发重试只调用一次模型并只计量一次', async () => {
    let resolveOutcome: ((value: { text: string; wordCount: number }) => void) | undefined;
    executeRewriteMock.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveOutcome = resolve;
        }),
    );
    const app = buildApp();
    const first = post(app, validBody);
    await vi.waitFor(() => expect(executeRewriteMock).toHaveBeenCalledOnce());
    const second = post(app, validBody);
    // appInject returns thenable; first confirm that the second request indeed enters the route, then end the first model call.
    await vi.waitFor(() => expect(requireSessionMock).toHaveBeenCalledTimes(2));
    await new Promise((resolve) => setImmediate(resolve));

    expect(executeRewriteMock).toHaveBeenCalledOnce();
    resolveOutcome?.({ text: '只执行一次。', wordCount: 6 });
    const responses = await Promise.all([first, second]);

    expect(responses.map((response) => response.statusCode)).toEqual([200, 200]);
    expect(
      responses.every((response) => (response.json() as { text: string }).text === '只执行一次。'),
    ).toBe(true);
    expect(executeRewriteMock).toHaveBeenCalledOnce();
    expect(recordMock).toHaveBeenCalledOnce();
    await app.close();
  });

  it('同 requestId 同内容的重试合并进原调用：不 409、不再调用模型、只计量一次', async () => {
    let resolveOutcome: ((value: { text: string; wordCount: number }) => void) | undefined;
    executeRewriteMock.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveOutcome = resolve;
        }),
    );
    const app = buildApp();
    const first = post(app, validBody);
    await vi.waitFor(() => expect(executeRewriteMock).toHaveBeenCalledOnce());
    const second = post(app, { ...validBody });
    await vi.waitFor(() => expect(requireSessionMock).toHaveBeenCalledTimes(2));
    await new Promise((resolve) => setImmediate(resolve));
    resolveOutcome?.({ text: '只执行一次。', wordCount: 6 });
    const responses = await Promise.all([first, second]);

    expect(responses.map((response) => response.statusCode)).toEqual([200, 200]);
    expect(executeRewriteMock).toHaveBeenCalledOnce();
    expect(recordMock).toHaveBeenCalledOnce();
    await app.close();
  });

  it('[command.mismatched-retry-conflicts] 同一 requestId 携带不同内容时返回 409', async () => {
    textLookupMock.mockResolvedValue({ kind: 'mismatch' });
    const app = buildApp();
    const response = await post(app, { ...validBody, text: '这是另一段文字。' });

    expect(response.statusCode).toBe(409);
    expect(executeRewriteMock).not.toHaveBeenCalled();
    await app.close();
  });

  it('非法请求体 400', async () => {
    const app = buildApp();
    const response = await post(app, { text: '' });

    expect(response.statusCode).toBe(400);
    await app.close();
  });

  it('遗留 translate 分支与旧字段已被拒绝', async () => {
    const app = buildApp();
    const response = await post(app, {
      action: 'translate',
      text: '那个，先订停车位，然后值机。',
      outputLanguage: 'auto',
      translateTargets: ['en'],
      vocabulary: [],
      writingStyleProfile: null,
    });

    expect(response.statusCode).toBe(400);
    expect(executeRewriteMock).not.toHaveBeenCalled();
    await app.close();
  });

  it('[command.disconnect-aborts-model-call] 真实 HTTP 断开在最后一个接收方离开时中止模型，且不计量', async () => {
    let upstreamSignal: AbortSignal | undefined;
    let finishUpstream = () => {};
    executeRewriteMock.mockImplementation((input: { signal?: AbortSignal }) => {
      upstreamSignal = input.signal;
      return new Promise((resolve, reject) => {
        finishUpstream = () => resolve({ text: '迟到结果', wordCount: 4 });
        input.signal?.addEventListener(
          'abort',
          () => reject(new RewriteUnavailableError('LlmError: aborted')),
          { once: true },
        );
      });
    });
    const app = buildApp();
    let closed = 0;
    const trackDisconnects: onRequestHookHandler = (_request, reply, done) => {
      reply.raw.once('close', () => {
        closed += 1;
      });
      done();
    };
    app.addHook('onRequest', trackDisconnects);
    const base = await app.listen({ host: '127.0.0.1', port: 0 });
    const first = new AbortController();
    const second = new AbortController();
    const send = (signal: AbortSignal) =>
      fetch(`${base}/v1/commands`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(validBody),
        signal,
      }).catch((error: unknown) => error);

    try {
      const firstResult = send(first.signal);
      await vi.waitFor(() => expect(upstreamSignal).toBeInstanceOf(AbortSignal));
      const secondResult = send(second.signal);
      await vi.waitFor(() => expect(requireSessionMock).toHaveBeenCalledTimes(2));

      first.abort();

      expect(await firstResult).toMatchObject({ name: 'AbortError' });

      await vi.waitFor(() => expect(closed).toBe(1));

      expect(upstreamSignal?.aborted).toBe(false);

      second.abort();

      expect(await secondResult).toMatchObject({ name: 'AbortError' });

      await vi.waitFor(() => expect(upstreamSignal?.aborted).toBe(true));

      expect(executeRewriteMock).toHaveBeenCalledOnce();
      expect(recordMock).not.toHaveBeenCalled();
      expect(textCompleteMock).not.toHaveBeenCalled();
    } finally {
      first.abort();
      second.abort();
      finishUpstream();
      await app.close();
    }
  });
});

it('writing 空素材创作返回明确交付意图，旧请求仍拒绝空素材', async () => {
  const app = buildApp();
  executeRewriteMock.mockResolvedValueOnce({
    text: '明天我晚到十分钟。',
    wordCount: 9,
    delivery: 'insert',
  });
  const response = await post(app, { ...validBody, text: '', semantics: 'writing' });

  expect(response.statusCode).toBe(200);
  expect(response.json()).toEqual({
    requestId: validBody.requestId,
    text: '明天我晚到十分钟。',
    wordCount: 9,
    delivery: 'insert',
  });
  expect(executeRewriteMock.mock.calls[0]?.[0]).toMatchObject({ text: '', semantics: 'writing' });

  const old = await post(app, { ...validBody, requestId: 'old-empty', text: '' });

  expect(old.statusCode).toBe(400);
  await app.close();
});

it.each(['zh-TW', 'zh-CN'])(
  'writing 将 %s 界面语言和原始转录分别传给模型',
  async (displayLocale) => {
    const app = buildApp();
    const instruction = '帮我写一封简短的邮件，问对方明天下午是否方便同步专案进度。';
    const runtime = createFakeLlmRuntime({
      respond: () => ({ text: '{"delivery":"insert","text":"Hello."}' }),
    });
    executeRewriteMock.mockImplementation((input) => executeRewrite(input, runtime));

    try {
      const response = await post(app, {
        ...validBody,
        text: '',
        semantics: 'writing',
        instruction,
        displayLocale,
      });

      expect(response.statusCode).toBe(200);
      const messages = runtime.requests[0]?.messages;
      expect(messages?.[0]?.content).toContain(`界面语言（displayLocale）：${displayLocale}`);
      expect(messages?.[1]?.content).toContain(instruction);
    } finally {
      await app.close();
    }
  },
);

it('旧请求响应不增加 delivery，保持整体替换', async () => {
  const app = buildApp();
  const response = await post(app, validBody);

  expect(response.statusCode).toBe(200);
  expect(response.json()).not.toHaveProperty('delivery');
  expect(executeRewriteMock.mock.calls[0]?.[0]).not.toHaveProperty('semantics');
  await app.close();
});
