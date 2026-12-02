import { getDirectFileSpeechFromEnv } from '@deepflywheel/speech/file-server';

import { readServerEnvironment } from '../../config/environment-names.js';

/** Pressay's file provider binding is independent of real-time preferences; it does not borrow real-time or text credentials. */
export function getFileSpeechRuntime() {
  const runtime = getDirectFileSpeechFromEnv({ env: readServerEnvironment() });
  if (
    runtime.provider !== 'elevenlabs' ||
    runtime.model !== 'scribe_v2' ||
    runtime.region !== 'us'
  ) {
    throw new Error('Pressay 文件识别仅支持 ElevenLabs scribe_v2 默认环境');
  }
  return runtime;
}
