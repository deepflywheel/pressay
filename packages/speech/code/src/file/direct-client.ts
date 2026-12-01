import { Buffer } from 'node:buffer';
import type { SpeechRecognitionContext } from '../contract.js';
import { SpeechFileError } from './error.js';
import {
  FILE_AUDIO_MAX_BYTES,
  FILE_AUDIO_MAX_SECONDS,
  ELEVENLABS_FILE_MAX_BYTES,
  ELEVENLABS_FILE_MAX_SECONDS,
  speechFileGrantSchema,
  type SpeechFileGrant,
  type DirectSpeechFileResult,
} from './direct-contract.js';

import { inspectOggOpus } from './ogg-opus.js';
import { transcribeBailianFile } from './bailian-client.js';
import { transcribeElevenLabsFile } from './elevenlabs-client.js';

/** Used only in the Node / Electron Main; does not hold long-term credentials, does not access the disk, does not follow redirection, and does not attempt automatic retries. */
export async function transcribeFileWithGrant(options: {
  grant: SpeechFileGrant;
  audio: Uint8Array;
  languageHints?: readonly string[];
  context?: SpeechRecognitionContext;
  signal?: AbortSignal;
  fetch?: typeof globalThis.fetch;
}): Promise<DirectSpeechFileResult> {
  const parsed = speechFileGrantSchema.safeParse(options.grant);
  if (!parsed.success || Date.parse(parsed.data.expiresAt) <= Date.now()) {
    throw new SpeechFileError('invalid_input', '文件授权无效或已过期', false, 'not_submitted');
  }
  const audio = Buffer.from(options.audio);
  const grant = parsed.data;
  const elevenLabs = grant.provider === 'elevenlabs';
  const maxBytes = elevenLabs ? ELEVENLABS_FILE_MAX_BYTES : FILE_AUDIO_MAX_BYTES;
  const maxSeconds = elevenLabs ? ELEVENLABS_FILE_MAX_SECONDS : FILE_AUDIO_MAX_SECONDS;
  try {
    if (audio.length > maxBytes) throw new Error('Audio exceeds size limit');
    const info = inspectOggOpus(audio, true);
    if (
      info.byteLength !== audio.length ||
      info.durationSamples48k < (elevenLabs ? 4800 : 1) ||
      info.durationSamples48k > maxSeconds * 48_000
    )
      throw new Error('Invalid duration');
  } catch {
    throw new SpeechFileError(
      'invalid_input',
      elevenLabs
        ? '文件音频须为一百毫秒至十小时的 Ogg Opus 且不超过大小上限'
        : '文件音频须为五分钟内的非空 Ogg Opus 且不超过大小上限',
      false,
      'not_submitted',
    );
  }
  if (grant.provider === 'elevenlabs')
    return transcribeElevenLabsFile({ ...options, grant, audio });
  return transcribeBailianFile({ ...options, grant, audio });
}
