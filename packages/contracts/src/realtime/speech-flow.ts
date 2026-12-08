import { SPEECH_FLOW_FINALIZATION_GRACE_MS } from '../common/speech-fallback.js';
import { z } from 'zod';
import type { SpeechProviderId } from '../common/speech-policy.js';
import { TRANSLATION_LANGUAGE_SCHEMA } from '../common/auth-session.js';
import { WIRE_CONTEXT_SCHEMA } from '../common/dictation-context.js';

import { SPEECH_RUN_CONFIG_SCHEMA } from '../common/speech.js';
import { withContractFieldInvariant } from '../common/field-semantics.js';
import {
  SPEECH_FLOW_SEGMENTED_SHORT_RECORDING_MS,
  SPEECH_FLOW_SEGMENTED_SHORT_ASR_MS,
  SPEECH_FLOW_SEGMENTED_LONG_ASR_MS,
  SPEECH_FLOW_SEGMENTED_REFINE_TIMEOUT_MS,
} from '../common/run-phase.generated.js';
export {
  SPEECH_FLOW_SEGMENTED_SHORT_RECORDING_MS,
  SPEECH_FLOW_SEGMENTED_SHORT_ASR_MS,
  SPEECH_FLOW_SEGMENTED_LONG_ASR_MS,
  SPEECH_FLOW_SEGMENTED_REFINE_TIMEOUT_MS,
};

/**
 * Real-time Voice Communication Protocol.
 *
 * One connection = one speech run. The client sends a `start` declaration to configure the writing.
 * Then send the transcription event unrelated to the provider, and finally send `stop`. The server streams back on the same connection first.
 * `transcript` Compare with the authoritative draft snapshot, then return to the final state `refined`.
 *
 * The original audio only goes through a Provider-Direct connection from the client to the ASR provider, and does not fall under this agreement.
 */

/** Parameterized path for route registration; `runId` is issued by `POST /v1/speech/runs` when creating a run. */
export const SPEECH_RUN_CHANNEL_ROUTE = '/ws/speech/runs/:runId';

/** The path for a single run; isomorphic to the `channelPath` field used to create responses. */
export function speechRunChannelPath(runId: string): string {
  return `/ws/speech/runs/${runId}`;
}

/* ------------------------------- Client → Server ------------------------------- */

/**
 * The configuration for this run must be the first message connected.
 * The original fields and behaviors remain compatible. Segmented fields are only used for tickets with negotiated capabilities.
 */
export const SPEECH_FLOW_START_SCHEMA = z
  .object({
    type: z.literal('start'),
    config: SPEECH_RUN_CONFIG_SCHEMA,
  })
  .strict();

export const SPEECH_FLOW_STOP_SCHEMA = z
  .object({
    type: z.literal('stop'),
    outputLanguage: TRANSLATION_LANGUAGE_SCHEMA.optional(),
    completion: z.enum(['finalized', 'deadline']).optional(),
    pendingText: z.string().max(20_000).optional(),
  })
  .strict();

export const SPEECH_FLOW_RECORDING_STOPPED_SCHEMA = z
  .object({
    type: z.literal('recording_stopped'),
    retargetedPrefix: z.string().max(100_000).optional(),
    outputLanguage: TRANSLATION_LANGUAGE_SCHEMA.optional(),
  })
  .strict();

/** The first frame of real audio has been accepted by the provider connection; the server fails to close the ASR cost accordingly. */
export const SPEECH_FLOW_ASR_STARTED_SCHEMA = z.object({ type: z.literal('asr_started') }).strict();

/** Cancel mid-speech: The server immediately terminates the text channel without generating any command pattern results. */
export const SPEECH_FLOW_CANCEL_SCHEMA = z.object({ type: z.literal('cancel') }).strict();

export const SPEECH_FLOW_TRANSCRIPT_PARTIAL_SCHEMA = z
  .object({
    type: z.literal('transcript_partial'),
    text: z.string().max(20_000),
    startMs: z.number().nonnegative().optional(),
    endMs: z.number().nonnegative().optional(),
  })
  .strict();

export const SPEECH_FLOW_TRANSCRIPT_FINAL_SCHEMA = z
  .object({
    type: z.literal('transcript_final'),
    text: z.string().max(20_000),
    language: z.string().max(20).optional(),
    startMs: z.number().nonnegative().optional(),
    endMs: z.number().nonnegative().optional(),
  })
  .strict();

/** Only one additional desktop instance; the target identity remains only a client, with the connection having a run identity. */
export const SPEECH_FLOW_CONTEXT_UPDATE_SCHEMA = z
  .object({
    type: z.literal('context_update'),
    revision: z.literal(2),
    context: WIRE_CONTEXT_SCHEMA,
  })
  .strict();

export const SPEECH_FLOW_CLIENT_MESSAGE_SCHEMA = z.discriminatedUnion('type', [
  SPEECH_FLOW_START_SCHEMA,
  SPEECH_FLOW_CONTEXT_UPDATE_SCHEMA,
  SPEECH_FLOW_ASR_STARTED_SCHEMA,
  SPEECH_FLOW_STOP_SCHEMA,
  SPEECH_FLOW_RECORDING_STOPPED_SCHEMA,
  SPEECH_FLOW_CANCEL_SCHEMA,
  SPEECH_FLOW_TRANSCRIPT_PARTIAL_SCHEMA,
  SPEECH_FLOW_TRANSCRIPT_FINAL_SCHEMA,
]);
export type SpeechFlowClientMessage = z.infer<typeof SPEECH_FLOW_CLIENT_MESSAGE_SCHEMA>;

/* ------------------------------- Server → Client ------------------------------- */

/** Pressay text channel is ready; the audio channel is directly connected to the ASR provider by the client. */
export const SPEECH_FLOW_READY_SCHEMA = z.object({ type: z.literal('ready') });

/**
 * Real-time transcription. The two paragraphs of text do not overlap: `committedText` represents the confirmed cumulative full text, and `pendingText` represents the unsteady tail;
 * The client only concatenates, not slices. In the era of slicing and merging at three ends, if one thing is written incorrectly, the confirmed text will be displayed repeatedly.
 */
export const SPEECH_FLOW_TRANSCRIPT_SCHEMA = z.object({
  type: z.literal('transcript'),
  committedText: z.string(),
  pendingText: z.string(),
  /** Language identified for the segment to be determined this time. */
  language: z.string().max(20).optional(),
});

/** Audio processing completed, rewriting begins. The client will then switch the floating bar to 'Processing'. */
export const SPEECH_FLOW_REFINING_SCHEMA = z.object({ type: z.literal('refining') });

/**
 * Server-side authoritative draft snapshot. Internal patches never cross the server boundary; clients only use monotonic revisions.
 * Overall replacement. acceptedRawChars is used to continue displaying the tail of the ASR that has not yet entered the snapshot as being in processing.
 */
export const SPEECH_FLOW_DRAFT_SNAPSHOT_SCHEMA = z.object({
  type: z.literal('draft_snapshot'),
  revision: z.number().int().positive(),
  formattedText: z.string(),
  acceptedRawChars: z.number().int().nonnegative(),
  rest: z.string().optional(),
  quality: z.enum(['formatted', 'raw_recovery']),
});

/** Final state result. */
export const SPEECH_FLOW_REFINED_SCHEMA = z.object({
  type: z.literal('refined'),
  /**
   * Final draft text. If the model fails hard, `quality` becomes `raw_recovery`, and at this point, it is the original transcription itself.
   * This will cause the client to write "which one" again as a backup, and also return the previously resolved noise.
   */
  // A blank final draft is not a success: Without voice, it can only proceed to `error/no_speech_detected`. If there is already a transcription, it indicates a protocol failure.
  // Refine does not perform the trim conversion to prevent the contract layer from arbitrarily rewriting the beginning and end of the text; it only verifies the existence of visible content.
  refinedText: withContractFieldInvariant(
    z.string().refine((value) => value.trim().length > 0, 'refinedText must contain visible text'),
    'speech.no-empty-refined',
  ),
  detectedLanguage: z.string().max(20).nullable(),
  wordCount: z.number().int().nonnegative(),
  /** raw_recovery is only used for content preservation in the event of a model hard failure and should not be counted as a normal completion; instruction is the run mode of the directive, which is a unorganized transcription. */
  quality: z.enum(['formatted', 'raw_recovery', 'instruction']),
});

export const SPEECH_FLOW_ERROR_REASON_SCHEMA = z.enum([
  'unauthorized',
  'invalid_message',
  'upstream_unavailable',
  'no_speech_detected',
  'internal_error',
]);
export type SpeechFlowErrorReason = z.infer<typeof SPEECH_FLOW_ERROR_REASON_SCHEMA>;

export const SPEECH_FLOW_ERROR_SCHEMA = z.object({
  type: z.literal('error'),
  reason: SPEECH_FLOW_ERROR_REASON_SCHEMA,
  message: z.string(),
  /** When true, users can create a new run for retrying; the current run will never be resumed or switched to a different provider. */
  retryable: z.boolean(),
});

export const SPEECH_FLOW_SERVER_MESSAGE_SCHEMA = z.discriminatedUnion('type', [
  SPEECH_FLOW_READY_SCHEMA,
  SPEECH_FLOW_TRANSCRIPT_SCHEMA,
  SPEECH_FLOW_REFINING_SCHEMA,
  SPEECH_FLOW_DRAFT_SNAPSHOT_SCHEMA,
  SPEECH_FLOW_REFINED_SCHEMA,
  SPEECH_FLOW_ERROR_SCHEMA,
]);
export type SpeechFlowServerMessage = z.infer<typeof SPEECH_FLOW_SERVER_MESSAGE_SCHEMA>;

/**
 * WebSocket status code when the server actively closes: always 1000.
 *
 * The error semantics are only carried by `error.reason`. The close code no longer encodes the second set of meanings; using a close code without a code will cause issues for the client.
 * Referring to 1005 (RFC 6455 §7.1.5), it is stated that "no one has stated the reason" and this is not a dependable convention.
 */
export const SPEECH_FLOW_CLOSE_CODE = 1000;

/** After successful upgrade, wait for the first `start`. If the timeout occurs, terminate in order, and the connection should not be left hanging indefinitely. */
export const SPEECH_FLOW_START_TIMEOUT_MS = 10_000;

/** Target duration of audio per frame on the client side. A 20ms frame balances latency and the number of packets. */
export const SPEECH_FLOW_AUDIO_FRAME_MS = 20;

/** `T_confirm` is the hard upper limit for this short-term bill, shared by every hedged attempt (`hedgeTicketRequest`). */
export const SPEECH_FLOW_TICKET_TIMEOUT_MS = SPEECH_TICKET.timeoutMs;

/** Establish a hard upper limit for dual connection after the ticket is ready; during this period, compliant audio must remain entirely in local memory. */
export const SPEECH_FLOW_CONNECT_TIMEOUT_MS = SPEECH_TICKET.connectTimeoutMs;

/** Reserve part of the existing connection budget for the alternate provider. */
export function awaitPrimarySpeechReady<T>(
  ready: Promise<T>,
  remainingMs: number,
  provider?: SpeechProviderId,
): Promise<T> {
  const halfBudgetMs = Math.max(0, Math.min(SPEECH_FLOW_CONNECT_TIMEOUT_MS, remainingMs) / 2);
  const timeoutMs =
    provider === 'soniox'
      ? Math.min(halfBudgetMs, SPEECH_TICKET.sonioxPrimaryConnectTimeoutMs)
      : halfBudgetMs;
  let timer: ReturnType<typeof setTimeout>;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(Object.assign(new Error('ASR handshake timed out'), { name: 'TimeoutError' })),
      timeoutMs,
    );
  });
  return Promise.race([ready, timeout]).finally(() => clearTimeout(timer));
}

/** The complete hard limit for buffer overwriting before connection and double connection cannot overflow before timeout. */
export const SPEECH_FLOW_PRE_READY_AUDIO_MAX_MS =
  SPEECH_FLOW_TICKET_TIMEOUT_MS + SPEECH_FLOW_CONNECT_TIMEOUT_MS;

/**
 * Wait for the provider to complete the final and finalized hard upper limit after submitting the last frame.
 *
 * Long recording tests have shown that some providers' long connections can exceed the original short timeout; this is the maximum failure limit rather than
 * Normal wait, normal conclusion will return immediately. It's better to wait for a complete final result rather than discarding long oral explanations.
 */
export const SPEECH_FLOW_ASR_FINISH_TIMEOUT_MS = 12_000;

/** Raw ASR audio timestamps with real blank splits and no punctuation. */
export const SPEECH_FLOW_DRAFT_SPEECH_GAP_MS = 550;

/** Merge short debounce of adjacent ASR final results; the state machine continues to merge backlog when the model is slower than speech speed. */
export const SPEECH_FLOW_DRAFT_DEBOUNCE_MS = 180;

/** Hard fallback without a proper pause; the Raw data is displayed in real-time, without splitting the sentence into two parts using a short clock. */
export const SPEECH_FLOW_DRAFT_MAX_BATCH_MS = 15_000;

/**
 * The minimum batch size for pauses and segmentation is the duration limit, not the number of characters—the number of characters is not comparable across different text systems.
 * Lower limit follows limited context round measurement round-trip delay (× safety factor), constrained between [MIN, MAX]: the model is close to fast
 * Sentence rhythm, slow batches automatically increase in size; the hard upper limit on call frequency is always guaranteed by the serial single in transit structure.
 */
export const SPEECH_FLOW_DRAFT_MIN_BATCH_FLOOR_MS = 2_000;
export const SPEECH_FLOW_DRAFT_MAX_BATCH_FLOOR_MS = 5_000;
export const SPEECH_FLOW_DRAFT_BATCH_LATENCY_FACTOR = 1.5;

/** If the final state result is still not received after this duration, the client should terminate the current run and prompt for a retry. */
export const SPEECH_FLOW_REFINE_TIMEOUT_MS = 20_000;

/** The model hard timeout is shared among three parties during segmented oral narration and translation; after the timeout, the server handles the situation independently using the original text as a backup. */
export const SPEECH_FLOW_SEGMENT_MODEL_TIMEOUT_MS = 5_000;

/**
 * Final state watchdog after issuing `stop`. The segmentation is only used for oral narration and translation; the end loop of the old process (including command transcription) can last up to 15 seconds, and the general value is retained.
 * The execution of the command is not in this session; it is subject to the request timeout and execution limit of the HTTP command.
 */
export function speechTerminalTimeoutMs(segmented: boolean): number {
  return segmented ? SPEECH_FLOW_SEGMENTED_REFINE_TIMEOUT_MS : SPEECH_FLOW_REFINE_TIMEOUT_MS;
}

/** The maximum duration of a single speech run; cross-end values are generated simultaneously by the run-phase generator. */
export {
  SPEECH_FLOW_MAX_RUN_MS,
  SPEECH_FLOW_URGENT_COUNTDOWN_MS,
  SPEECH_FLOW_WARNING_AT_MS,
} from '../common/run-phase.generated.js';
import { SPEECH_FLOW_MAX_RUN_MS, SPEECH_TICKET } from '../common/run-phase.generated.js';

/**
 * The provider connection budget also needs to cover boundary audio, scheduling drift, and finalization; it does not include the user's recorded duration.
 * If it directly equals the recording limit, a valid full-time narration will be closed by the provider within the deadline before finish.
 */
export const SPEECH_FLOW_PROVIDER_SESSION_MAX_MS =
  SPEECH_FLOW_MAX_RUN_MS + SPEECH_FLOW_FINALIZATION_GRACE_MS;
export { SPEECH_FLOW_FINALIZATION_GRACE_MS } from '../common/speech-fallback.js';

/** Continuing from the cursor position in the original text, only the first sentence that crosses the cursor needs to have the submitted prefix removed. */
export function unacceptedTranscript<T extends { text: string }>(
  finals: readonly T[],
  acceptedRawChars: number,
): T[] {
  const pending: T[] = [];
  let remaining = acceptedRawChars;
  for (const final of finals) {
    if (remaining >= final.text.length) {
      remaining -= final.text.length;
    } else {
      pending.push(remaining ? { ...final, text: final.text.slice(remaining) } : final);
      remaining = 0;
    }
  }
  return pending;
}

export function segmentedAsrRemainingMs(recordingMs: number, elapsedSinceStopMs: number): number {
  const budget =
    recordingMs < SPEECH_FLOW_SEGMENTED_SHORT_RECORDING_MS
      ? SPEECH_FLOW_SEGMENTED_SHORT_ASR_MS
      : SPEECH_FLOW_SEGMENTED_LONG_ASR_MS;
  return Math.max(0, Math.ceil(budget - elapsedSinceStopMs));
}
