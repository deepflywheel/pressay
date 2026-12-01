import Fastify from 'fastify';
import { beforeEach, describe, expect, it, vi } from 'vitest';

process.env['NODE_ENV'] = 'development';
process.env['AUTH_ADMIN_EMAIL_ALLOWLIST'] = 'owner@pressay.ai';
process.env['DF_SPEECH_SONIOX_API_KEY'] = 'soniox-test-key';
process.env['DF_SPEECH_BAILIAN_API_KEY'] = 'bailian-asr-scoped-test-key';

const mocks = vi.hoisted(() => ({
  policyGet: vi.fn(),
}));

vi.mock('../../src/data-access/speech-policy.repository.js', () => ({
  speechPolicyRepository: { get: mocks.policyGet },
}));
vi.mock('../../src/platform/logger.js', () => ({ logServerEvent: vi.fn() }));
vi.mock('../../src/platform/http/authenticate.js', () => ({
  requireSession: vi.fn(async () => undefined),
}));

const { registerSpeechRoutes } = await import('../../src/modules/speech/route.js');

beforeEach(() => {
  vi.clearAllMocks();
});

describe('GET /v1/speech/providers 用户目录', () => {
  it('只投影启用集内且服务端仍支持的供应商；存量启用集里的未知成员被静默丢弃', async () => {
    mocks.policyGet.mockResolvedValue({
      revision: 7,
      enabledProviderIds: ['soniox', 'assemblyai', 'bailian'],
    });
    const app = Fastify({ logger: false });
    registerSpeechRoutes(app);
    const response = await app.inject({ method: 'GET', url: '/v1/speech/providers' });

    expect(response.statusCode).toBe(200);
    const body = response.json() as {
      revision: number;
      providers: { id: string; displayName: string }[];
    };

    expect(body.revision).toBe(7);
    expect(body.providers.map((provider) => provider.id)).toEqual(['soniox', 'bailian']);
    await app.close();
  });

  it('[speech.providers-directory-requires-credential] 启用集内缺凭据的成员不出现在目录里', async () => {
    // The directory item is "Grant can be checked out now". Keep it, so that users can select a vendor that is definitely 503 in the settings.
    // And failure will only occur after pressing the voice shortcut key.
    const { resetServerEnvForTests } = await import('../../src/config/env.js');
    const restore = process.env['DF_SPEECH_BAILIAN_API_KEY'];
    delete process.env['DF_SPEECH_BAILIAN_API_KEY'];
    resetServerEnvForTests();
    mocks.policyGet.mockResolvedValue({ revision: 9, enabledProviderIds: ['soniox', 'bailian'] });
    const app = Fastify({ logger: false });
    registerSpeechRoutes(app);
    try {
      const response = await app.inject({ method: 'GET', url: '/v1/speech/providers' });

      expect(response.statusCode).toBe(200);
      const body = response.json() as { providers: { id: string }[] };

      expect(body.providers.map((provider) => provider.id)).toEqual(['soniox']);
    } finally {
      await app.close();
      if (restore !== undefined) process.env['DF_SPEECH_BAILIAN_API_KEY'] = restore;
      resetServerEnvForTests();
    }
  });

  it('策略不可读时 fail closed：不展示任何供应商', async () => {
    mocks.policyGet.mockRejectedValue(new Error('policy row missing'));
    const app = Fastify({ logger: false });
    registerSpeechRoutes(app);
    const response = await app.inject({ method: 'GET', url: '/v1/speech/providers' });

    expect(response.statusCode).toBe(503);
    expect((response.json() as { code: string }).code).toBe('upstream_unavailable');
    await app.close();
  });
});
