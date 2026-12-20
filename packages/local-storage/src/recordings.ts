import { z } from 'zod';
import {
  SPEECH_FILE_MAX_BYTES,
  SPEECH_RECORDING_MAX_PCM_BYTES,
  SPEECH_RECORDING_MAX_SAMPLES,
} from '@pressay/contracts';

/** Four-terminal security recording; fields are strictly aligned with storage.md. */
export const RECORDING_FILE = { audio: 'audio.ogg', manifest: 'recording.json' } as const;
export const RECORDING_CAPACITY_BYTES = 512 * 1_024 * 1_024;
export const RECORDING_MAX_AUDIO_BYTES = SPEECH_FILE_MAX_BYTES;
export const RECORDING_MAX_PCM_BYTES = SPEECH_RECORDING_MAX_PCM_BYTES;
export const RECORDING_MANIFEST_SCHEMA = z
  .object({
    version: z.literal(1),
    id: z.guid(),
    createdAt: z.string().datetime(),
    mode: z.enum(['dictation', 'command']),
    // The wire mode groups translations with dictation. Preserve the user's choice for local retries.
    inputMode: z.enum(['dictation', 'translation', 'command']).optional(),
    state: z.enum(['capturing', 'sealed', 'incomplete', 'recovered']),
    sampleCount: z.number().int().min(0).max(SPEECH_RECORDING_MAX_SAMPLES),
    sha256: z
      .string()
      .regex(/^[a-f0-9]{64}$/u)
      .optional(),
    taskId: z.guid().optional(),
    attemptRequestId: z.guid().optional(),
    abandonRequested: z.boolean().optional(),
    recoveredText: z.string().optional(),
    noSpeech: z.boolean().optional(),
    cancelled: z.boolean().optional(),
  })
  .passthrough();
export type RecordingManifest = z.infer<typeof RECORDING_MANIFEST_SCHEMA>;
