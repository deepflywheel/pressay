import {
  API_ERROR_CODE_SCHEMA,
  ASR_FINISH_RESULT_SCHEMA,
  REALTIME_ASR_FAILURE_STEP_SCHEMA,
  REALTIME_ASR_RESULT_SCHEMA,
  SPEECH_FLOW_ERROR_REASON_SCHEMA,
  SPEECH_PROVIDER_SCHEMA,
  SPEECH_ATTEMPT_SCHEMA,
} from '@pressay/contracts';
import { z } from 'zod';

import type {
  VoiceFailureKind,
  VoiceRecoverySnapshot,
  VoiceRunResult,
} from '../../shared/ipc-contract.js';

export const VOICE_RUN_ID_SCHEMA = z.string().min(1).max(64);
const duration = z.number().finite().nonnegative();
const count = z.number().int().nonnegative();
const timestamp = z.number().finite().nullish();
const quality = z.enum(['formatted', 'raw_recovery', 'instruction']);
const serverRunId = VOICE_RUN_ID_SCHEMA.nullable();

export const VOICE_RECOVERY_SNAPSHOT_SCHEMA = z
  .object({
    runId: VOICE_RUN_ID_SCHEMA,
    serverRunId,
    rawText: z.string().max(200_000),
    runText: z.string().max(200_000),
    durationMs: duration,
    quality: z.literal('raw_recovery'),
  })
  .strict() satisfies z.ZodType<VoiceRecoverySnapshot>;

export const VOICE_RUN_RESULT_SCHEMA = z
  .object({
    runId: VOICE_RUN_ID_SCHEMA,
    serverRunId,
    transcript: z.string(),
    refinedText: z.string(),
    durationMs: duration,
    detectedLanguage: z.string().nullable(),
    wordCount: count.nullable(),
    quality: quality.optional(),
    purpose: z.enum(['dictation', 'discarded']).optional(),
    stopSentToFinalReceivedMs: timestamp,
    stopSentAt: timestamp,
    asrFinishedAt: timestamp,
    finalReceivedAt: timestamp,
    recoverySnapshot: VOICE_RECOVERY_SNAPSHOT_SCHEMA.optional(),
  })
  .strict() satisfies z.ZodType<VoiceRunResult>;

export const VOICE_FAILURE_KIND_SCHEMA = z.union([
  SPEECH_FLOW_ERROR_REASON_SCHEMA,
  API_ERROR_CODE_SCHEMA,
  z.enum([
    'dev_speech_not_configured',
    'connection_failed',
    'microphone_denied',
    'microphone_missing',
    'microphone_busy',
    'capture_failed',
    'recording_failed',
    'audio_encoding_failed',
  ]),
]) satisfies z.ZodType<VoiceFailureKind>;

const optionalProvider = z.enum(SPEECH_PROVIDER_SCHEMA.options).optional();
const frameCounts = { capturedFrames: count, acceptedFrames: count };

export const VOICE_RUNTIME_DIAGNOSTIC_SCHEMA = z.discriminatedUnion('event', [
  z.object({
    event: z.literal('realtime_asr_attempt'),
    attemptOnly: z.literal(true).optional(),
    step: REALTIME_ASR_FAILURE_STEP_SCHEMA.nullish(),
    result: REALTIME_ASR_RESULT_SCHEMA.optional(),
  }),
  z.object({
    event: z.literal('asr_finish_started'),
    finishBudgetMs: SPEECH_ATTEMPT_SCHEMA.shape.pendingMs,
    submittedAudioMs: SPEECH_ATTEMPT_SCHEMA.shape.pendingMs,
    pendingAudioMs: SPEECH_ATTEMPT_SCHEMA.shape.pendingMs,
  }),
  z.object({
    event: z.literal('asr_finish_attempt'),
    waitMs: duration,
    result: ASR_FINISH_RESULT_SCHEMA,
  }),
  z.object({
    event: z.literal('file_asr_started'),
    trigger: SPEECH_ATTEMPT_SCHEMA.shape.trigger,
    pendingMs: SPEECH_ATTEMPT_SCHEMA.shape.pendingMs,
  }),
  z.object({
    event: z.literal('text_socket'),
    state: z.enum(['starting', 'opened', 'sent', 'ready', 'closed', 'rejected', 'timeout']),
  }),
  z.object({ event: z.literal('file_asr_prepare_failed') }),
  z.object({
    event: z.literal('recovery_decision'),
    previewDeltaMs: count.optional(),
    previewShortened: z.boolean().optional(),
    gapMs: count.optional(),
    activeMs: count.optional(),
    stage: z.enum(['capture', 'connect', 'asr_stream', 'asr_finish', 'refine', 'reconnect']),
    reason: z.enum([
      'connect_failed',
      'send_rejected',
      'audio_mismatch',
      'internal_gap',
      'pending_preview',
      'missing_timing',
      'voiced_tail',
      'deadline_tail',
      'receipt_mismatch',
      'known_gap',
      'stream_lost',
      'finish_failed',
      'buffer_overflow',
      'reconnect_exhausted',
      'refine_timeout',
      'protocol_error',
      'server_rejected',
    ]),
    action: z.enum(['reconnect', 'truncate', 'raw_recovery', 'file_recovery', 'fail']),
    provider: optionalProvider,
    elapsedMs: duration,
    afterStop: z.boolean(),
    stableChars: count,
    ...frameCounts,
  }),
  z.object({
    event: z.literal('result_ready'),
    recoveryMatched: z.boolean().optional(),
    comparison: z
      .object({
        previousGap: z.boolean(),
        previousTail: z.boolean(),
        rejected: z.boolean(),
        gapStartMs: count,
        gapEndMs: count,
      })
      .optional(),
    recoveryDiff: z
      .object({
        digitsChanged: z.boolean(),
        negationChanged: z.boolean(),
        timeChanged: z.boolean(),
        inserted: count,
        deleted: count,
        replaced: count,
      })
      .optional(),
    source: z.enum(['server', 'local_raw']),
    quality,
    coverage: z.enum(['complete', 'partial', 'unknown']),
    provider: optionalProvider,
    elapsedMs: duration,
    stableChars: count,
    ...frameCounts,
  }),
  z.object({
    event: z.literal('connection_ready'),
    connection: z.enum(['pressay', 'asr']),
    elapsedMs: duration,
  }),
  z.object({
    event: z.literal('connections_ready'),
    elapsedMs: duration,
    queuedFrames: count,
    stopBeforeReady: z.boolean(),
  }),
  z.object({ event: z.literal('input_drained'), ...frameCounts }),
  z.object({
    event: z.literal('speech_end'),
    errorCode: z
      .enum([
        'invalid_config',
        'invalid_grant',
        'grant_unsupported',
        'unauthorized',
        'connect_timeout',
        'rate_limited',
        'unavailable',
        'audio_encoding_failed',
        'queue_overflow',
        'closed',
      ])
      .optional(),
    reason: z.enum(['finalized', 'closed', 'finish_timeout', 'aborted', 'error']),
    durationMs: duration,
    audioBytes: count,
    finalCount: count,
  }),
  z.object({
    event: z.literal('channel_lost'),
    reason: z.enum(['closed', 'error', 'retryable_error', 'offline']),
    afterStop: z.boolean(),
  }),
  z.object({
    event: z.literal('channel_reconnected'),
    attempt: count,
    outageMs: duration,
    replayedFinals: count,
    afterStop: z.boolean(),
  }),
  z.object({
    event: z.literal('speech_stream_lost'),
    reason: z.enum(['error', 'offline']),
    queuedFrames: count,
  }),
  z.object({ event: z.literal('network_changed'), online: z.boolean() }),
  z.object({
    event: z.literal('speech_stream_reconnected'),
    attempt: count,
    gapMs: duration,
    queuedFrames: count,
  }),
]);
