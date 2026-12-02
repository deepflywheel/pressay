import { afterEach, expect, it, vi } from 'vitest';
import { getFileSpeechRuntime } from '../../src/modules/speech-files/configuration.js';

afterEach(() => {
  vi.unstubAllEnvs();
});
it('accepts canonical file speech settings with the default model and region', () => {
  vi.stubEnv('PRESSAY_SPEECH_FILE_PROVIDER', 'elevenlabs');
  vi.stubEnv('PRESSAY_SPEECH_FILE_API_KEY', 'fixture');
  expect(getFileSpeechRuntime()).toMatchObject({
    provider: 'elevenlabs',
    model: 'scribe_v2',
    region: 'us',
  });
});

it('Pressay 只接受独立 ElevenLabs 文件配置，不借用文本凭据', () => {
  vi.stubEnv('DF_SPEECH_FILE_PROVIDER', 'elevenlabs');
  vi.stubEnv('DF_SPEECH_FILE_MODEL', 'scribe_v2');
  vi.stubEnv('DF_SPEECH_FILE_REGION', 'us');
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
it('包仍支持百炼，但 Pressay 不接受百炼文件绑定', () => {
  vi.stubEnv('DF_SPEECH_FILE_PROVIDER', 'bailian');
  vi.stubEnv('DF_SPEECH_FILE_MODEL', 'qwen-audio-3.0-asr-flash');
  vi.stubEnv('DF_SPEECH_FILE_REGION', 'cn');
  vi.stubEnv('DF_SPEECH_FILE_API_KEY', 'bailian-only');

  expect(() => getFileSpeechRuntime()).toThrow('Pressay 文件识别仅支持');
});
