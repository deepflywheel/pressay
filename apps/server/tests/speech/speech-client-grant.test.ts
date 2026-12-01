import { SPEECH_FLOW_PROVIDER_SESSION_MAX_MS } from '@pressay/contracts';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as SpeechPackage from '@deepflywheel/speech';

const mocks = vi.hoisted(() => ({
  getSpeechFromEnv: vi.fn(),
  issueSoniox: vi.fn(),
  issueBailian: vi.fn(),
}));

vi.mock('@deepflywheel/speech', async (importOriginal) => ({
  ...(await importOriginal<typeof SpeechPackage>()),
  getSpeechFromEnv: mocks.getSpeechFromEnv,
}));
const env = {
  NODE_ENV: 'production',
  DF_SPEECH_SONIOX_API_KEY: 'soniox-long-lived-key' as string | undefined,
  /** Only the dedicated Key of this ASR model is covered; temporary credentials inherit its permission domain. */
  DF_SPEECH_BAILIAN_API_KEY: 'bailian-asr-scoped-key' as string | undefined,
  /** Text reasoning key existing in the same deployment: It must never be the source for issuing ASR grants. */
  DF_LLM_API_KEY: 'llm-inference-key' as string | undefined,
  DF_SPEECH_TIMEOUT_MS: 10_000,
};
vi.mock('../../src/config/env.js', () => ({ getServerEnv: () => env }));
vi.mock('../../src/platform/logger.js', () => ({ logServerEvent: vi.fn() }));

const { issuePressaySpeechGrant } = await import('../../src/integrations/asr/client-grant.js');
const { captureAlarmMetrics } = await import('../helpers/alarm-metrics.js');

const sonioxGrant = {
  version: 1 as const,
  provider: 'soniox' as const,
  model: 'stt-rt-v5',
  region: 'us' as const,
  credentialSecret: 's'.repeat(32),
  websocketUrl: 'wss://stt-rt.soniox.com/transcribe-websocket',
  expiresAt: '2099-01-01T00:00:00.000Z',
  maxSessionSeconds: SPEECH_FLOW_PROVIDER_SESSION_MAX_MS / 1_000,
};
const bailianGrant = {
  ...sonioxGrant,
  provider: 'bailian' as const,
  model: 'qwen-audio-3.0-asr-flash-streaming',
  region: 'cn' as const,
  credentialSecret: 'b'.repeat(32),
  websocketUrl: 'wss://dashscope.aliyuncs.com/api-ws/v1/inference',
};

beforeEach(() => {
  vi.clearAllMocks();
  env.DF_SPEECH_BAILIAN_API_KEY = 'bailian-asr-scoped-key';
  env.DF_LLM_API_KEY = 'llm-inference-key';
  mocks.issueSoniox.mockResolvedValue(sonioxGrant);
  mocks.issueBailian.mockResolvedValue(bailianGrant);
  mocks.getSpeechFromEnv.mockImplementation((options: { env: { DF_SPEECH_PROVIDER: string } }) => ({
    issueClientGrant:
      options.env.DF_SPEECH_PROVIDER === 'soniox' ? mocks.issueSoniox : mocks.issueBailian,
  }));
});

describe('Pressay Provider-Direct grant 签发', () => {
  it('按候选顺序签发，并冻结 Soniox v5 与 US 地域', async () => {
    await expect(
      issuePressaySpeechGrant({
        candidates: ['soniox'],
        clientReference: 'opaque-hash',
      }),
    ).resolves.toEqual(sonioxGrant);

    expect(mocks.getSpeechFromEnv).toHaveBeenCalledWith(
      expect.objectContaining({
        env: expect.objectContaining({
          DF_SPEECH_PROVIDER: 'soniox',
          DF_SPEECH_MODEL: 'stt-rt-v5',
          DF_SPEECH_REGION: 'us',
          DF_SPEECH_GRANT_TTL_SECONDS: '600',
          DF_SPEECH_MAX_SESSION_SECONDS: String(SPEECH_FLOW_PROVIDER_SESSION_MAX_MS / 1_000),
        }),
      }),
    );
    expect(mocks.issueBailian).not.toHaveBeenCalled();
  });

  it('首个候选签发失败时换发下一个；未知 id（含已移除的 assemblyai）直接跳过', async () => {
    mocks.issueSoniox.mockRejectedValueOnce(new Error('soniox unavailable'));

    await expect(
      issuePressaySpeechGrant({
        candidates: ['future-provider', 'assemblyai', 'soniox', 'bailian'],
        clientReference: 'opaque-hash',
      }),
    ).resolves.toEqual(bailianGrant);
    expect(mocks.issueBailian).toHaveBeenCalledWith({
      clientReference: 'opaque-hash',
      maxSessionSeconds: SPEECH_FLOW_PROVIDER_SESSION_MAX_MS / 1_000,
    });
  });

  it('百炼冻结 CN 地域与 120s 短 TTL', async () => {
    await expect(
      issuePressaySpeechGrant({
        candidates: ['bailian'],
        clientReference: 'opaque-hash-cn',
      }),
    ).resolves.toEqual(bailianGrant);
    expect(mocks.getSpeechFromEnv).toHaveBeenCalledWith(
      expect.objectContaining({
        env: expect.objectContaining({
          DF_SPEECH_PROVIDER: 'bailian',
          DF_SPEECH_MODEL: 'qwen-audio-3.0-asr-flash-streaming',
          DF_SPEECH_REGION: 'cn',
          DF_SPEECH_GRANT_TTL_SECONDS: '120',
        }),
      }),
    );
  });

  it('[speech.bailian-grant-uses-scoped-key] 百炼只用专用 ASR Key 签发，缺席即不签发且不回退到推理 Key', async () => {
    // The Hundred Refinement Short-term key inherits all permissions from the parent Key, and the scope of permissions of the parent Key is directly applied to the issued key.
    // Client-side credential permission domains: Using the inference key for redemption means distributing the credentials that can call qwen to each user.
    await issuePressaySpeechGrant({ candidates: ['bailian'], clientReference: 'opaque-hash-cn' });

    expect(mocks.getSpeechFromEnv).toHaveBeenCalledWith(
      expect.objectContaining({
        env: expect.objectContaining({
          DF_SPEECH_PROVIDER: 'bailian',
          DF_SPEECH_PROVIDER_API_KEY: 'bailian-asr-scoped-key',
        }),
      }),
    );

    // Missing dedicated Key: This provider is not able to issue keys at all, and will not revert to the existing reasoning Key.
    vi.clearAllMocks();
    env.DF_SPEECH_BAILIAN_API_KEY = undefined;

    await expect(
      issuePressaySpeechGrant({
        candidates: ['bailian'],
        clientReference: 'opaque-hash-cn',
      }),
    ).rejects.toMatchObject({ code: 'unavailable' });
    expect(mocks.getSpeechFromEnv, '缺专用 Key 时仍然组装了百炼 runtime').not.toHaveBeenCalled();
    expect(mocks.issueBailian).not.toHaveBeenCalled();
  });

  it('零候选 fail closed：不触达任何供应商并抛出可重试错误', async () => {
    await expect(
      issuePressaySpeechGrant({
        candidates: [],
        clientReference: 'opaque-hash-empty',
      }),
    ).rejects.toMatchObject({ code: 'unavailable', retryable: true });
    expect(mocks.getSpeechFromEnv).not.toHaveBeenCalled();
  });
});

describe('签发告警指标', () => {
  const metrics = captureAlarmMetrics();

  it('换发成功只计一次 issued，中途单个供应商失败不计 failed', async () => {
    mocks.issueSoniox.mockRejectedValueOnce(new Error('soniox unavailable'));
    await issuePressaySpeechGrant({
      candidates: ['soniox', 'bailian'],
      clientReference: 'opaque-hash',
    });

    expect(metrics.counts()).toEqual([['SpeechGrant', { Outcome: 'issued' }]]);
  });

  it('全部候选都没签出计一次 failed', async () => {
    mocks.issueSoniox.mockRejectedValueOnce(new Error('soniox unavailable'));

    await expect(
      issuePressaySpeechGrant({ candidates: ['soniox'], clientReference: 'opaque-hash' }),
    ).rejects.toThrow();
    expect(metrics.counts()).toEqual([['SpeechGrant', { Outcome: 'failed' }]]);
  });
});
