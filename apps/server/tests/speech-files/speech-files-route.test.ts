import Fastify from 'fastify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
process.env['NODE_ENV'] = 'test';
const mocks = vi.hoisted(() => ({ grant: vi.fn(), complete: vi.fn(), tick: vi.fn() }));
vi.mock('../../src/modules/speech-files/service.js', () => ({ speechFileService: mocks }));
vi.mock('../../src/platform/http/authenticate.js', () => ({
  requireSession: vi.fn(async (request) => {
    request.authUser = { id: 'owner' };
  }),
}));
import {
  registerSpeechFileRoutes,
  installSpeechFileWorker,
} from '../../src/modules/speech-files/route.js';
import { resetServerEnvForTests } from '../../src/config/env.js';
const task = {
  id: '11111111-1111-4111-8111-111111111111',
  requestId: 'recording',
  status: 'running',
  provider: 'elevenlabs',
  createdAt: '2026-10-22T00:00:00Z',
  expiresAt: '2026-10-23T00:00:00Z',
  durationMs: null,
  retryAfterMs: 1000,
};
const grantTask = { id: task.id, requestId: task.requestId, status: task.status };
const headers = { 'x-df-client': 'pressay-macos/1.1.1', authorization: 'Bearer token' };
const input = { requestId: 'recording' };
beforeEach(() => {
  vi.clearAllMocks();
  mocks.tick.mockResolvedValue(undefined);
  mocks.grant.mockResolvedValue({ ok: true, body: { task: grantTask, grant: null, terms: [] } });
  mocks.complete.mockResolvedValue({
    ok: true,
    body: { ...task, status: 'succeeded', durationMs: 1000 },
  });
});
afterEach(() => {
  resetServerEnvForTests();
  vi.useRealTimers();
});
async function app() {
  const a = Fastify({ logger: false });
  registerSpeechFileRoutes(a);
  await a.ready();
  return a;
}
describe('文件恢复两个端点', () => {
  it('[pressay-rf-2026-10-26] Grant 无计量，Complete 接收正整数时长；拒绝 Grant 的旧字段', async () => {
    const a = await app();
    try {
      const report = {
        requestId: input.requestId,
        status: 'succeeded',
        mode: 'command',
        durationMs: 86_400_000,
      };
      mocks.complete.mockResolvedValue({
        ok: true,
        body: { ...task, status: 'succeeded', durationMs: report.durationMs },
      });

      const httpResponse = await a.inject({
        method: 'POST',
        url: '/v1/speech/files/grant',
        headers,
        payload: input,
      });

      expect(httpResponse.statusCode).toBe(200);

      const response = await a.inject({
        method: 'POST',
        url: '/v1/speech/files/complete',
        headers,
        payload: report,
      });

      expect(response.statusCode).toBe(200);
      expect(response.json().durationMs).toBe(report.durationMs);
      expect(mocks.complete).toHaveBeenCalledExactlyOnceWith('owner', report);
      for (const extra of [
        { contentType: 'audio/ogg' },
        { byteLength: 4317 },
        { sha256: 'a'.repeat(64) },
        { mode: 'dictation' },
        { durationMs: 1000 },
        { languageHints: ['zh'] },
      ]) {
        expect(
          (
            await a.inject({
              method: 'POST',
              url: '/v1/speech/files/grant',
              headers,
              payload: { ...input, ...extra },
            })
          ).statusCode,
        ).toBe(400);
      }
    } finally {
      await a.close();
    }
  });
  it('[pressay-rf-2026-10-24] 只暴露 Grant 和 Complete，旧端点全部消失', async () => {
    const a = await app();
    for (const [method, url] of [
      ['GET', '/v1/speech/files/capabilities'],
      ['POST', '/v1/speech/files/prepare'],
      ['GET', `/v1/speech/files/${task.id}`],
      ['DELETE', `/v1/speech/files/${task.id}`],
      ['POST', `/v1/speech/files/${task.id}/grant`],
      ['POST', `/v1/speech/files/${task.id}/complete`],
      ['POST', `/v1/speech/files/${task.id}/ack`],
    ] as const)
      expect((await a.inject({ method, url, headers })).statusCode).toBe(404);

    expect(
      (
        await a.inject({ method: 'POST', url: '/v1/speech/files/grant', headers, payload: input })
      ).json(),
    ).toEqual({ task: grantTask, grant: null, terms: [] });
    expect(
      (
        await a.inject({
          method: 'POST',
          url: '/v1/speech/files/complete',
          headers,
          payload: {
            requestId: 'recording',
            status: 'succeeded',
            mode: 'dictation',
            durationMs: 1000,
          },
        })
      ).json(),
    ).toMatchObject({ status: 'succeeded' });
    await a.close();
  });
  it.each(['macos', 'windows', 'ios', 'android'])(
    '%s 可授权与报告，状态找回不重复签发',
    async (platform) => {
      const a = await app();
      const client = { ...headers, 'x-df-client': `pressay-${platform}/1.1.1` };

      const response = await a.inject({
        method: 'POST',
        url: '/v1/speech/files/grant',
        headers: client,
        payload: input,
      });
      expect(response.statusCode).toBe(200);
      const httpResponse = await a.inject({
        method: 'POST',
        url: '/v1/speech/files/complete',
        headers: client,
        payload: {
          requestId: input.requestId,
          status: 'succeeded',
          mode: 'dictation',
          durationMs: 1000,
        },
      });
      expect(httpResponse.statusCode).toBe(200);
      expect(mocks.grant).toHaveBeenCalledExactlyOnceWith('owner', input);
      expect(mocks.complete).toHaveBeenCalledExactlyOnceWith('owner', {
        requestId: input.requestId,
        status: 'succeeded',
        mode: 'dictation',
        durationMs: 1000,
      });
      await a.close();
    },
  );
  it('Grant 状态找回共用每账户请求预算，Complete 不被此预算阻止', async () => {
    const a = await app();
    for (let i = 0; i < 30; i++)
      expect(
        (await a.inject({ method: 'POST', url: '/v1/speech/files/grant', headers, payload: input }))
          .statusCode,
      ).toBe(200);
    const limited = await a.inject({
      method: 'POST',
      url: '/v1/speech/files/grant',
      headers,
      payload: input,
    });

    expect(limited.statusCode).toBe(429);
    expect(limited.headers['x-df-speech-file-limit']).toBe('request_rate');
    expect(limited.headers['retry-after']).toBeDefined();
    const response = await a.inject({
      method: 'POST',
      url: '/v1/speech/files/complete',
      headers,
      payload: { requestId: 'recording', status: 'abandoned' },
    });

    expect(response.statusCode).toBe(200);
    await a.close();
  });
  it('[speech.files-no-content-storage] 两个端点只接收严格元数据，未知客户端拒绝', async () => {
    const a = await app();
    for (const [url, payload] of [
      ['/v1/speech/files/grant', input],
      ['/v1/speech/files/complete', { requestId: 'recording', status: 'abandoned' }],
    ] as const) {
      expect((await a.inject({ method: 'POST', url, payload })).statusCode).toBe(403);
      expect(
        (
          await a.inject({
            method: 'POST',
            url,
            headers,
            payload: { ...payload, audio: 'private' },
          })
        ).statusCode,
      ).toBe(400);
      expect(
        (await a.inject({ method: 'POST', url, headers, payload: { ...payload, text: 'private' } }))
          .statusCode,
      ).toBe(400);
    }

    expect(mocks.grant).not.toHaveBeenCalled();
    expect(mocks.complete).not.toHaveBeenCalled();
    await a.close();
  });
  it('后台worker在实例ready与定时唤醒，关闭撤销计时器', async () => {
    vi.useFakeTimers();
    resetServerEnvForTests();
    const a = Fastify({ logger: false });
    installSpeechFileWorker(a);
    await a.ready();
    await Promise.resolve();

    expect(mocks.tick).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(5000);

    expect(mocks.tick).toHaveBeenCalledTimes(2);
    await a.close();
    await vi.advanceTimersByTimeAsync(5000);

    expect(mocks.tick).toHaveBeenCalledTimes(2);
  });
  it('[pressay-rf-2026-10-23-6] 正常关闭等待进行中的收尾，不把租约遗留给重启后的进程', async () => {
    vi.useFakeTimers();
    resetServerEnvForTests();
    let finish!: () => void;
    mocks.tick.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    const a = Fastify({ logger: false });
    installSpeechFileWorker(a);
    await a.ready();
    let closed = false;
    const closing = a.close().then(() => {
      closed = true;
    });
    await vi.advanceTimersByTimeAsync(10_000);

    expect(closed).toBe(false);
    expect(mocks.tick).toHaveBeenCalledTimes(1);
    finish();
    await closing;

    expect(closed).toBe(true);

    await vi.advanceTimersByTimeAsync(10_000);

    expect(mocks.tick).toHaveBeenCalledTimes(1);
  });
});
