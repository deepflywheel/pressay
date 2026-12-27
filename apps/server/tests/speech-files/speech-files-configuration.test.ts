import { resetServerEnvForTests } from '../../src/config/env.js';
import { speechFileService } from '../../src/modules/speech-files/service.js';
import { afterEach, expect, it, vi } from 'vitest';
import { getFileSpeechRuntime } from '../../src/modules/speech-files/configuration.js';

afterEach(() => {
  vi.unstubAllEnvs();
  resetServerEnvForTests();
  vi.unstubAllGlobals();
});
it('[speech.files-fixed-binding] issues the fixed ElevenLabs grant with only a dedicated key', async () => {
  vi.stubEnv('PRESSAY_SPEECH_FILE_API_KEY', 'fixture');
  const fetch = vi.fn().mockResolvedValue(
    new Response(JSON.stringify({ token: 'batch-fixture' }), {
      headers: { 'content-type': 'application/json' },
    }),
  );
  vi.stubGlobal('fetch', fetch);

  const runtime = getFileSpeechRuntime();
  await expect(runtime.issueGrant()).resolves.toMatchObject({
    provider: 'elevenlabs',
    model: 'scribe_v2',
    region: 'us',
  });
  expect(fetch).toHaveBeenCalledWith(
    'https://api.elevenlabs.io/v1/single-use-token/batch_scribe',
    expect.objectContaining({ method: 'POST', headers: { 'xi-api-key': 'fixture' } }),
  );
});

it('Pressay 只接受独立 ElevenLabs 文件配置，不借用文本凭据', () => {
  vi.stubEnv('DF_SPEECH_FILE_API_KEY', undefined);
  vi.stubEnv('DF_LLM_API_KEY', 'text-only');

  expect(() => getFileSpeechRuntime()).toThrow();
  vi.stubEnv('DF_SPEECH_FILE_API_KEY', 'file-only');

  expect(getFileSpeechRuntime()).toMatchObject({
    provider: 'elevenlabs',
    model: 'scribe_v2',
    region: 'us',
  });
});
it('ignores retired provider, model, and region settings', () => {
  vi.stubEnv('PRESSAY_SPEECH_FILE_PROVIDER', 'elevenlabs');
  vi.stubEnv('DF_SPEECH_FILE_PROVIDER', 'bailian');
  vi.stubEnv('PRESSAY_SPEECH_FILE_MODEL', 'qwen-audio-3.0-asr-flash');
  vi.stubEnv('PRESSAY_SPEECH_FILE_REGION', 'cn');
  vi.stubEnv('DF_SPEECH_FILE_API_KEY', 'file-only');

  expect(getFileSpeechRuntime()).toMatchObject({
    provider: 'elevenlabs',
    model: 'scribe_v2',
    region: 'us',
  });
});

it('enables file recovery in global with a dedicated key and keeps realm restrictions', () => {
  vi.stubEnv('NODE_ENV', 'test');
  vi.stubEnv('PRESSAY_SPEECH_FILE_API_KEY', 'fixture');
  vi.stubEnv('DF_REALM', 'global');
  resetServerEnvForTests();
  expect(speechFileService.capabilities().enabled).toBe(true);
  vi.stubEnv('DF_REALM', 'cn');
  resetServerEnvForTests();
  expect(speechFileService.capabilities().enabled).toBe(false);
});
