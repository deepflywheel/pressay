import {
  SPEECH_FLOW_PROVIDER_SESSION_MAX_MS,
  SPEECH_RUN_DEV_CONFIG_HEADER,
  DEFAULT_MY_PREFERENCES,
} from '@pressay/contracts';
import websocket from '@fastify/websocket';
import Fastify, { type FastifyInstance } from 'fastify';
import WebSocket from 'ws';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { __setSpeechRunTicketLedgerForTests } from '../../src/data-access/speech-run-ticket.repository.js';
import { resetServerEnvForTests } from '../../src/config/env.js';
import type * as RecordUsageModule from '../../src/modules/metering/record-usage.js';
import type * as DraftEngineModule from '../../src/modules/speech-runs/draft-engine.js';
import type * as SharedGrantsModule from '../../src/modules/speech-runs/shared-grants.js';
import { createMemorySpeechRunTicketLedger } from '../helpers/memory-stores.js';

// Routing scenarios do not require database creation: Ticket exchange records are replaced with in-process proxies that run the same contract as PostgreSQL.
const fileUsage = vi.hoisted(() => vi.fn(async (_input: unknown) => ({ recorded: true })));
vi.mock('../../src/modules/metering/record-usage.js', async (importOriginal) => ({
  ...(await importOriginal<typeof RecordUsageModule>()),
  recordOperationUsage: fileUsage,
  recordCosts: vi.fn(async () => undefined),
}));
vi.mock('../../src/data-access/speech-run-timing.repository.js', () => ({
  recordSpeechRunTiming: vi.fn(async () => undefined),
}));
vi.mock('../../src/data-access/context-key.repository.js', () => ({
  accountPrivateKey: async () => null,
}));
vi.mock('../../src/modules/speech-runs/draft-engine.js', async (importOriginal) => ({
  ...(await importOriginal<typeof DraftEngineModule>()),
  formatDraftRevision: vi.fn(
    async (input: { formattedSnapshot: string; newRaw: string; system?: string }) => ({
      formattedText: input.formattedSnapshot + input.newRaw + '。',
      patch: [],
      metrics: { modelMs: 1, attempts: 1 },
      system: input.system ?? '',
    }),
  ),
}));
const ticketLedger = createMemorySpeechRunTicketLedger();
__setSpeechRunTicketLedgerForTests(ticketLedger);

/**
 * Run creates an idempotent regression test.
 *
 * Client preheating timed out after 10 seconds, failed after 15 seconds and will be retried: If the server does not perform deduplication according to `requestId`,
 * A single preheated timeout retry results in another copy of the provider grant being issued—the user didn't say a word, but one more copy of the credentials was generated.
 */

const {
  issuePressaySpeechGrantMock,
  requireSessionMock,
  resolveCandidatesMock,
  sessionResolveMock,
  fileStatusMock,
  canRefineMock,
} = vi.hoisted(() => ({
  fileStatusMock: vi.fn(),
  canRefineMock: vi.fn(async () => true),
  issuePressaySpeechGrantMock: vi.fn(),
  requireSessionMock: vi.fn(),
  // Conversation persistence verification during redemption: Restore the account using the token written at the time of issuance, simulating a persistent conversation.
  sessionResolveMock: vi.fn(async (token: string) => ({
    id: `session-${token}`,
    userId: token.replace(/^token:/, ''),
    expiresAt: '2099-01-01T00:00:00.000Z',
  })),
  resolveCandidatesMock: vi.fn(async () => ['soniox']),
}));

vi.mock('../../src/platform/http/authenticate.js', () => ({
  requireSession: requireSessionMock,
}));
import type * as UserRepositoryModule from '../../src/data-access/user.repository.js';
import type * as UsageRecordRepositoryModule from '../../src/data-access/usage-record.repository.js';

// During handshake, re-check the account by account ID (no encapsulation of account snapshots); the proxy restores the same test account by ID.
const findUserByIdMock = vi.hoisted(() => vi.fn());
vi.mock('../../src/data-access/user.repository.js', async (importOriginal) => {
  const original = await importOriginal<typeof UserRepositoryModule>();
  return {
    ...original,
    userRepository: { ...original.userRepository, findById: findUserByIdMock },
  };
});
vi.mock('../../src/data-access/session.repository.js', () => ({
  // The ticket only encapsulates the summary of the issued session; the surrogate summary is reversible, and the redemption side still uses the same resolve surrogate based on the original token.
  hashToken: (token: string) => `hash:${token}`,
  sessionRepository: {
    resolve: sessionResolveMock,
    resolveTokenHash: (hash: string) => sessionResolveMock(hash.replace(/^hash:/, '')),
  },
}));
const quotaForVoiceMock = vi.hoisted(() => vi.fn());
const sharedGrantConfigMock = vi.hoisted(() => vi.fn((): unknown => null));
const takeSharedGrantMock = vi.hoisted(() => vi.fn());
vi.mock('../../src/modules/speech-runs/shared-grants.js', async (importOriginal) => ({
  ...(await importOriginal<typeof SharedGrantsModule>()),
  sharedGrantConfig: sharedGrantConfigMock,
  takeSharedGrant: takeSharedGrantMock,
}));
const policyMock = vi.hoisted(() => vi.fn());
const speechFilesEnabledMock = vi.hoisted(() => vi.fn(() => true));
vi.mock('../../src/data-access/usage-record.repository.js', async (importOriginal) => {
  const current = await importOriginal<typeof UsageRecordRepositoryModule>();
  return {
    ...current,
    usageRecordRepository: { ...current.usageRecordRepository, quotaForVoice: quotaForVoiceMock },
  };
});
vi.mock('../../src/data-access/quota-policy.repository.js', () => ({
  quotaPolicyRepository: { effectivePolicy: policyMock },
}));
vi.mock('../../src/modules/speech-runs/quota.js', () => ({
  hasQuotaRemaining: vi.fn(async () => true),
}));
vi.mock('../../src/integrations/asr/client-grant.js', () => ({
  issuePressaySpeechGrant: issuePressaySpeechGrantMock,
}));
vi.mock('../../src/modules/speech/resolve.js', () => ({
  resolveSpeechProviderCandidates: resolveCandidatesMock,
}));
vi.mock('../../src/modules/speech-files/service.js', () => ({
  speechFileService: {
    status: fileStatusMock,
    canRefine: canRefineMock,
    capabilities: () => ({ enabled: speechFilesEnabledMock() }),
  },
}));

const { __resetSpeechRunStateForTests, registerSpeechFlowWebSocket, registerSpeechRunRoutes } =
  await import('../../src/modules/speech-runs/route.js');

function userWithId(id: string) {
  return {
    id,
    email: `${id}@example.com`,
    plan: 'free',
    preferences: { ...DEFAULT_MY_PREFERENCES, locale: 'zh-CN', speechProvider: 'soniox' },
    createdAt: '2026-07-22T00:00:00.000Z',
  };
}

let currentUser = userWithId('user-1');

async function buildApp(): Promise<FastifyInstance> {
  const app = Fastify({ logger: false });
  await app.register(websocket);
  registerSpeechRunRoutes(app);
  registerSpeechFlowWebSocket(app);
  return app;
}

async function issueTicket(app: FastifyInstance, requestId: string) {
  const response = await app.inject({
    method: 'POST',
    url: '/v1/speech/runs',
    payload: { requestId },
  });
  expect(response.statusCode).toBe(200);
  return response.json() as {
    runId: string;
    ticket: string;
    expiresAt: string;
    channelPath: string;
  };
}

beforeEach(() => {
  // The ticket table, idempotent index, and throttling window are all module-level: if not cleared, it will cause "the same requestId"
  // Whether to replay or create a new instance depends on who runs first (the four cases in this document share 'warm-1').
  __resetSpeechRunStateForTests();
  sharedGrantConfigMock.mockReturnValue(null);
  takeSharedGrantMock.mockReset();
  void ticketLedger.reset();
  findUserByIdMock.mockImplementation(async (id: string) => userWithId(id));
  canRefineMock.mockResolvedValue(true);
  currentUser = userWithId('user-1');
  resolveCandidatesMock.mockResolvedValue(['soniox']);
  issuePressaySpeechGrantMock.mockResolvedValue({
    version: 1,
    provider: 'soniox',
    model: 'stt-rt-v5',
    region: 'us',
    credentialSecret: 's'.repeat(32),
    websocketUrl: 'wss://stt-rt.soniox.com/transcribe-websocket',
    expiresAt: '2099-01-01T00:00:00.000Z',
    maxSessionSeconds: SPEECH_FLOW_PROVIDER_SESSION_MAX_MS / 1_000,
  });
  requireSessionMock.mockImplementation(
    async (request: { authUser?: unknown; authToken?: string }) => {
      request.authUser = currentUser;
      request.authToken = `token:${(request.authUser as { id: string }).id}`;
    },
  );
});

afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe('speech run 创建幂等', () => {
  it('开发环境缺少实时语音凭据时立即返回可识别的配置错误', async () => {
    vi.stubEnv('NODE_ENV', 'development');
    vi.stubEnv('PRESSAY_SPEECH_SONIOX_API_KEY', undefined);
    vi.stubEnv('PRESSAY_SPEECH_BAILIAN_API_KEY', undefined);
    vi.stubEnv('DF_SPEECH_SONIOX_API_KEY', undefined);
    vi.stubEnv('DF_SPEECH_BAILIAN_API_KEY', undefined);
    resetServerEnvForTests();
    const app = await buildApp();
    try {
      const response = await app.inject({
        method: 'POST',
        url: '/v1/speech/runs',
        payload: { requestId: 'missing-dev-config' },
      });

      expect(response.statusCode).toBe(503);
      expect(response.headers[SPEECH_RUN_DEV_CONFIG_HEADER]).toBe('missing-asr');
      expect(response.json()).toMatchObject({ code: 'upstream_unavailable' });
      expect(resolveCandidatesMock).not.toHaveBeenCalled();
      expect(issuePressaySpeechGrantMock).not.toHaveBeenCalled();
    } finally {
      await app.close();
      vi.unstubAllEnvs();
      resetServerEnvForTests();
    }
  });

  it('[speech.request-id-replays-run] 同一枚 requestId 回放同一个 run，供应商 grant 只签一次', async () => {
    const app = await buildApp();
    try {
      const first = await issueTicket(app, 'warm-1');
      const retry = await issueTicket(app, 'warm-1');

      expect(retry).toEqual(first);
      expect(retry.runId).toBe(first.runId);
      expect(issuePressaySpeechGrantMock).toHaveBeenCalledOnce();
    } finally {
      await app.close();
    }
  });

  it('[speech.concurrent-request-id-single-grant] 同一枚 requestId 的并发创建合并为一次签发，只签一份供应商凭据', async () => {
    const app = await buildApp();
    try {
      const [first, second] = await Promise.all([
        issueTicket(app, 'warm-concurrent'),
        issueTicket(app, 'warm-concurrent'),
      ]);

      expect(second).toEqual(first);
      expect(issuePressaySpeechGrantMock).toHaveBeenCalledOnce();
    } finally {
      await app.close();
    }
  });

  it('缺失 requestId 直接 400：run 创建不接受无幂等键的写入', async () => {
    const app = await buildApp();
    try {
      const response = await app.inject({ method: 'POST', url: '/v1/speech/runs', payload: {} });

      expect(response.statusCode).toBe(400);
      expect(issuePressaySpeechGrantMock).not.toHaveBeenCalled();
    } finally {
      await app.close();
    }
  });

  it('不同 requestId 各创建一个 run，runId 互不相同', async () => {
    const app = await buildApp();
    try {
      const first = await issueTicket(app, 'warm-a');
      const second = await issueTicket(app, 'warm-b');

      expect(second.ticket).not.toBe(first.ticket);
      expect(second.runId).not.toBe(first.runId);
      expect(issuePressaySpeechGrantMock).toHaveBeenCalledTimes(2);
    } finally {
      await app.close();
    }
  });

  it('[speech.request-id-scoped-per-account] 幂等键按账户隔离，另一个账户拿不到别人的票据', async () => {
    const app = await buildApp();
    try {
      const mine = await issueTicket(app, 'shared-key');
      currentUser = userWithId('user-2');
      const theirs = await issueTicket(app, 'shared-key');

      expect(theirs.ticket).not.toBe(mine.ticket);
      expect(issuePressaySpeechGrantMock).toHaveBeenCalledTimes(2);
    } finally {
      await app.close();
    }
  });

  it('[speech.expired-ticket-breaks-replay] 票据过期后同一枚 requestId 重新创建 run，而不是回放死票', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const app = await buildApp();
    try {
      const first = await issueTicket(app, 'warm-1');
      await vi.advanceTimersByTimeAsync(11 * 60_000);
      const reissued = await issueTicket(app, 'warm-1');

      expect(reissued.ticket).not.toBe(first.ticket);
    } finally {
      await app.close();
    }
  });

  it('[speech.redeemed-ticket-breaks-replay] 票据兑换后同一枚 requestId 重新创建 run，去重索引随之清除', async () => {
    const app = await buildApp();
    await app.listen({ port: 0, host: '127.0.0.1' });
    try {
      const address = app.server.address();
      if (typeof address !== 'object' || address === null) throw new Error('无监听地址');
      const issued = await issueTicket(app, 'warm-1');

      const socket = new WebSocket(
        `ws://127.0.0.1:${address.port}${issued.channelPath}?ticket=${encodeURIComponent(issued.ticket)}`,
      );
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => {
          socket.terminate();
          reject(new Error('握手 3 秒内未完成'));
        }, 3_000);
        socket.on('open', () => {
          clearTimeout(timer);
          socket.close();
          resolve();
        });
        socket.on('error', (error) => {
          clearTimeout(timer);
          reject(error);
        });
      });

      const reissued = await issueTicket(app, 'warm-1');

      expect(reissued.ticket).not.toBe(issued.ticket);
    } finally {
      await app.close();
    }
  });
});

describe('文件恢复文字票据', () => {
  const fileTaskId = 'bc4d6b22-5bb1-4f6f-8f7a-e53bd184a1c6';
  const headers = { 'x-df-client': 'pressay-macos/1.1.0' };
  const payload = { requestId: 'file-recovery', fileTaskId, fileTranscript: '完整恢复文本' };
  const succeeded = () => ({
    ok: true,
    body: {
      id: fileTaskId,
      status: 'succeeded',
      provider: 'elevenlabs',
      durationMs: 1_000,
    },
  });
  const fileConfig = {
    mode: 'dictation',
    outputLanguage: 'auto',
    spokenLanguages: [],
    vocabulary: [],
  };
  it('returns a single file draft and rejects a duplicate even after losing instance memory', async () => {
    fileStatusMock.mockResolvedValue(succeeded());
    fileUsage.mockClear();
    const app = await buildApp();
    const submit = () =>
      app.inject({
        method: 'POST',
        url: '/v1/speech/runs',
        headers,
        payload: { ...payload, fileConfig },
      });
    try {
      const first = await submit();
      expect(first.statusCode, first.body).toBe(200);
      const issued = first.json();
      expect(issued.fileResult).toMatchObject({
        type: 'refined',
        quality: 'formatted',
        refinedText: payload.fileTranscript + '。',
      });
      expect(await ticketLedger.isRedeemable(issued.ticket)).toBe(false);
      __resetSpeechRunStateForTests();
      expect((await submit()).statusCode).toBe(409);
      expect(fileUsage).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ asr: undefined, requestId: 'speech:' + issued.runId }),
      );
      expect(issuePressaySpeechGrantMock).not.toHaveBeenCalled();
    } finally {
      await app.close();
    }
  });
  it('accepts a combined request larger than the legacy ticket body without truncating text', async () => {
    fileStatusMock.mockResolvedValue(succeeded());
    const app = await buildApp();
    try {
      const fileTranscript = '字'.repeat(20_000);
      const vocabulary = Array.from({ length: 200 }, () => ({
        word: '名'.repeat(100),
        heardAs: Array(3).fill('词'.repeat(80)),
      }));
      const body = { ...payload, fileTranscript, fileConfig: { ...fileConfig, vocabulary } };
      expect(Buffer.byteLength(JSON.stringify(body))).toBeGreaterThan(256 * 1024);
      const response = await app.inject({
        method: 'POST',
        url: '/v1/speech/runs',
        headers,
        payload: body,
      });
      expect(response.statusCode).toBe(200);
      expect(response.json().fileResult.refinedText).toBe(fileTranscript + '。');
    } finally {
      await app.close();
    }
  });
  it('blocks revoked inline files before model use', async () => {
    fileStatusMock.mockResolvedValue(succeeded());
    canRefineMock.mockResolvedValue(false);
    fileUsage.mockClear();
    const app = await buildApp();
    try {
      const res = await app.inject({
        method: 'POST',
        url: '/v1/speech/runs',
        headers,
        payload: { ...payload, fileConfig },
      });
      expect(res.statusCode).toBe(403);
      expect(res.body).not.toContain(payload.fileTranscript);
      expect(fileUsage).not.toHaveBeenCalled();
    } finally {
      await app.close();
    }
  });
  it('冻结文件全文并回放同一票据，不签发实时 ASR 凭据', async () => {
    fileStatusMock.mockResolvedValue(succeeded());
    const app = await buildApp();
    try {
      const first = await app.inject({ method: 'POST', url: '/v1/speech/runs', headers, payload });
      const second = await app.inject({ method: 'POST', url: '/v1/speech/runs', headers, payload });

      expect(first.statusCode).toBe(200);
      expect(first.json().providerGrant).toBeNull();
      expect(second.json()).toEqual(first.json());
      expect(fileStatusMock).toHaveBeenCalledExactlyOnceWith('user-1', fileTaskId);
      expect(issuePressaySpeechGrantMock).not.toHaveBeenCalled();
    } finally {
      await app.close();
    }
  });
  it('领取后撤销文件任务会阻止票据兑换', async () => {
    fileStatusMock.mockResolvedValue(succeeded());
    const app = await buildApp();
    await app.listen({ port: 0, host: '127.0.0.1' });
    try {
      const response = await app.inject({
        method: 'POST',
        url: '/v1/speech/runs',
        headers,
        payload,
      });

      expect(response.statusCode).toBe(200);
      canRefineMock.mockResolvedValue(false);
      const issued = response.json();
      const address = app.server.address();
      if (!address || typeof address === 'string') throw new Error('无监听地址');
      const socket = new WebSocket(
        `ws://127.0.0.1:${address.port}${issued.channelPath}?ticket=${issued.ticket}`,
      );
      try {
        const message = await new Promise<unknown>((resolve, reject) => {
          socket.once('message', (data) => resolve(JSON.parse(data.toString())));
          socket.once('error', reject);
        });
        expect(message).toMatchObject({ type: 'error', reason: 'unauthorized' });
        expect(canRefineMock).toHaveBeenCalledWith('user-1', fileTaskId);
        expect(issuePressaySpeechGrantMock).not.toHaveBeenCalled();
      } finally {
        socket.terminate();
      }
    } finally {
      await app.close();
    }
  });
  it('[speech.file-text-stays-on-issuing-instance] 文件全文只在签发实例内存：落到别的实例时可重试拒绝，不烧票也不落库', async () => {
    fileStatusMock.mockResolvedValue(succeeded());
    const app = await buildApp();
    await app.listen({ port: 0, host: '127.0.0.1' });
    try {
      const issued = (
        await app.inject({ method: 'POST', url: '/v1/speech/runs', headers, payload })
      ).json();
      const address = app.server.address();
      if (!address || typeof address === 'string') throw new Error('无监听地址');
      const firstReply = (): Promise<{ type: string; reason?: string; retryable?: boolean }> =>
        new Promise((resolve, reject) => {
          const socket = new WebSocket(
            `ws://127.0.0.1:${address.port}${issued.channelPath}?ticket=${issued.ticket}`,
          );
          socket.once('open', () =>
            socket.send(
              JSON.stringify({
                type: 'start',
                config: { outputLanguage: 'auto', spokenLanguages: [], vocabulary: [] },
              }),
            ),
          );
          socket.once('message', (data) => {
            socket.terminate();
            resolve(JSON.parse(data.toString()));
          });
          socket.once('error', reject);
        });
      // The simulated connection is transferred to another instance: The process state within the issuing instance is not visible, while the shared exchange records remain unchanged.
      __resetSpeechRunStateForTests();

      expect(await firstReply()).toMatchObject({
        type: 'error',
        reason: 'upstream_unavailable',
        retryable: true,
      });
      expect(await ticketLedger.isRedeemable(issued.ticket)).toBe(true);
    } finally {
      await app.close();
    }
  });
  it('票据已兑换后仍重查文件任务，HTTP 撤销阻止指令终稿', async () => {
    fileStatusMock.mockResolvedValue(succeeded());
    const app = await buildApp();
    await app.listen({ port: 0, host: '127.0.0.1' });
    try {
      const response = await app.inject({
        method: 'POST',
        url: '/v1/speech/runs',
        headers,
        payload,
      });

      expect(response.statusCode).toBe(200);
      const issued = response.json();
      const address = app.server.address();
      if (!address || typeof address === 'string') throw new Error('无监听地址');
      const socket = new WebSocket(
        `ws://127.0.0.1:${address.port}${issued.channelPath}?ticket=${issued.ticket}`,
      );
      const messages: { type: string }[] = [];
      try {
        await new Promise<void>((resolve, reject) => {
          socket.once('error', reject);
          socket.once('close', () => resolve());
          socket.once('open', () =>
            socket.send(
              JSON.stringify({
                type: 'start',
                config: {
                  mode: 'command',
                  outputLanguage: 'auto',
                  spokenLanguages: [],
                  vocabulary: [],
                },
              }),
            ),
          );
          socket.on('message', (data) => {
            const message = JSON.parse(data.toString()) as { type: string };
            messages.push(message);
            if (message.type === 'transcript') {
              canRefineMock.mockResolvedValue(false);
              socket.send(JSON.stringify({ type: 'stop' }));
            }
          });
        });
        expect(messages.map((message) => message.type)).toContain('transcript');
        expect(messages.map((message) => message.type)).not.toContain('refined');
        expect(canRefineMock).toHaveBeenCalledTimes(2);
      } finally {
        socket.terminate();
      }
    } finally {
      await app.close();
    }
  });
  it('[speech.file-ticket-no-routing] 文件票据不接受混合预热或供应商选路', async () => {
    const app = await buildApp();
    try {
      for (const fields of [
        { warmHolder: 'app' },
        { supportedProviderIds: ['soniox'] },
        { avoidProviderId: 'soniox' },
      ]) {
        const response = await app.inject({
          method: 'POST',
          url: '/v1/speech/runs',
          headers,
          payload: { ...payload, ...fields },
        });
        expect(response.statusCode).toBe(400);
      }

      expect(fileStatusMock).not.toHaveBeenCalled();
      expect(issuePressaySpeechGrantMock).not.toHaveBeenCalled();
    } finally {
      await app.close();
    }
  });
  it.each(['ios', 'android'])('移动端 %s 可领取仅文字的文件票据', async (platform) => {
    fileStatusMock.mockResolvedValue(succeeded());
    const app = await buildApp();
    try {
      const response = await app.inject({
        method: 'POST',
        url: '/v1/speech/runs',
        headers: { 'x-df-client': `pressay-${platform}/1.1.0` },
        payload,
      });

      expect(response.statusCode).toBe(200);
      expect(response.json().providerGrant).toBeNull();
      expect(fileStatusMock).toHaveBeenCalledExactlyOnceWith('user-1', fileTaskId);
      expect(issuePressaySpeechGrantMock).not.toHaveBeenCalled();
    } finally {
      await app.close();
    }
  });
  it('文件票据身份不会命中同 requestId 的实时预热', async () => {
    fileStatusMock.mockResolvedValue(succeeded());
    const app = await buildApp();
    try {
      const realtime = await issueTicket(app, payload.requestId);
      const file = await app.inject({ method: 'POST', url: '/v1/speech/runs', headers, payload });

      expect(file.statusCode).toBe(200);
      expect(file.json().ticket).not.toBe(realtime.ticket);
      expect(file.json().providerGrant).toBeNull();
      expect(issuePressaySpeechGrantMock).toHaveBeenCalledOnce();
    } finally {
      await app.close();
    }
  });
  it.each(['running', 'acknowledged', 'abandoned'])('拒绝 %s 任务', async (status) => {
    fileStatusMock.mockResolvedValue({
      ok: true,
      body: { ...succeeded().body, status, result: undefined },
    });
    const app = await buildApp();
    try {
      const response = await app.inject({
        method: 'POST',
        url: '/v1/speech/runs',
        headers,
        payload,
      });

      expect(response.statusCode).toBe(409);
      expect(issuePressaySpeechGrantMock).not.toHaveBeenCalled();
    } finally {
      await app.close();
    }
  });
});

it('[speech.prepared-grant-rechecks-quota] 服务端保留凭据，正式开始重查额度并且只领取一次', async () => {
  const app = await buildApp();
  try {
    policyMock.mockResolvedValue({ source: 'free' });
    quotaForVoiceMock.mockResolvedValue({ noticeLevel: 'none' });
    const headers = {
      'X-DF-Client': 'pressay-macos/1.1.0',
      'X-DF-Client-Capabilities': 'quota-backup',
    };
    const prepare = () =>
      app.inject({
        method: 'POST',
        url: '/v1/speech/runs/prepare-grant',
        headers,
        payload: { supportedProviderIds: ['soniox'] },
      });
    const request = (requestId: string) =>
      app.inject({
        method: 'POST',
        url: '/v1/speech/runs',
        headers,
        payload: { requestId },
      });
    const [first, second] = await Promise.all([prepare(), prepare()]);

    expect(first.statusCode).toBe(200);
    expect(first.json()).toEqual({ expiresAt: '2099-01-01T00:00:00.000Z' });
    expect(second.json()).toEqual(first.json());
    expect(issuePressaySpeechGrantMock).toHaveBeenCalledTimes(1);

    quotaForVoiceMock.mockResolvedValueOnce({ noticeLevel: 'exhausted' });
    const exhausted = await request('quota-exhausted-now');

    expect(exhausted.statusCode).toBe(429);
    expect(exhausted.json()).toMatchObject({ code: 'quota_exhausted' });
    expect(issuePressaySpeechGrantMock).toHaveBeenCalledTimes(1);

    const available = await request('available-again');

    expect(available.statusCode).toBe(200);
    expect(available.json()).toMatchObject({ providerGrant: { provider: 'soniox' } });
    expect(issuePressaySpeechGrantMock).toHaveBeenCalledTimes(1);
    expect((await request('next-run')).statusCode).toBe(200);
    expect(issuePressaySpeechGrantMock).toHaveBeenCalledTimes(2);
  } finally {
    await app.close();
  }
});

it('[speech.shared-pool-prepare-compatibility] 旧待命客户端不会为共享池供应商单独签发', async () => {
  const app = await buildApp();
  sharedGrantConfigMock.mockReturnValue({ provider: 'soniox' });
  try {
    policyMock.mockResolvedValue({ source: 'free' });
    quotaForVoiceMock.mockResolvedValue({ noticeLevel: 'none' });
    const headers = {
      'X-DF-Client': 'pressay-macos/1.1.0',
      'X-DF-Client-Capabilities': 'quota-backup',
    };
    requireSessionMock.mockImplementation(
      async (request: {
        headers: Record<string, string>;
        authUser?: unknown;
        authToken?: string;
      }) => {
        const id = request.headers['x-test-account']!;
        request.authUser = userWithId(id);
        request.authToken = `token:${id}`;
      },
    );
    for (let start = 0; start < 1000; start += 100) {
      const responses = await Promise.all(
        Array.from({ length: 100 }, (_, i) =>
          app.inject({
            method: 'POST',
            url: '/v1/speech/runs/prepare-grant',
            headers: { ...headers, 'x-test-account': `idle-${start + i}` },
            payload: { supportedProviderIds: ['soniox'] },
          }),
        ),
      );
      expect(
        responses.every((result) => result.statusCode === 200 && result.json().expiresAt === null),
      ).toBe(true);
    }

    expect(issuePressaySpeechGrantMock).not.toHaveBeenCalled();
  } finally {
    sharedGrantConfigMock.mockReturnValue(null);
    await app.close();
  }
});

it('[speech.shared-pool-claims-after-admission] 共享池在额度与选路之后领取且不等待在线签发', async () => {
  const app = await buildApp();
  sharedGrantConfigMock.mockReturnValue({ provider: 'soniox' });
  const grant = {
    version: 1,
    provider: 'soniox',
    model: 'stt-rt-v5',
    region: 'us',
    credentialSecret: 'test-pooled-grant-credential',
    websocketUrl: 'wss://example.test/asr',
    expiresAt: '2099-01-01T00:00:00.000Z',
    maxSessionSeconds: 600,
  };
  takeSharedGrantMock
    .mockResolvedValueOnce({ grant, reference: 'test-pool-reference' })
    .mockResolvedValue(null);
  try {
    policyMock.mockResolvedValue({ source: 'free' });
    quotaForVoiceMock.mockResolvedValue({ noticeLevel: 'none' });
    quotaForVoiceMock.mockResolvedValueOnce({ noticeLevel: 'exhausted' });
    const headers = {
      'X-DF-Client': 'pressay-macos/1.1.0',
      'X-DF-Client-Capabilities': 'quota-backup',
    };
    const create = (requestId: string, avoidProviderId?: string) =>
      app.inject({
        method: 'POST',
        url: '/v1/speech/runs',
        headers,
        payload: { requestId, ...(avoidProviderId ? { avoidProviderId } : {}) },
      });

    expect((await create('pool-quota-exhausted')).statusCode).toBe(429);
    expect(takeSharedGrantMock).not.toHaveBeenCalled();

    const created = await create('pool-hit');

    expect(created.statusCode).toBe(200);
    expect(created.json()).toMatchObject({ providerGrant: grant });
    expect((await create('pool-hit')).json()).toEqual(created.json());
    expect(takeSharedGrantMock).toHaveBeenCalledOnce();
    expect(issuePressaySpeechGrantMock).not.toHaveBeenCalled();
    expect((await create('pool-miss')).statusCode).toBe(200);
    expect(takeSharedGrantMock).toHaveBeenCalledTimes(2);
    expect((await create('pool-avoid', 'soniox')).statusCode).toBe(200);
    expect(takeSharedGrantMock).toHaveBeenCalledTimes(2);
    expect(issuePressaySpeechGrantMock).toHaveBeenCalledTimes(2);
  } finally {
    sharedGrantConfigMock.mockReturnValue(null);
    takeSharedGrantMock.mockReset();
    await app.close();
  }
});

it('[speech.realtime-quota-selects-backup] 用尽时返回额度错误并跳过实时供应商，文件整理仍可领票', async () => {
  const app = await buildApp();
  try {
    policyMock.mockResolvedValue({ source: 'free' });
    quotaForVoiceMock.mockResolvedValue({ noticeLevel: 'exhausted' });
    const headers = {
      'X-DF-Client': 'pressay-macos/1.1.0',
      'X-DF-Client-Capabilities': 'quota-backup',
    };
    const request = (payload: object) =>
      app.inject({ method: 'POST', url: '/v1/speech/runs', headers, payload });
    const result = await request({ requestId: 'free-exhausted' });

    expect(result.statusCode).toBe(429);
    expect(result.json()).toMatchObject({ code: 'quota_exhausted' });
    expect((await request({ requestId: 'free-exhausted' })).json()).toEqual(result.json());
    for (let task = 1; task < 9; task++) {
      expect((await request({ requestId: `free-exhausted-${task}` })).statusCode).toBe(429);
    }

    expect(issuePressaySpeechGrantMock).not.toHaveBeenCalled();
    fileStatusMock.mockResolvedValue({
      ok: true,
      body: { provider: 'elevenlabs', status: 'succeeded', durationMs: 1200 },
    });
    const file = await request({
      requestId: 'file-after-quota',
      fileTaskId: '11111111-1111-4111-8111-111111111111',
      fileTranscript: '备用转录',
    });

    expect(file.statusCode).toBe(200);
    expect(file.json()).toMatchObject({ providerGrant: null });
    expect(issuePressaySpeechGrantMock).not.toHaveBeenCalled();
    speechFilesEnabledMock.mockReturnValueOnce(false);
    const disabled = await request({ requestId: 'free-files-disabled' });

    expect(disabled.statusCode).toBe(200);
    expect(disabled.json()).not.toHaveProperty('processing');
    expect(disabled.json().providerGrant).not.toBeNull();
  } finally {
    await app.close();
  }
});

it('[speech.realtime-quota-continuation] 任务接续沿用原选路，拒绝跨会话和分叉换票', async () => {
  const app = await buildApp();
  try {
    policyMock.mockResolvedValue({ source: 'free' });
    quotaForVoiceMock.mockResolvedValue({ noticeLevel: 'none' });
    const request = (payload: object) =>
      app.inject({
        method: 'POST',
        url: '/v1/speech/runs',
        headers: {
          'X-DF-Client': 'pressay-macos/1.1.0',
          'X-DF-Client-Capabilities': 'quota-backup',
        },
        payload,
      });
    const initial = await request({ requestId: 'under-quota' });

    expect(initial.statusCode).toBe(200);
    expect(initial.json()).toMatchObject({ providerGrant: { provider: 'soniox' } });
    const continuationTicket = initial.json().ticket as string;
    quotaForVoiceMock.mockResolvedValue({ noticeLevel: 'exhausted' });
    currentUser = userWithId('unrelated-user');

    expect((await request({ requestId: 'cross-account', continuationTicket })).statusCode).toBe(
      403,
    );
    currentUser = userWithId('user-1');
    const result = await request({ requestId: 'continued', continuationTicket });

    expect(result.statusCode).toBe(200);
    expect(result.json().providerGrant).not.toBeNull();
    // The same ticket is only signed once: If you replace the requestId, you will still get the same ticket, without creating a second copy of the credential.
    const forked = await request({ requestId: 'parallel-continuation', continuationTicket });

    expect(forked.statusCode).toBe(200);
    expect(forked.json()).toEqual(result.json());
    expect(issuePressaySpeechGrantMock).toHaveBeenCalledTimes(2);
  } finally {
    await app.close();
  }
});

it('[speech.continuation-lost-response-replays] 接续响应丢失后换 requestId 重试拿回同一张票；票据兑换后再接续才拒绝且不白签凭据', async () => {
  const app = await buildApp();
  await app.listen({ port: 0, host: '127.0.0.1' });
  try {
    policyMock.mockResolvedValue({ source: 'free' });
    quotaForVoiceMock.mockResolvedValue({ noticeLevel: 'none' });
    const request = (payload: object) =>
      app.inject({
        method: 'POST',
        url: '/v1/speech/runs',
        headers: {
          'X-DF-Client': 'pressay-macos/1.1.0',
          'X-DF-Client-Capabilities': 'quota-backup',
        },
        payload,
      });
    const continuationTicket = (await request({ requestId: 'root' })).json().ticket as string;
    const recorded = await request({ requestId: 'continue-1', continuationTicket });

    expect(recorded.statusCode).toBe(200);
    // Simulated response loss: The client resends the same consecutive request with a new requestId.
    const retried = await request({ requestId: 'continue-1-retry', continuationTicket });

    expect(retried.statusCode).toBe(200);
    expect(retried.json()).toEqual(recorded.json());
    expect(issuePressaySpeechGrantMock).toHaveBeenCalledTimes(2);
    // Legacy clients that do not declare quota-backup (such as Desktop 1.3.1) will not undergo continued playback, and their behavior remains unchanged.
    const legacy = await app.inject({
      method: 'POST',
      url: '/v1/speech/runs',
      headers: { 'X-DF-Client': 'pressay-macos/1.3.1' },
      payload: { requestId: 'continue-1-retry', continuationTicket },
    });

    expect(legacy.statusCode).toBe(403);
    expect(issuePressaySpeechGrantMock).toHaveBeenCalledTimes(2);

    // Once a consecutive ticket is exchanged, another ticket of the same source will be considered a fork: rejected, and the provider credentials will not be used before the rejection.
    const issued = recorded.json() as { channelPath: string; ticket: string };
    const address = app.server.address();
    if (!address || typeof address === 'string') throw new Error('无监听地址');
    await new Promise<void>((resolve, reject) => {
      const socket = new WebSocket(
        `ws://127.0.0.1:${address.port}${issued.channelPath}?ticket=${encodeURIComponent(issued.ticket)}`,
      );
      socket.once('open', () => {
        socket.close();
        resolve();
      });
      socket.once('error', reject);
    });
    const forked = await request({ requestId: 'continue-1-fork', continuationTicket });

    expect(forked.statusCode).toBe(403);
    expect(issuePressaySpeechGrantMock).toHaveBeenCalledTimes(2);
  } finally {
    await app.close();
  }
});

it('分段能力取决于首张票据，关闭灰度后接续保留原能力', async () => {
  const app = await buildApp();
  try {
    policyMock.mockResolvedValue({ source: 'free' });
    quotaForVoiceMock.mockResolvedValue({ noticeLevel: 'none' });
    const headers = {
      'X-DF-Client': 'pressay-macos/1.1.0',
      'X-DF-Client-Capabilities': 'quota-backup',
    };
    const issue = async (requestId: string, advertised: boolean, continuationTicket?: string) => {
      const response = await app.inject({
        method: 'POST',
        url: '/v1/speech/runs',
        headers: { ...headers, ...(advertised ? { 'X-DF-Speech-Flow': 'segmented' } : {}) },
        payload: { requestId, ...(continuationTicket ? { continuationTicket } : {}) },
      });
      expect(response.statusCode).toBe(200);
      return response.json() as { ticket: string; flow?: 'segmented' };
    };
    const legacy = await issue('legacy-prompt-flow', false);

    expect(legacy).not.toHaveProperty('flow');
    expect(await issue('legacy-flow-continuation', true, legacy.ticket)).not.toHaveProperty('flow');

    const segmented = await issue('segmented-prompt-flow', true);

    expect(segmented.flow).toBe('segmented');

    expect((await issue('segmented-flow-continuation', true, segmented.ticket)).flow).toBe(
      'segmented',
    );
    expect((await issue('next-prompt-flow', true)).flow).toBe('segmented');
  } finally {
    vi.unstubAllEnvs();
    await app.close();
  }
});
