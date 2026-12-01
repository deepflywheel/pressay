import { SPEECH_FLOW_PROVIDER_SESSION_MAX_MS, DEFAULT_MY_PREFERENCES } from '@pressay/contracts';
import websocket from '@fastify/websocket';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { __setSpeechRunTicketLedgerForTests } from '../../src/data-access/speech-run-ticket.repository.js';
import { createMemorySpeechRunTicketLedger } from '../helpers/memory-stores.js';

// Routing scenarios do not require database creation: Ticket exchange records are replaced with in-process proxies that run the same contract as PostgreSQL.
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

const { __resetSpeechRunStateForTests, registerSpeechRunRoutes } =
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
  return app;
}

async function issueTicket(
  app: FastifyInstance,
  requestId: string,
  warmHolder?: 'app' | 'ime',
  token = 'session-1',
) {
  const response = await app.inject({
    method: 'POST',
    url: '/v1/speech/runs',
    payload: { requestId, ...(warmHolder ? { warmHolder } : {}) },
    headers: { authorization: token },
  });
  return response;
}

beforeEach(() => {
  // The ticket table, idempotent index, and throttling window are all module-level: if not cleared, it will cause "the same requestId"
  // Whether to replay or create a new instance depends on who runs first (the four cases in this document share 'warm-1').
  __resetSpeechRunStateForTests();
  void ticketLedger.reset();
  findUserByIdMock.mockImplementation(async (id: string) => userWithId(id));
  currentUser = userWithId('user-1');
  sessionResolveMock.mockResolvedValue({
    id: 'session-1',
    userId: 'user-1',
    expiresAt: '2099-01-01T00:00:00.000Z',
  });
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
    async (request: {
      authUser?: unknown;
      authToken?: string;
      headers: { authorization?: string };
    }) => {
      request.authUser = currentUser;
      request.authToken = request.headers.authorization ?? 'session-1';
    },
  );
});

afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe('预热槽换新', () => {
  it('旧协议复现：连续丢失本地句柄，第九次申请被拒绝', async () => {
    const app = await buildApp();
    try {
      const statuses = [];
      for (let i = 0; i < 9; i++)
        statuses.push((await issueTicket(app, `process-${i}`)).statusCode);

      expect(statuses).toEqual([...Array<number>(8).fill(200), 429]);
      expect(issuePressaySpeechGrantMock).toHaveBeenCalledTimes(8);
    } finally {
      await app.close();
    }
  });

  it.each(['app', 'ime'] as const)(
    '[speech.warm-holder-reissues] %s 的新 requestId 一律另签，不交回此前的票据；同一 requestId 重试仍回放',
    async (holder) => {
      const app = await buildApp();
      try {
        const first = await issueTicket(app, 'process-0', holder);
        const retried = await issueTicket(app, 'process-0', holder);
        // Common protocol inputs for restart, overinstall, lock screen, sleep, and oral state transition: The session remains unchanged, only the requestId is changed.
        const second = await issueTicket(app, 'process-1', holder);

        expect([first.statusCode, retried.statusCode, second.statusCode]).toEqual([200, 200, 200]);
        expect(retried.json()).toEqual(first.json());
        expect(second.json().runId).not.toBe(first.json().runId);
        expect(second.json().ticket).not.toBe(first.json().ticket);
        expect(issuePressaySpeechGrantMock).toHaveBeenCalledTimes(2);
      } finally {
        await app.close();
      }
    },
  );

  it('[speech.warm-holder-supersedes] [DF-216] 同槽新预热把未兑换的旧票据记为被替换：不占 8 枚名额，但仍可兑换', async () => {
    const app = await buildApp();
    try {
      // The first credential was taken by the oral command, and it is possible that the single credential used by the provider has already been used. However, the channel tickets have not been exchanged yet.
      const first = await issueTicket(app, 'before-dictation', 'app');
      const second = await issueTicket(app, 'after-dictation', 'app');

      expect(await ticketLedger.countLive('user-1')).toBe(1);
      expect(await ticketLedger.countSuperseded('user-1')).toBe(1);
      // When the product is nearing its expiration and in transit, the holder may be holding the old ticket for connection: the replacement does not mean the cancellation.
      expect(await ticketLedger.redeem(first.json().ticket)).toBe(true);
      expect(await ticketLedger.countSuperseded('user-1')).toBe(0);
      // Exchanged old tickets no longer require replacement; only the second ticket needs to be replaced again.
      await issueTicket(app, 'again', 'app');

      expect(await ticketLedger.isRedeemable(second.json().ticket)).toBe(true);
      expect(await ticketLedger.countLive('user-1')).toBe(1);
      expect(await ticketLedger.countSuperseded('user-1')).toBe(1);
    } finally {
      await app.close();
    }
  });

  it('[speech.warm-superseded-capped] 被替换且仍有效的凭据至多 8 枚：再预热被拒且不签发不替换，冷签发不受影响，旧凭据过期后恢复', async () => {
    const app = await buildApp();
    const now = Date.now();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now);
    try {
      const statuses = [];
      for (let i = 0; i < 10; i++)
        statuses.push((await issueTicket(app, `lost-${i}`, 'app')).statusCode);
      // The first one cannot be replaced; the 2nd to 9th each have one replaced, bringing the total replaced to 8; the 10th will have two replaced.
      expect(statuses).toEqual([...Array<number>(9).fill(200), 429]);
      expect(issuePressaySpeechGrantMock).toHaveBeenCalledTimes(9);
      expect(await ticketLedger.countSuperseded('user-1')).toBe(8);
      expect(await ticketLedger.countLive('user-1')).toBe(1);
      // Oral instructions follow as usual: restricted to only 8 slots.
      expect((await issueTicket(app, 'dictation')).statusCode).toBe(200);
      clock.mockReturnValue(now + 601_000);

      expect((await issueTicket(app, 'after-expiry', 'app')).statusCode).toBe(200);
      expect(await ticketLedger.countSuperseded('user-1')).toBe(0);
    } finally {
      clock.mockRestore();
      await app.close();
    }
  });

  it('[speech.warm-holder-concurrent] 不同 requestId 的并发预热合并签发', async () => {
    const app = await buildApp();
    try {
      // The merge only covers windows that have been issued while in transit: allowing the provider to issue requests until 12 requests have arrived. Requests that arrive after the issuance are next in line for warming up, and will be issued separately as usual.
      const grant = await issuePressaySpeechGrantMock();
      issuePressaySpeechGrantMock.mockClear();
      issuePressaySpeechGrantMock.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            setTimeout(() => resolve(grant), 50);
          }),
      );
      const responses = await Promise.all(
        Array.from({ length: 12 }, (_, i) => issueTicket(app, `parallel-${i}`, 'app')),
      );

      expect(responses.map((response) => response.statusCode)).toEqual(Array<number>(12).fill(200));
      expect(new Set(responses.map((response) => response.json().ticket)).size).toBe(1);
      expect(issuePressaySpeechGrantMock).toHaveBeenCalledOnce();
      expect(await ticketLedger.countSuperseded('user-1')).toBe(0);
    } finally {
      await app.close();
    }
  });

  it('[speech.warm-holder-isolated] app、ime、不同会话各为一槽：同一 requestId 互不争用，换新也只替换本槽', async () => {
    const app = await buildApp();
    try {
      const responses = [
        await issueTicket(app, 'same', 'app'),
        await issueTicket(app, 'same', 'ime'),
        await issueTicket(app, 'same', 'app', 'session-2'),
      ];

      expect(responses.map((response) => response.statusCode)).toEqual([200, 200, 200]);
      expect(new Set(responses.map((response) => response.json().ticket)).size).toBe(3);
      expect(issuePressaySpeechGrantMock).toHaveBeenCalledTimes(3);
      expect(await ticketLedger.countSuperseded('user-1')).toBe(0);

      await issueTicket(app, 'next', 'app');

      expect(await ticketLedger.countSuperseded('user-1')).toBe(1);
      expect(await ticketLedger.countLive('user-1')).toBe(3);
      for (const untouched of [responses[1]!, responses[2]!]) {
        expect(await ticketLedger.isRedeemable(untouched.json().ticket)).toBe(true);
      }
    } finally {
      await app.close();
    }
  });

  it('[speech.warm-holder-policy] 策略禁用供应商后预热返回 503，不替换旧槽也不释放其名额', async () => {
    const app = await buildApp();
    try {
      expect((await issueTicket(app, 'first', 'app')).statusCode).toBe(200);
      resolveCandidatesMock.mockResolvedValue([]);

      expect((await issueTicket(app, 'policy-change', 'app')).statusCode).toBe(503);
      expect(issuePressaySpeechGrantMock).toHaveBeenCalledOnce();
      expect(await ticketLedger.countSuperseded('user-1')).toBe(0);
      resolveCandidatesMock.mockResolvedValue(['soniox']);
      for (let i = 0; i < 7; i++)
        expect((await issueTicket(app, `cold-${i}`)).statusCode).toBe(200);

      expect((await issueTicket(app, 'ninth')).statusCode).toBe(429);
    } finally {
      await app.close();
    }
  });
});
