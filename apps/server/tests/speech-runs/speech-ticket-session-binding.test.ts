import websocket from '@fastify/websocket';
import Fastify, { type FastifyInstance } from 'fastify';
import WebSocket from 'ws';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Behavior testing for ticket and issuance session binding (S-03).
 *
 * UserAccount snapshot when unexpired tickets are issued, TTL 10 minutes: Logout and account closure if no expired tickets.
 * The preheated ticket can still be used to complete a verbal transaction—"Log out, invalidation of session, and cancellation of in-transit work"
 * On the server side, it's just empty talk. Here, the memory is created using a real migration chain.
 * Postgres uses real authentication and real logout/logoff routing, only replacing the provider grant and quota determination.
 */

delete process.env['DF_MAIL_RESEND_API_KEY'];
process.env['NODE_ENV'] = 'development';

import {
  SPEECH_FLOW_PROVIDER_SESSION_MAX_MS,
  CREATE_SPEECH_RUN_ENDPOINT,
  DELETE_AUTH_SESSION_ENDPOINT,
  DELETE_ME_ENDPOINT,
  DELETE_WEBSITE_SESSION_ENDPOINT,
} from '@pressay/contracts';

vi.mock('../../src/modules/speech-runs/quota.js', () => ({
  hasQuotaRemaining: vi.fn(async () => true),
}));
vi.mock('../../src/integrations/asr/client-grant.js', () => ({
  issuePressaySpeechGrant: vi.fn(async () => ({
    version: 1,
    provider: 'soniox',
    model: 'stt-rt-v5',
    region: 'us',
    credentialSecret: 's'.repeat(32),
    websocketUrl: 'wss://stt-rt.soniox.com/transcribe-websocket',
    expiresAt: '2099-01-01T00:00:00.000Z',
    maxSessionSeconds: SPEECH_FLOW_PROVIDER_SESSION_MAX_MS / 1_000,
  })),
}));
vi.mock('../../src/modules/speech/resolve.js', () => ({
  resolveSpeechProviderCandidates: vi.fn(async () => ['soniox']),
}));

import { resetServerEnvForTests } from '../../src/config/env.js';
import { sessionRepository } from '../../src/data-access/session.repository.js';
import { userRepository } from '../../src/data-access/user.repository.js';
import { registerAuthRoutes } from '../../src/modules/auth/route.js';
import { registerMeRoutes } from '../../src/modules/me/route.js';
import {
  __resetSpeechRunStateForTests,
  registerSpeechFlowWebSocket,
  registerSpeechRunRoutes,
} from '../../src/modules/speech-runs/route.js';
import { issueDeliveredChallengeToken } from '../helpers/issue-otp.js';
import { useIsolatedDatabase, type TestPostgresDatabase } from '../helpers/postgres-test-db.js';

let database: TestPostgresDatabase;

useIsolatedDatabase((created) => {
  database = created;
});

beforeEach(() => {
  vi.stubEnv('PRESSAY_SPEECH_SONIOX_API_KEY', 'speech-session-fixture');
  vi.stubEnv('DF_SPEECH_SONIOX_API_KEY', undefined);
  resetServerEnvForTests();
  // The ticket table and throttling window are module-level: they do not clear automatically, and the tickets between different file cases will be visible to each other.
  __resetSpeechRunStateForTests();
});

afterEach(() => {
  vi.unstubAllEnvs();
  resetServerEnvForTests();
});

async function buildApp(): Promise<FastifyInstance> {
  const app = Fastify({ logger: false });
  await app.register(websocket);
  registerSpeechRunRoutes(app);
  registerSpeechFlowWebSocket(app);
  registerAuthRoutes(app);
  registerMeRoutes(app);
  await app.listen({ port: 0, host: '127.0.0.1' });
  return app;
}

function portOf(app: FastifyInstance): number {
  const address = app.server.address();
  if (typeof address !== 'object' || address === null) throw new Error('无监听地址');
  return address.port;
}

async function signIn(email: string): Promise<{ userId: string; token: string }> {
  const user = await userRepository.findOrCreateByEmail(email);
  const session = await sessionRepository.create(user.id, 3_600);
  return { userId: user.id, token: session.token };
}

async function issueTicket(
  app: FastifyInstance,
  token: string,
  requestId: string,
): Promise<{ ticket: string; channelPath: string }> {
  const response = await app.inject({
    method: 'POST',
    url: CREATE_SPEECH_RUN_ENDPOINT.path,
    headers: { authorization: `Bearer ${token}` },
    payload: { requestId },
  });
  expect(response.statusCode).toBe(200);
  return response.json() as { ticket: string; channelPath: string };
}

/**
 * Exchange a ticket and return the first server message: When the exchange is successful, send start to return `ready`.
 * Received a termination `error` when the redemption was rejected.
 */
async function redeem(
  app: FastifyInstance,
  channelPath: string,
  ticket: string,
): Promise<{ type: string; reason?: string; retryable?: boolean }> {
  const socket = new WebSocket(
    `ws://127.0.0.1:${portOf(app)}${channelPath}?ticket=${encodeURIComponent(ticket)}`,
  );
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.terminate();
      reject(new Error('3 秒内没有任何服务端响应'));
    }, 3_000);
    socket.on('open', () => {
      socket.send(
        JSON.stringify({
          type: 'start',
          config: { outputLanguage: 'auto', spokenLanguages: [], vocabulary: [] },
        }),
      );
    });
    socket.on('message', (raw) => {
      clearTimeout(timer);
      socket.close();
      resolve(JSON.parse(String(raw)) as { type: string; reason?: string; retryable?: boolean });
    });
    socket.on('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
  });
}

const REJECTED = { type: 'error', reason: 'unauthorized', retryable: false };

describe('speech run 票据与签发会话绑定', () => {
  it('[speech.logout-invalidates-tickets] 登出后该会话预热的票据不再能兑换', async () => {
    const app = await buildApp();
    try {
      const { token } = await signIn('logout-ticket@pressay.ai');
      const issued = await issueTicket(app, token, 'warm-before-logout');

      const logout = await app.inject({
        method: 'DELETE',
        url: DELETE_AUTH_SESSION_ENDPOINT.path,
        headers: { authorization: `Bearer ${token}` },
      });

      expect(logout.statusCode).toBe(204);

      expect(await redeem(app, issued.channelPath, issued.ticket)).toMatchObject(REJECTED);
    } finally {
      await app.close();
    }
  });

  it('官网登出与 Bearer 登出同构：吊销同一枚 session 后其预热票据不再能兑换', async () => {
    const app = await buildApp();
    try {
      const { token } = await signIn('website-logout-ticket@pressay.ai');
      const issued = await issueTicket(app, token, 'warm-before-website-logout');

      const logout = await app.inject({
        method: 'DELETE',
        url: DELETE_WEBSITE_SESSION_ENDPOINT.path,
        headers: { cookie: `pressay_session=${token}` },
      });

      expect(logout.statusCode).toBe(204);

      expect(await redeem(app, issued.channelPath, issued.ticket)).toMatchObject(REJECTED);
    } finally {
      await app.close();
    }
  });

  it('[speech.account-deletion-invalidates-tickets] 销户后该账户预热的票据不再能兑换', async () => {
    const app = await buildApp();
    try {
      const { token } = await signIn('delete-ticket@pressay.ai');
      const issued = await issueTicket(app, token, 'warm-before-deletion');
      const { code, challengeToken } = await issueDeliveredChallengeToken(
        'delete-ticket@pressay.ai',
      );

      const deletion = await app.inject({
        method: 'DELETE',
        url: DELETE_ME_ENDPOINT.path,
        headers: { authorization: `Bearer ${token}` },
        payload: { challengeToken, emailOtpCode: code },
      });

      expect(deletion.statusCode).toBe(204);

      expect(await redeem(app, issued.channelPath, issued.ticket)).toMatchObject(REJECTED);
    } finally {
      await app.close();
    }
  });

  it('[speech.redeem-requires-live-session] 签发会话过期后票据兑换被拒', async () => {
    const app = await buildApp();
    try {
      const { userId, token } = await signIn('expired-ticket@pressay.ai');
      const issued = await issueTicket(app, token, 'warm-before-expiry');

      // Conversations expire within the ticket's TTL: No cleanup hooks are triggered, and only the survival verification during redemption can prevent it.
      await database.pool.query('UPDATE sessions SET expires_at = $1 WHERE user_id = $2', [
        new Date(Date.now() - 1_000),
        userId,
      ]);

      expect(await redeem(app, issued.channelPath, issued.ticket)).toMatchObject(REJECTED);
    } finally {
      await app.close();
    }
  });

  it('签发会话仍有效时兑换会自动滑窗，start 换回 ready', async () => {
    const app = await buildApp();
    try {
      const { userId, token } = await signIn('live-ticket@pressay.ai');
      const issued = await issueTicket(app, token, 'warm-live');
      await database.pool.query('UPDATE sessions SET expires_at = $1 WHERE user_id = $2', [
        new Date(Date.now() + 3_600_000),
        userId,
      ]);

      expect(await redeem(app, issued.channelPath, issued.ticket)).toEqual({ type: 'ready' });

      const { rows } = await database.pool.query<{ expires_at: Date }>(
        'SELECT expires_at FROM sessions WHERE user_id = $1',
        [userId],
      );

      expect(rows[0]!.expires_at.getTime() - Date.now()).toBeGreaterThan(29 * 24 * 3_600_000);
    } finally {
      await app.close();
    }
  });

  it('登出只作废本会话的票据，同账户另一台设备的会话不受牵连', async () => {
    const app = await buildApp();
    try {
      const account = await userRepository.findOrCreateByEmail('two-devices@pressay.ai');
      const desktop = await sessionRepository.create(account.id, 3_600);
      const laptop = await sessionRepository.create(account.id, 3_600);
      const desktopTicket = await issueTicket(app, desktop.token, 'warm-desktop');
      const laptopTicket = await issueTicket(app, laptop.token, 'warm-laptop');

      const logout = await app.inject({
        method: 'DELETE',
        url: DELETE_AUTH_SESSION_ENDPOINT.path,
        headers: { authorization: `Bearer ${desktop.token}` },
      });

      expect(logout.statusCode).toBe(204);

      expect(await redeem(app, desktopTicket.channelPath, desktopTicket.ticket)).toMatchObject(
        REJECTED,
      );
      expect(await redeem(app, laptopTicket.channelPath, laptopTicket.ticket)).toEqual({
        type: 'ready',
      });
    } finally {
      await app.close();
    }
  });
});
