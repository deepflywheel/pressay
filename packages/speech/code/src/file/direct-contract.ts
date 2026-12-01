import { z } from 'zod';

export const BAILIAN_FILE_MODEL = 'qwen-audio-3.0-asr-flash';
export const FILE_AUDIO_MAX_BYTES = 10_000_000;
export const FILE_AUDIO_MAX_SECONDS = 300;
export const FILE_GRANT_TTL_SECONDS = 60;
const path = '/api/v1/services/aigc/multimodal-generation/generation';
export const FILE_ENDPOINTS = {
  cn: `https://dashscope.aliyuncs.com${path}`,
  intl: `https://dashscope-intl.aliyuncs.com${path}`,
} as const;
const bailianFileGrantSchema = z
  .object({
    version: z.literal(1),
    provider: z.literal('bailian'),
    model: z.literal(BAILIAN_FILE_MODEL),
    region: z.enum(['cn', 'intl']),
    credentialSecret: z.string().min(1),
    expiresAt: z.string().datetime(),
  })
  .strict();
export const ELEVENLABS_FILE_MODEL = 'scribe_v2';
export const ELEVENLABS_FILE_ENDPOINT = 'https://api.elevenlabs.io/v1/speech-to-text';
export const ELEVENLABS_FILE_MAX_SECONDS = 10 * 60 * 60;
export const ELEVENLABS_FILE_MAX_BYTES = 3_000_000_000;
export const ELEVENLABS_FILE_GRANT_TTL_SECONDS = 900;
export const ELEVENLABS_FILE_TIMEOUT_MS = 480_000;
const elevenLabsFileGrantSchema = z
  .object({
    version: z.literal(1),
    provider: z.literal('elevenlabs'),
    model: z.literal(ELEVENLABS_FILE_MODEL),
    region: z.literal('us'),
    credentialSecret: z.string().min(1),
    expiresAt: z.string().datetime(),
  })
  .strict();
export const speechFileGrantSchema = z.union([bailianFileGrantSchema, elevenLabsFileGrantSchema]);
export type SpeechFileGrant = z.infer<typeof speechFileGrantSchema>;

export interface DirectSpeechFileResult {
  readonly provider: 'bailian' | 'elevenlabs';
  readonly requestId?: string;
  readonly text: string;
  readonly usage: { readonly audioDurationMs?: number };
}
