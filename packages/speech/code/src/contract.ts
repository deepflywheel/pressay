import { z } from 'zod/v3';
import type { z as LegacyZod } from 'zod-compat';

export const speechProviderSchema = z.enum(['soniox', 'bailian']);
export type SpeechProvider = z.infer<typeof speechProviderSchema>;

export const speechRegionSchema = z.enum(['us', 'eu', 'apac', 'cn']);
export type SpeechRegion = z.infer<typeof speechRegionSchema>;

/**
 * The server issues and actually captures self-descriptive short-term connection capabilities consumed by the runtime.
 *
 * The direction is server → client, so it is not strict: the released client has been stripped and unknown fields are ignored.
 * The addition of the grant field on the server side does not constitute a destructive change; semantic changes still require an upgrade to `version`.
 */
const speechClientGrantObjectSchema = z.object({
  version: z.literal(1),
  provider: speechProviderSchema,
  model: z.string().min(1).max(120),
  region: speechRegionSchema,
  credentialSecret: z.string().min(16),
  websocketUrl: z.string().url(),
  expiresAt: z.string().datetime(),
  maxSessionSeconds: z.number().int().positive().max(10_800),
});

export type SpeechClientGrant = z.infer<typeof speechClientGrantObjectSchema>;

// Do not expose the specific private cache type of the ZodObject class to the consumer. Maintain compatibility across different declared versions of Zod 3.
export const speechClientGrantSchema =
  speechClientGrantObjectSchema as unknown as LegacyZod.ZodType<SpeechClientGrant>;

/** Compatibility during the migration period for older callers; new products must not issue or persist with grants lacking binding facts. */
export const legacySpeechClientGrantSchema = z
  .object({
    credentialSecret: z.string().min(16),
    websocketUrl: z.string().url(),
    expiresAt: z.string().datetime(),
  })
  .strict();
export type LegacySpeechClientGrant = z.infer<typeof legacySpeechClientGrantSchema>;

export interface SpeechRecognitionContext {
  /** Explicit user dictionary or current task specific name; must not be implicitly collected from clipboard, contacts, or target applications. */
  readonly terms?: readonly string[];
  /** User-readable description for the current task; the Adapter can ignore it if the provider does not support it. */
  readonly description?: string;
}

export type SpeechErrorCode =
  | 'invalid_config'
  | 'invalid_grant'
  | 'grant_unsupported'
  | 'unauthorized'
  | 'connect_timeout'
  | 'rate_limited'
  | 'unavailable'
  | 'audio_encoding_failed'
  | 'queue_overflow'
  | 'closed';

/** provider-neutral error: Does not carry the provider's response text or credentials. */
export class SpeechError extends Error {
  constructor(
    readonly code: SpeechErrorCode,
    message: string,
    /** Indicates that the product allows for new sessions to be created and retried; the current flow is terminated. */
    readonly retryable: boolean,
  ) {
    super(message);
    this.name = 'SpeechError';
  }
}

/** The complete replacement value for the currently unstable tail; does not include the delivered final text, and is not persistent. */
export interface SpeechPartialEvent {
  readonly text: string;
  readonly startMs?: number;
  readonly endMs?: number;
}

/** New immutable stable segments; the product automatically concatenates and accumulates transcripts. */
export interface SpeechFinalEvent {
  readonly text: string;
  readonly language?: string;
  readonly startMs?: number;
  readonly endMs?: number;
}

export type SpeechFinishResult = 'finalized' | 'closed' | 'timeout';

/** provider's cumulative processing progress, including stable and unstable text; not a network ACK. */
export interface SpeechAudioProgressEvent {
  readonly processedAudioMs: number;
}

/** Stream Final State Summary: Only duration/byte/count and error categories, no audio or text content. */
export interface SpeechStreamSummary {
  readonly reason: 'finalized' | 'closed' | 'finish_timeout' | 'aborted' | 'error';
  readonly errorCode?: SpeechErrorCode;
  readonly durationMs: number;
  readonly audioBytes: number;
  readonly finalCount: number;
}

/**
 * Typed callback. Failures before connection establishment are only expressed through `SpeechStream.ready` rejection.
 * Failed after completion is delivered only through `onError`. `onEnd` is called exactly once in any final state.
 */
export interface SpeechStreamHandlers {
  readonly onAudioProgress?: (event: SpeechAudioProgressEvent) => void;
  readonly onPartial?: (event: SpeechPartialEvent) => void;
  readonly onFinal?: (event: SpeechFinalEvent) => void;
  readonly onError?: (error: SpeechError) => void;
  readonly onEnd?: (summary: SpeechStreamSummary) => void;
}

export interface SpeechStream {
  readonly supportsAudioProgress: boolean;
  /** After the provider connection and initialization are completed, resolve; the product must not claim voice functionality to be active at this time. */
  readonly ready: Promise<void>;
  /**
   * Submit consecutive Ogg Opus encoded blocks; the product is responsible for encoding in advance, and all final pages must be submitted before completion.
   * submittedAudioMs represents the total duration of PCM data submitted to the encoder by the product, used for processing progress verification.
   * Return false after finishing, reaching a final state, or encountering a queue overflow, and still deliver specific faults in the format of `ready`/`onError`.
   */
  sendAudio(frame: Uint8Array, submittedAudioMs?: number): boolean;
  /**
   * One-shot completion barrier: Empty the audio, execute the provider's finalize protocol, deliver everything in one go.
   * Idempotent; returns the first Promise after repeated calls. Aborts the current stream when timeout occurs, without faking a final state.
   */
  finish(timeoutMs: number): Promise<SpeechFinishResult>;
  /** Stop sending and close the connection immediately without waiting for a final event. */
  abort(): void;
}
