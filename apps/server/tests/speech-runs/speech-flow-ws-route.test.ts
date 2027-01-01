import { SPEECH_FLOW_PROVIDER_SESSION_MAX_MS, DEFAULT_MY_PREFERENCES } from '@pressay/contracts';
import websocket from '@fastify/websocket';
import Fastify from 'fastify';
import WebSocket from 'ws';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { __setSpeechRunTicketLedgerForTests } from '../../src/data-access/speech-run-ticket.repository.js';
import { createMemorySpeechRunTicketLedger, withLatency } from '../helpers/memory-stores.js';

// Routing scenarios do not require database creation: Ticket exchange records are replaced with in-process proxies that run the same contract as PostgreSQL.
const ticketLedger = createMemorySpeechRunTicketLedger();
__setSpeechRunTicketLedgerForTests(ticketLedger);

/**
 * WebSocket handshake critical path regression testing.
 *
 * A one-time ticket carries a verified user snapshot at the time of issuance, and the SpeechFlowSession hangs up in the same round of handshake;
 * The start sent by the client immediately after opening must be processed, and the user query cannot be processed again.
 */

const {
  issuePressaySpeechGrantMock,
  requireSessionMock,
  resolveCandidatesMock,
  sessionResolveMock,
} = vi.hoisted(() => ({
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
vi.mock('../../src/modules/speech-runs/quota.js', () => ({
  hasQuotaRemaining: vi.fn(async () => true),
}));
vi.mock('../../src/integrations/asr/client-grant.js', () => ({
  issuePressaySpeechGrant: issuePressaySpeechGrantMock,
}));
vi.mock('../../src/modules/speech/resolve.js', () => ({
  resolveSpeechProviderCandidates: resolveCandidatesMock,
}));

const { __resetSpeechRunStateForTests, registerSpeechFlowWebSocket, registerSpeechRunRoutes } =
  await import('../../src/modules/speech-runs/route.js');
const { __resetSpeechFlowShutdownForTests, drainSpeechFlowSessions } =
  await import('../../src/modules/speech-runs/speech-flow-session.js');

const user = {
  id: 'user-1',
  email: 'test@example.com',
  plan: 'free',
  preferences: { ...DEFAULT_MY_PREFERENCES, locale: 'zh-CN', speechProvider: 'soniox' },
  createdAt: '2026-07-22T00:00:00.000Z',
};

beforeEach(() => {
  __resetSpeechRunStateForTests();
  void ticketLedger.reset();
  findUserByIdMock.mockImplementation(async (id: string) => ({ ...user, id }));
  __resetSpeechFlowShutdownForTests();
  resolveCandidatesMock.mockResolvedValue(['soniox']);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('voice flow WebSocket 握手', () => {
  it('[speech.early-start-not-dropped] WebSocket open 后立即到达的 start 不会丢失', async () => {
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
        request.authUser = user;
        request.authToken = `token:${(request.authUser as { id: string }).id}`;
      },
    );
    // Production exchange records in PostgreSQL: Every step of the handshake is a real round trip, and start happens right within these await operations.
    const previousLedger = __setSpeechRunTicketLedgerForTests(withLatency(ticketLedger, 20));
    const app = Fastify({ logger: false });
    await app.register(websocket);
    registerSpeechRunRoutes(app);
    registerSpeechFlowWebSocket(app);
    await app.listen({ port: 0, host: '127.0.0.1' });

    try {
      const address = app.server.address();
      if (typeof address !== 'object' || address === null) throw new Error('无监听地址');

      const ticketResponse = await app.inject({
        method: 'POST',
        url: '/v1/speech/runs',
        payload: { requestId: 'ws-race-warm' },
      });

      expect(ticketResponse.statusCode).toBe(200);
      expect(resolveCandidatesMock).toHaveBeenCalledWith(
        expect.objectContaining({
          preferredProvider: 'soniox',
        }),
      );
      expect(issuePressaySpeechGrantMock).toHaveBeenCalledWith(
        expect.objectContaining({
          candidates: ['soniox'],
        }),
      );
      const { ticket, channelPath, expiresAt } = ticketResponse.json() as {
        ticket: string;
        channelPath: string;
        expiresAt: string;
      };

      expect(Date.parse(expiresAt) - Date.now()).toBeGreaterThan(590_000);
      expect(Date.parse(expiresAt) - Date.now()).toBeLessThanOrEqual(600_000);

      const socket = new WebSocket(
        `ws://127.0.0.1:${address.port}${channelPath}?ticket=${encodeURIComponent(ticket)}`,
      );
      const reply = await new Promise<{ type: string; reason?: string }>((resolve, reject) => {
        const timer = setTimeout(() => {
          socket.terminate();
          reject(new Error('start 被丢弃：3 秒内没有任何服务端响应'));
        }, 3_000);
        socket.on('open', () => {
          socket.send(
            JSON.stringify({
              type: 'start',
              config: {
                outputLanguage: 'auto',
                spokenLanguages: [],
                vocabulary: [],
              },
            }),
          );
        });
        socket.on('message', (raw) => {
          clearTimeout(timer);
          socket.close();
          resolve(JSON.parse(raw.toString()) as { type: string; reason?: string });
        });
        socket.on('error', (error) => {
          clearTimeout(timer);
          reject(error);
        });
      });

      expect(reply).toEqual({ type: 'ready' });
    } finally {
      await app.close();
      __setSpeechRunTicketLedgerForTests(previousLedger);
    }
  });

  it('[speech.ticket-redeems-on-any-instance] 票据自带握手所需信息：另一个实例（或重启后）也能兑换，且全体只兑换一次', async () => {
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
        request.authUser = user;
        request.authToken = `token:${(request.authUser as { id: string }).id}`;
      },
    );
    const issuer = Fastify({ logger: false });
    registerSpeechRunRoutes(issuer);
    const ticketResponse = await issuer.inject({
      method: 'POST',
      url: '/v1/speech/runs',
      payload: { requestId: 'cross-instance' },
    });
    await issuer.close();
    const { ticket, channelPath } = ticketResponse.json() as {
      ticket: string;
      channelPath: string;
    };

    expect(ticket).not.toContain(user.id);
    // The in-process state of the issued instance is completely lost (after changing containers or releasing and restarting), leaving only the shared redemption records.
    __resetSpeechRunStateForTests();

    const redeemer = Fastify({ logger: false });
    await redeemer.register(websocket);
    registerSpeechFlowWebSocket(redeemer);
    await redeemer.listen({ port: 0, host: '127.0.0.1' });
    try {
      const address = redeemer.server.address();
      if (typeof address !== 'object' || address === null) throw new Error('无监听地址');
      const url = `ws://127.0.0.1:${address.port}${channelPath}?ticket=${encodeURIComponent(ticket)}`;
      const firstReply = (socket: WebSocket): Promise<string> =>
        new Promise((resolve, reject) => {
          socket.on('open', () =>
            socket.send(
              JSON.stringify({
                type: 'start',
                config: { outputLanguage: 'auto', spokenLanguages: [], vocabulary: [] },
              }),
            ),
          );
          socket.on('message', (raw) => {
            const message = JSON.parse(String(raw)) as { type: string; reason?: string };
            socket.close();
            resolve(`${message.type}:${message.reason ?? ''}`);
          });
          socket.on('error', reject);
        });

      expect(await firstReply(new WebSocket(url))).toBe('ready:');
      expect(await firstReply(new WebSocket(url))).toBe('error:unauthorized');
    } finally {
      await redeemer.close();
    }
  });

  it('被篡改或拼错 run 的票据按无效票据拒绝', async () => {
    requireSessionMock.mockImplementation(
      async (request: { authUser?: unknown; authToken?: string }) => {
        request.authUser = user;
        request.authToken = `token:${(request.authUser as { id: string }).id}`;
      },
    );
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
    const app = Fastify({ logger: false });
    await app.register(websocket);
    registerSpeechRunRoutes(app);
    registerSpeechFlowWebSocket(app);
    await app.listen({ port: 0, host: '127.0.0.1' });
    try {
      const address = app.server.address();
      if (typeof address !== 'object' || address === null) throw new Error('无监听地址');
      const issued = (
        await app.inject({
          method: 'POST',
          url: '/v1/speech/runs',
          payload: { requestId: 'tamper' },
        })
      ).json() as { ticket: string; channelPath: string };
      const tampered = `${issued.ticket.slice(0, -2)}${issued.ticket.endsWith('AA') ? 'BB' : 'AA'}`;
      const reason = (url: string): Promise<string> =>
        new Promise((resolve, reject) => {
          const socket = new WebSocket(url);
          socket.on('message', (raw) =>
            resolve((JSON.parse(String(raw)) as { reason: string }).reason),
          );
          socket.on('error', reject);
        });
      const base = `ws://127.0.0.1:${address.port}`;

      expect(
        await reason(`${base}${issued.channelPath}?ticket=${encodeURIComponent(tampered)}`),
      ).toBe('unauthorized');
      expect(
        await reason(
          `${base}/ws/speech/runs/00000000-0000-4000-8000-000000000000?ticket=${encodeURIComponent(issued.ticket)}`,
        ),
      ).toBe('unauthorized');
      // Two rejections before redemption: the original ticket is still redeemable.
      expect(await ticketLedger.isRedeemable(issued.ticket)).toBe(true);
    } finally {
      await app.close();
    }
  });

  it('[speech.shutdown-rejects-new-handshake] 关停排空期间的新握手以可重试 upstream_unavailable 拒绝，票据不被烧掉', async () => {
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
        request.authUser = user;
        request.authToken = `token:${(request.authUser as { id: string }).id}`;
      },
    );
    const app = Fastify({ logger: false });
    await app.register(websocket);
    registerSpeechRunRoutes(app);
    registerSpeechFlowWebSocket(app);
    await app.listen({ port: 0, host: '127.0.0.1' });
    try {
      const address = app.server.address();
      if (typeof address !== 'object' || address === null) throw new Error('无监听地址');
      const ticketResponse = await app.inject({
        method: 'POST',
        url: '/v1/speech/runs',
        payload: { requestId: 'ws-drain' },
      });
      const { ticket, channelPath } = ticketResponse.json() as {
        ticket: string;
        channelPath: string;
      };
      const url = `ws://127.0.0.1:${address.port}${channelPath}?ticket=${encodeURIComponent(ticket)}`;
      const observe = (socket: WebSocket, onOpen?: () => void): Promise<string[]> =>
        new Promise<string[]>((resolve, reject) => {
          const events: string[] = [];
          socket.on('open', () => onOpen?.());
          socket.on('message', (raw) => {
            const message = JSON.parse(String(raw)) as {
              type: string;
              reason?: string;
              retryable?: boolean;
            };
            events.push(
              `message:${message.type}:${message.reason ?? ''}:${String(message.retryable ?? '')}`,
            );
            if (message.type === 'ready') socket.close();
          });
          socket.on('close', (code) => {
            events.push(`close:${code}`);
            resolve(events);
          });
          socket.on('error', reject);
        });

      // Emptying is immediately completed when there are no active sessions, but the emptying marker has been set: subsequent handshakes must be rejected.
      await drainSpeechFlowSessions(10);

      expect(await observe(new WebSocket(url))).toEqual([
        'message:error:upstream_unavailable:true',
        'close:1000',
      ]);

      // Rejection occurs before redemption: The same ticket can still be redeemed for a session after the emptying is completed.
      __resetSpeechFlowShutdownForTests();
      const start = JSON.stringify({
        type: 'start',
        config: { outputLanguage: 'auto', spokenLanguages: [], vocabulary: [] },
      });
      const second = new WebSocket(url);

      expect((await observe(second, () => second.send(start)))[0]).toBe('message:ready::');
    } finally {
      await app.close();
    }
  });

  it('[speech.handshake-rejection-flushed] 无效票据的握手拒绝先下发 error 再关闭，客户端总能观察到 unauthorized', async () => {
    const app = Fastify({ logger: false });
    await app.register(websocket);
    registerSpeechFlowWebSocket(app);
    await app.listen({ port: 0, host: '127.0.0.1' });
    try {
      const address = app.server.address();
      if (typeof address !== 'object' || address === null) throw new Error('无监听地址');
      const socket = new WebSocket(
        `ws://127.0.0.1:${address.port}/ws/speech/runs/run-missing?ticket=bogus`,
      );
      const events: string[] = [];
      await new Promise<void>((resolve, reject) => {
        socket.on('message', (raw) => {
          events.push(`message:${(JSON.parse(String(raw)) as { reason: string }).reason}`);
        });
        socket.on('close', (code) => {
          events.push(`close:${code}`);
          resolve();
        });
        socket.on('error', reject);
      });

      expect(events).toEqual(['message:unauthorized', 'close:1000']);
    } finally {
      await app.close();
    }
  });

  it('[speech.avoid-provider-forwarded] 把客户端冷却的供应商作为 avoidProviderId 传给服务端选择器', async () => {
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
        request.authUser = user;
        request.authToken = `token:${(request.authUser as { id: string }).id}`;
      },
    );
    const app = Fastify({ logger: false });
    registerSpeechRunRoutes(app);

    const response = await app.inject({
      method: 'POST',
      url: '/v1/speech/runs',
      payload: { requestId: 'avoid-warm', avoidProviderId: 'soniox' },
    });

    expect(response.statusCode).toBe(200);
    expect(resolveCandidatesMock).toHaveBeenCalledWith(
      expect.objectContaining({
        preferredProvider: 'soniox',
        avoidProviderId: 'soniox',
      }),
    );
    await app.close();
  });

  it('[speech.run-creation-skips-session-budget] 预热换票不消耗 1a burst of 12 的真实 voice session 创建预算', async () => {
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
    // The unredeemed limit per account is another rule; what needs to be proven here is that "creating a non-real-time session budget" is necessary.
    // So, each time a new account is created, this case is restricted to the session budget only.
    let index = 0;
    requireSessionMock.mockImplementation(
      async (request: { authUser?: unknown; authToken?: string }) => {
        request.authUser = { ...user, id: `budget-user-${index}` };
        request.authToken = `token:${(request.authUser as { id: string }).id}`;
      },
    );
    const app = Fastify({ logger: false });
    registerSpeechRunRoutes(app);

    const responses: number[] = [];
    for (index = 0; index < 121; index += 1) {
      const response = await app.inject({
        method: 'POST',
        url: '/v1/speech/runs',
        payload: { requestId: `budget-${index}` },
      });
      responses.push(response.statusCode);
    }

    expect(responses.every((status) => status === 200)).toBe(true);
    await app.close();
  });

  it('[speech.live-grants-capped-per-account] 仍可能产生成本的凭据逐账户封顶，签发即成本不能被无限制堆积', async () => {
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
        request.authUser = user;
        request.authToken = `token:${(request.authUser as { id: string }).id}`;
      },
    );
    const app = Fastify({ logger: false });
    registerSpeechRunRoutes(app);

    // Each one is a voucher issued to the provider, but there is still no settlement basis on Pressay's side.
    // Counting with increment: Mock accumulates between cases in the same file, and the absolute value includes cases from other cases.
    const grantsBefore = issuePressaySpeechGrantMock.mock.calls.length;
    for (let attempt = 0; attempt < 9; attempt += 1) {
      const response = await app.inject({
        method: 'POST',
        url: '/v1/speech/runs',
        payload: { requestId: `outstanding-${attempt}` },
      });
      if (attempt < 8) {
        expect(response.statusCode).toBe(200);
      } else {
        expect(response.statusCode).toBe(429);
        expect(response.json().code).toBe('rate_limited');
      }
    }

    expect(
      issuePressaySpeechGrantMock.mock.calls.length - grantsBefore,
      '被拒的第 9 次仍然向供应商签发了凭据',
    ).toBe(8);

    // No impact on switching accounts: The limit is per account, not shared across accounts.
    requireSessionMock.mockImplementation(
      async (request: { authUser?: unknown; authToken?: string }) => {
        request.authUser = { ...user, id: 'another-account' };
        request.authToken = `token:${(request.authUser as { id: string }).id}`;
      },
    );
    const other = await app.inject({
      method: 'POST',
      url: '/v1/speech/runs',
      payload: { requestId: 'outstanding-other' },
    });

    expect(other.statusCode).toBe(200);
    await app.close();
  });

  it('[speech.reusable-credential-holds-slot-until-expiry] 供应商不强制单次的凭据，兑换不释放名额', async () => {
    // The Bailian Short-term key only supports expire_in_seconds: After our tickets are exchanged, the provider credentials will be lost.
    // It can still be repeatedly connected within TTL. The release of exchange will completely remove the upper limit on the number of credentials held at the same time.
    // One redemption allows for another signature, but the upper limit of 8 is virtually meaningless.
    issuePressaySpeechGrantMock.mockResolvedValue({
      version: 1,
      provider: 'bailian',
      model: 'qwen-audio-3.0-asr-flash-streaming',
      region: 'cn',
      credentialSecret: 'b'.repeat(32),
      websocketUrl: 'wss://dashscope.aliyuncs.com/api-ws/v1/inference',
      expiresAt: '2099-01-01T00:00:00.000Z',
      maxSessionSeconds: SPEECH_FLOW_PROVIDER_SESSION_MAX_MS / 1_000,
    });
    requireSessionMock.mockImplementation(
      async (request: { authUser?: unknown; authToken?: string }) => {
        request.authUser = { ...user, id: 'reusable-credential-user' };
        request.authToken = 'token:reusable-credential-user';
      },
    );
    const app = Fastify({ logger: false });
    await app.register(websocket);
    registerSpeechRunRoutes(app);
    registerSpeechFlowWebSocket(app);
    await app.listen({ port: 0, host: '127.0.0.1' });
    try {
      const address = app.server.address();
      if (typeof address !== 'object' || address === null) throw new Error('无监听地址');
      const grantsBefore = issuePressaySpeechGrantMock.mock.calls.length;

      // Sign 8 cards and actually redeem each of them.
      for (let attempt = 0; attempt < 8; attempt += 1) {
        const issued = await app.inject({
          method: 'POST',
          url: '/v1/speech/runs',
          payload: { requestId: `reusable-${attempt}` },
        });
        expect(issued.statusCode).toBe(200);
        const { ticket, channelPath } = issued.json() as { ticket: string; channelPath: string };
        const socket = new WebSocket(
          `ws://127.0.0.1:${address.port}${channelPath}?ticket=${encodeURIComponent(ticket)}`,
        );
        await new Promise<void>((resolve, reject) => {
          socket.on('open', () => socket.close());
          socket.on('close', () => resolve());
          socket.on('error', reject);
        });
      }

      // All 8 tickets have been exchanged, but 8 copies of the Hundred Refinement Certificates are still valid.
      const ninth = await app.inject({
        method: 'POST',
        url: '/v1/speech/runs',
        payload: { requestId: 'reusable-ninth' },
      });

      expect(ninth.statusCode, '兑换释放了名额，凭据数因此没有上界').toBe(429);
      expect(ninth.json()).toMatchObject({ code: 'rate_limited' });
      expect(
        issuePressaySpeechGrantMock.mock.calls.length - grantsBefore,
        '被拒的第 9 次仍然向供应商签发了凭据',
      ).toBe(8);
    } finally {
      await app.close();
    }
  });

  it('供应商强制单次的凭据兑换即作废，名额随兑换释放', async () => {
    // Paired with the previous one: Soniox has been set to single_use. After the exchange, that credential can no longer be used on the provider side.
    // Continuing to occupy quotas is a form of arbitrary punishment for normal users. Whether quotas are released or not depends solely on whether the credentials can generate costs.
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
        request.authUser = { ...user, id: 'single-use-credential-user' };
        request.authToken = 'token:single-use-credential-user';
      },
    );
    const app = Fastify({ logger: false });
    await app.register(websocket);
    registerSpeechRunRoutes(app);
    registerSpeechFlowWebSocket(app);
    await app.listen({ port: 0, host: '127.0.0.1' });
    try {
      const address = app.server.address();
      if (typeof address !== 'object' || address === null) throw new Error('无监听地址');
      for (let attempt = 0; attempt < 8; attempt += 1) {
        const issued = await app.inject({
          method: 'POST',
          url: '/v1/speech/runs',
          payload: { requestId: `single-use-${attempt}` },
        });
        expect(issued.statusCode).toBe(200);
        const { ticket, channelPath } = issued.json() as { ticket: string; channelPath: string };
        const socket = new WebSocket(
          `ws://127.0.0.1:${address.port}${channelPath}?ticket=${encodeURIComponent(ticket)}`,
        );
        await new Promise<void>((resolve, reject) => {
          socket.on('open', () => socket.close());
          socket.on('close', () => resolve());
          socket.on('error', reject);
        });
      }
      const ninth = await app.inject({
        method: 'POST',
        url: '/v1/speech/runs',
        payload: { requestId: 'single-use-ninth' },
      });

      expect(ninth.statusCode, '单次凭据兑换后仍占着名额').toBe(200);
    } finally {
      await app.close();
    }
  });

  it('[speech.session-rate-limit-boundary] 真正兑换通道时前 120 次成功，第 121 次收到 upstream_unavailable', async () => {
    let redeemUserId = 'redeem-user-0';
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
        request.authUser = { ...user, id: redeemUserId };
        request.authToken = `token:${(request.authUser as { id: string }).id}`;
      },
    );
    const app = Fastify({ logger: false });
    await app.register(websocket);
    registerSpeechRunRoutes(app);
    registerSpeechFlowWebSocket(app);
    await app.listen({ port: 0, host: '127.0.0.1' });
    try {
      const address = app.server.address();
      if (typeof address !== 'object' || address === null) throw new Error('无监听地址');

      const redeem = async (index: number, expectMessage: boolean): Promise<unknown> => {
        // The global budget is 1a burst of 12, while the per-account budget is a burst of 12: You need to switch accounts to reach the global boundary.
        // Otherwise, it will be blocked for each account—this is the shape of the fix where "one account cannot block everyone".
        redeemUserId = `redeem-user-${index}`;
        const issued = await app.inject({
          method: 'POST',
          url: '/v1/speech/runs',
          payload: { requestId: `redeem-budget-${index}` },
        });
        expect(issued.statusCode).toBe(200);
        const { ticket, channelPath } = issued.json() as { ticket: string; channelPath: string };
        const socket = new WebSocket(
          `ws://127.0.0.1:${address.port}${channelPath}?ticket=${encodeURIComponent(ticket)}`,
        );
        return new Promise((resolve, reject) => {
          let message: unknown;
          socket.on('open', () => {
            if (!expectMessage) socket.close();
          });
          socket.on('message', (raw) => {
            message = JSON.parse(String(raw));
          });
          socket.on('close', () => resolve(message));
          socket.on('error', reject);
        });
      };

      for (let index = 0; index < 120; index += 1) {
        expect(await redeem(index, false)).toBeUndefined();
      }

      expect(await redeem(120, true)).toMatchObject({
        type: 'error',
        reason: 'upstream_unavailable',
        retryable: true,
      });
    } finally {
      await app.close();
    }
  }, 30_000);

  it('[speech.rate-limited-handshake-preserves-ticket] 被限流的握手不烧掉票据，用户重试无须重新签发供应商凭据', async () => {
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
        request.authUser = { ...user, id: 'ticket-preserve-user' };
        request.authToken = `token:${(request.authUser as { id: string }).id}`;
      },
    );
    const app = Fastify({ logger: false });
    await app.register(websocket);
    registerSpeechRunRoutes(app);
    registerSpeechFlowWebSocket(app);
    await app.listen({ port: 0, host: '127.0.0.1' });
    try {
      const address = app.server.address();
      if (typeof address !== 'object' || address === null) throw new Error('无监听地址');

      const create = async (requestId: string) => {
        const issued = await app.inject({
          method: 'POST',
          url: '/v1/speech/runs',
          payload: { requestId },
        });
        expect(issued.statusCode).toBe(200);
        return issued.json() as { ticket: string; channelPath: string };
      };
      const handshake = (run: { ticket: string; channelPath: string }): Promise<unknown> => {
        const socket = new WebSocket(
          `ws://127.0.0.1:${address.port}${run.channelPath}?ticket=${encodeURIComponent(run.ticket)}`,
        );
        return new Promise((resolve, reject) => {
          let message: unknown;
          socket.on('open', () => socket.close());
          socket.on('message', (raw) => {
            message = JSON.parse(String(raw));
          });
          socket.on('close', () => resolve(message));
          socket.on('error', reject);
        });
      };

      // Fill the account's 12 immediate starts. The unredeemed limit is 8, so create in batches and redeem one by one.
      let redeemed = 0;
      for (let batch = 0; redeemed < 12; batch += 1) {
        const size = Math.min(8, 12 - redeemed);
        const runs = [];
        for (let index = 0; index < size; index += 1) {
          runs.push(await create(`preserve-${batch}-${index}`));
        }
        for (const run of runs) {
          expect(await handshake(run)).toBeUndefined();
          redeemed += 1;
        }
      }

      // Handshake when the budget is exhausted: It must be rejected, but the ticket must not be casually voided.
      const warmed = await create('preserve-final');

      expect(await handshake(warmed)).toMatchObject({
        type: 'error',
        reason: 'upstream_unavailable',
        retryable: true,
      });

      // Evidence that the ticket is still active: The same requestId is replayed for the same warm-up, and the provider credentials were not forced to re-sign.
      const grantsBefore = issuePressaySpeechGrantMock.mock.calls.length;
      const replayed = await create('preserve-final');

      expect(replayed.ticket, '被限流的握手烧掉了用户已经预热好的票据').toBe(warmed.ticket);
      expect(issuePressaySpeechGrantMock.mock.calls.length).toBe(grantsBefore);
    } finally {
      await app.close();
    }
  }, 30_000);

  it('[speech.invalid-ticket-does-not-consume-session-budget] 无效票据不消耗实时会话创建预算', async () => {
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
        request.authUser = user;
        request.authToken = `token:${(request.authUser as { id: string }).id}`;
      },
    );
    const app = Fastify({ logger: false });
    await app.register(websocket);
    registerSpeechRunRoutes(app);
    registerSpeechFlowWebSocket(app);
    await app.listen({ port: 0, host: '127.0.0.1' });
    try {
      const address = app.server.address();
      if (typeof address !== 'object' || address === null) throw new Error('无监听地址');
      const exchange = (url: string, start = false): Promise<unknown> => {
        const socket = new WebSocket(url);
        return new Promise((resolve, reject) => {
          let message: unknown;
          socket.on('open', () => {
            if (start) {
              socket.send(
                JSON.stringify({
                  type: 'start',
                  config: {
                    outputLanguage: 'auto',
                    spokenLanguages: [],
                    vocabulary: [],
                  },
                }),
              );
            }
          });
          socket.on('message', (raw) => {
            message = JSON.parse(String(raw));
            socket.close();
          });
          socket.on('close', () => resolve(message));
          socket.on('error', reject);
        });
      };

      const invalidUrl = `ws://127.0.0.1:${address.port}/ws/speech/runs/missing?ticket=bogus`;
      const invalid = await Promise.all(Array.from({ length: 120 }, () => exchange(invalidUrl)));

      expect(
        invalid.every(
          (message) => (message as { reason?: string } | undefined)?.reason === 'unauthorized',
        ),
      ).toBe(true);

      const issued = await app.inject({
        method: 'POST',
        url: '/v1/speech/runs',
        payload: { requestId: 'valid-after-invalid-tickets' },
      });
      const { ticket, channelPath } = issued.json() as { ticket: string; channelPath: string };
      const ready = await exchange(
        `ws://127.0.0.1:${address.port}${channelPath}?ticket=${encodeURIComponent(ticket)}`,
        true,
      );

      expect(ready).toEqual({ type: 'ready' });
    } finally {
      await app.close();
    }
  }, 30_000);

  it.each([
    [
      '查票',
      () =>
        vi
          .spyOn(ticketLedger, 'isRedeemable')
          .mockRejectedValueOnce(new Error('connection terminated')),
    ],
    [
      '会话校验',
      () => sessionResolveMock.mockRejectedValueOnce(new Error('connection terminated')),
    ],
    [
      '兑换',
      () =>
        vi.spyOn(ticketLedger, 'redeem').mockRejectedValueOnce(new Error('connection terminated')),
    ],
    ['取账户', () => findUserByIdMock.mockRejectedValueOnce(new Error('connection terminated'))],
  ] as const)(
    '[speech.handshake-store-failure-retryable] %s查库失败时握手以可重试 upstream_unavailable 拒绝，不报鉴权失败',
    async (_step, breakStep) => {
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
          request.authUser = user;
          request.authToken = `token:${(request.authUser as { id: string }).id}`;
        },
      );
      const app = Fastify({ logger: false });
      await app.register(websocket);
      registerSpeechRunRoutes(app);
      registerSpeechFlowWebSocket(app);
      await app.listen({ port: 0, host: '127.0.0.1' });
      try {
        const address = app.server.address();
        if (typeof address !== 'object' || address === null) throw new Error('无监听地址');
        const { ticket, channelPath } = (
          await app.inject({
            method: 'POST',
            url: '/v1/speech/runs',
            payload: { requestId: 'store-blip' },
          })
        ).json() as { ticket: string; channelPath: string };
        breakStep();
        const reply = await new Promise<{ reason?: string; retryable?: boolean }>(
          (resolve, reject) => {
            const socket = new WebSocket(
              `ws://127.0.0.1:${address.port}${channelPath}?ticket=${encodeURIComponent(ticket)}`,
            );
            socket.on('message', (raw) =>
              resolve(JSON.parse(String(raw)) as { reason?: string; retryable?: boolean }),
            );
            socket.on('error', reject);
          },
        );

        expect(reply).toMatchObject({ reason: 'upstream_unavailable', retryable: true });
      } finally {
        await app.close();
      }
    },
  );

  it('[speech.used-or-revoked-ticket-does-not-consume-session-budget] 已兑换或签发会话已失效的票据在限流前拒绝，不耗受害账户的握手额度', async () => {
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
        request.authUser = user;
        request.authToken = `token:${(request.authUser as { id: string }).id}`;
      },
    );
    const app = Fastify({ logger: false });
    await app.register(websocket);
    registerSpeechRunRoutes(app);
    registerSpeechFlowWebSocket(app);
    await app.listen({ port: 0, host: '127.0.0.1' });
    try {
      const address = app.server.address();
      if (typeof address !== 'object' || address === null) throw new Error('无监听地址');
      const issue = async (requestId: string): Promise<string> => {
        const { ticket, channelPath } = (
          await app.inject({ method: 'POST', url: '/v1/speech/runs', payload: { requestId } })
        ).json() as { ticket: string; channelPath: string };
        return `ws://127.0.0.1:${address.port}${channelPath}?ticket=${encodeURIComponent(ticket)}`;
      };
      const reply = (url: string): Promise<string> =>
        new Promise((resolve, reject) => {
          const socket = new WebSocket(url);
          socket.on('open', () =>
            socket.send(
              JSON.stringify({
                type: 'start',
                config: { outputLanguage: 'auto', spokenLanguages: [], vocabulary: [] },
              }),
            ),
          );
          socket.on('message', (raw) => {
            const message = JSON.parse(String(raw)) as { type: string; reason?: string };
            socket.close();
            resolve(`${message.type}:${message.reason ?? ''}`);
          });
          socket.on('error', reject);
        });

      // Redeemed tickets (such as those obtained from access logs) are replayed repeatedly: more than the burst capacity, with no budget deduction at all.
      const used = await issue('used');

      expect(await reply(used)).toBe('ready:');

      const replays = await Promise.all(Array.from({ length: 25 }, () => reply(used)));

      expect(new Set(replays)).toEqual(new Set(['error:unauthorized']));

      // The issued session-expired tickets are also rejected before the rate-limiting, and are not burned.
      const revoked = await issue('revoked');
      sessionResolveMock.mockResolvedValue(null as never);
      const revokedReplies = await Promise.all(Array.from({ length: 25 }, () => reply(revoked)));

      expect(new Set(revokedReplies)).toEqual(new Set(['error:unauthorized']));
      sessionResolveMock.mockImplementation(async (token: string) => ({
        id: `session-${token}`,
        userId: token.replace(/^token:/, ''),
        expiresAt: '2099-01-01T00:00:00.000Z',
      }));

      // After 50 rejections, the account budget remains intact: second attempt with real oral statement, proceed as usual.
      expect(await reply(await issue('after'))).toBe('ready:');
    } finally {
      await app.close();
    }
  }, 30_000);

  it('[speech.grant-failure-is-upstream-unavailable] 两家均不可用时只返回固定、无供应商名的重试提示', async () => {
    issuePressaySpeechGrantMock.mockRejectedValue(new Error('provider detail'));
    requireSessionMock.mockImplementation(
      async (request: { authUser?: unknown; authToken?: string }) => {
        request.authUser = user;
        request.authToken = `token:${(request.authUser as { id: string }).id}`;
      },
    );
    const app = Fastify({ logger: false });
    registerSpeechRunRoutes(app);

    const response = await app.inject({
      method: 'POST',
      url: '/v1/speech/runs',
      payload: { requestId: 'grant-fail' },
    });

    expect(response.statusCode).toBe(503);
    expect(response.json()).toMatchObject({
      code: 'upstream_unavailable',
      message: '语音服务暂时不可用，请重试',
    });
    await app.close();
  });
});

it.each([2, 3, 5, 10])(
  '[speech.continuous-dictation] sustains one hour at %is intervals with fresh tickets and bounded keys',
  async (seconds) => {
    const { resetServerEnvForTests } = await import('../../src/config/env.js');
    vi.stubEnv('PRESSAY_SPEECH_BAILIAN_REUSE_PERCENT', '100');
    vi.stubEnv('PRESSAY_ASR_1_PROVIDER', 'bailian');
    vi.stubEnv('PRESSAY_ASR_1_MODEL', 'qwen-audio-3.0-asr-flash-streaming');
    vi.stubEnv('PRESSAY_ASR_1_API_KEY', 'test-only');
    resetServerEnvForTests();
    resolveCandidatesMock.mockResolvedValue(['bailian']);
    let count = 0;
    issuePressaySpeechGrantMock.mockImplementation(async () => ({
      version: 1,
      provider: 'bailian',
      model: 'qwen-audio-3.0-asr-flash-streaming',
      region: 'cn',
      credentialSecret: String(++count).padStart(32, 'b'),
      websocketUrl: 'wss://dashscope.aliyuncs.com/api-ws/v1/inference',
      expiresAt: new Date(Date.now() + 120000).toISOString(),
      maxSessionSeconds: SPEECH_FLOW_PROVIDER_SESSION_MAX_MS / 1000,
    }));
    let token = 'session-a';
    requireSessionMock.mockImplementation(
      async (request: { authUser?: unknown; authToken?: string }) => {
        request.authUser = user;
        request.authToken = token;
      },
    );
    const app = Fastify({ logger: false });
    registerSpeechRunRoutes(app);
    vi.useFakeTimers({ toFake: ['Date'] });
    const start = Date.now();
    const seen = new Set<string>();
    const issue = async (index: number) => {
      const response = await app.inject({
        method: 'POST',
        url: '/v1/speech/runs',
        payload: { requestId: 'continuous-' + index },
      });
      expect(response.statusCode).toBe(200);
      const { ticket, providerGrant } = response.json();
      expect(seen.has(ticket)).toBe(false);
      seen.add(ticket);
      expect(Date.parse(providerGrant.expiresAt) - Date.now()).toBeGreaterThanOrEqual(30000);
      expect(
        await ticketLedger.redeem(ticket, {
          userId: user.id,
          root: String(index),
          instanceAvailable: () => true,
        }),
      ).toBe(true);
      await ticketLedger.close(ticket);
      return providerGrant.credentialSecret;
    };
    try {
      let last = '';
      for (let t = 0; t < 3600; t += seconds) {
        vi.setSystemTime(start + t * 1000);
        if (t % 60 === 0) await ticketLedger.sweep();
        last = await issue(t);
      }
      expect(count).toBe(Math.ceil(3600 / ((Math.floor(90 / seconds) + 1) * seconds)));
      token = 'session-b';
      const secondDevice = await issue(3600);
      expect(secondDevice).not.toBe(last);
      expect(await issue(3601)).toBe(secondDevice);
      vi.stubEnv('PRESSAY_ASR_1_API_KEY', 'rotated-test-key');
      resetServerEnvForTests();
      const rotated = await issue(3602);
      expect(rotated).not.toBe(secondDevice);
      vi.stubEnv('PRESSAY_SPEECH_BAILIAN_REUSE_PERCENT', undefined);
      resetServerEnvForTests();
      expect(await issue(3603)).not.toBe(rotated);
      expect(await issue(3604)).not.toBe(rotated);
    } finally {
      vi.useRealTimers();
      vi.unstubAllEnvs();
      resetServerEnvForTests();
      await app.close();
    }
  },
  30000,
);
