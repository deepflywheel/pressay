import { z } from 'zod';
import { DISPLAY_LOCALE_SCHEMA } from './auth-session.js';
import { WIRE_CONTEXT_SCHEMA } from './dictation-context.js';

import { VOCABULARY_TERM_SCHEMA } from './dictionary.js';
import {
  MAX_SPOKEN_LANGUAGES,
  OUTPUT_LANGUAGE_SCHEMA,
  SPOKEN_LANGUAGE_SCHEMA,
} from './languages.js';

/**
 * Voice pipeline-related terms.
 *
 * The core object of Pressay is a **speech run**: the user initiates → audio capture → cloud-based transcription and processing →
 * The client writes the frozen target in `T_press`. The server never touches the actual delivery target.
 *
 * Only the voice's own facts are provided here. The measurement caliber is `commerce.ts`, and the instruction execution is `http/v1/commands.contract.ts`.
 * Language value set to `languages.ts`, term shape set to `dictionary.ts` — this file was once packed with all four elements.
 * The result is a file name that says "Voice", but the content spans across four domains, making it difficult for readers to determine where to place a new enumeration.
 */

/** Configuration parameters for a single speech run. There is only one way to specify the destination; there is no drop-point field on the wire. */
export const SPEECH_RUN_MODE_SCHEMA = z.enum(['dictation', 'command']);
export const SPEECH_RUN_CONFIG_SCHEMA = z
  .object({
    /**
     * Tap to select the mode determined by the current selection state: The result of `command` is an instruction.
     * The server-side transcription draft is delivered with stable transcription, no organization, and no measurement based on oral narration.
     */
    context: WIRE_CONTEXT_SCHEMA.optional(),
    flow: z.literal('segmented').optional(),
    resume: z
      .object({
        formattedText: z.string().max(100_000),
        acceptedRawChars: z.number().int().min(0).max(100_000),
      })
      .strict()
      .optional(),
    mode: SPEECH_RUN_MODE_SCHEMA.default('dictation'),
    outputLanguage: OUTPUT_LANGUAGE_SCHEMA,
    /** Parsed interface language, only automatically outputs Simplified and Traditional Chinese; old clients can omit it. */
    displayLocale: DISPLAY_LOCALE_SCHEMA.optional(),
    /** User's native language; an empty array indicates that the provider automatically identifies the language without any implicit supplementation. */
    spokenLanguages: z.array(SPOKEN_LANGUAGE_SCHEMA).max(MAX_SPOKEN_LANGUAGES),
    /** User-defined vocabulary (names, terms, abbreviations) to improve the accuracy of transcription and translation of proper nouns. */
    vocabulary: z.array(VOCABULARY_TERM_SCHEMA).max(200),
  })
  .strict();
export type SpeechRunConfig = z.infer<typeof SPEECH_RUN_CONFIG_SCHEMA>;

/** Audio line format. The unique agreement between the client and the ASR provider. */
export const AUDIO_FORMAT = {
  encoding: 'pcm_s16le',
  sampleRateHz: 16_000,
  channelCount: 1,
} as const;
