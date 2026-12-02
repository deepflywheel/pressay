import { getDirectFileSpeechFromEnv } from '@deepflywheel/speech/file-server';

import { readServerEnvironment } from '../../config/environment-names.js';

const fileSpeechBinding = {
  DF_SPEECH_FILE_PROVIDER: 'elevenlabs',
  DF_SPEECH_FILE_MODEL: 'scribe_v2',
  DF_SPEECH_FILE_REGION: 'us',
} as const;

/** Pressay's file provider binding is independent of real-time preferences; it does not borrow real-time or text credentials. */
export function getFileSpeechRuntime() {
  const runtime = getDirectFileSpeechFromEnv({
    env: {
      ...fileSpeechBinding,
      DF_SPEECH_FILE_API_KEY: readServerEnvironment().DF_SPEECH_FILE_API_KEY,
    },
  });
  if (
    runtime.provider !== fileSpeechBinding.DF_SPEECH_FILE_PROVIDER ||
    runtime.model !== fileSpeechBinding.DF_SPEECH_FILE_MODEL ||
    runtime.region !== fileSpeechBinding.DF_SPEECH_FILE_REGION
  ) {
    throw new Error('Pressay 文件识别仅支持 ElevenLabs scribe_v2 默认环境');
  }
  return runtime;
}
