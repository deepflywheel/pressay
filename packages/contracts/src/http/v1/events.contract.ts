import { RUN_DIAGNOSTICS_SCHEMA } from '../../common/run-diagnostics.js';
import { z } from 'zod';
import { withContractFieldInvariant } from '../../common/field-semantics.js';

import { CLIENT_PLATFORM_SCHEMA } from '../../common/commerce.js';
import { SPEECH_TICKET } from '../../common/run-phase.generated.js';
import { SPEECH_RUN_MODE_SCHEMA } from '../../common/speech.js';
import { SPEECH_PROVIDER_ID_SCHEMA } from '../../common/speech-policy.js';
import {
  defineEndpointContract,
  NO_CONTENT_RESPONSE_SCHEMA,
  REQUEST_BODY_LIMIT,
  type EndpointMeta,
  type InferEndpointBody,
} from '../../common/endpoint.js';

/* -------------------------------------------------------------------------- */
/* POST /v1/events — Limited Product Events                     */
/* -------------------------------------------------------------------------- */

export const CREATE_CLIENT_EVENT_ENDPOINT = {
  key: 'events.create',
  method: 'POST',
  path: '/v1/events',
  auth: 'bearer-session',
  idempotent: true,
  maxBodyBytes: REQUEST_BODY_LIMIT.compact,
  summary: '记录不含正文、音频与宿主内容的有限产品事件。',
} as const satisfies EndpointMeta;

/**
 * Each event comes with an envelope. The event name already states "what the result is":
 * `run_editable_inserted` Should only be written into the target.
 * So there is no `outcome` on the wire—something that can be inferred from the name should not be sent again by the client.
 * A single issuance can lead to inconsistencies between the two parties, and when there are discrepancies, no one knows which version to trust.
 * Conversely, the targets that cannot be pushed and the delivery results must each have their own names, as described below.
 */
const CLIENT_EVENT_ENVELOPE = {
  /** Client-generated idempotent key. Retries with the same id without adding a second line. */
  eventId: z.guid(),
  platform: CLIENT_PLATFORM_SCHEMA,
  clientVersion: z.string().min(1).max(32),
} as const;

/** Guidance, initial use, and activity: Only the fact that it has occurred exists, without any additional dimensions. */
export const CLIENT_EVENT_PLAIN_BODY_SCHEMA = z
  .object({
    ...CLIENT_EVENT_ENVELOPE,
    name: z.enum(['onboarding_started', 'onboarding_completed', 'first_run', 'app_active']),
  })
  .strict();

/**
 * Run final state: Distinguishes between writing to the edit area, clipboard, history, and delivery outside the edit area. Can carry the end shortcut key to the delivery time.
 */
export const PRODUCT_MODE_SCHEMA = z.enum(['dictation', 'translation', 'command']);

export const ASR_FINISH_RESULT_SCHEMA = z.enum([
  'finalized',
  'closed',
  'timeout',
  'cancelled',
  'error',
]);
export const REALTIME_ASR_RESULT_SCHEMA = z.enum([
  'succeeded',
  'empty',
  'error',
  'timeout',
  'rejected',
  'incomplete',
  'cancelled',
  'superseded',
  'not_attempted',
]);
export const REALTIME_ASR_FAILURE_STEP_SCHEMA = z.enum([
  'prepare',
  'grant',
  'connect',
  'stream',
  'finish',
]);
export const FILE_ASR_FAILURE_STEP_SCHEMA = z.enum(['prepare', 'grant', 'request', 'complete']);
export const FILE_ASR_RESULT_SCHEMA = z.enum([
  'succeeded',
  'empty',
  'recording_empty',
  'recording_invalid',
  'timeout',
  'cancelled',
  'rejected',
  'unavailable',
  'error',
]);
export const SPEECH_ATTEMPT_SCHEMA = z
  .object({
    kind: z.enum([
      'ticket',
      'alternate',
      'reconnect',
      'warm',
      'warm_in_flight',
      'offline',
      'online',
      'file_prepare',
      'file_grant',
      'file_request',
      'file_complete',
      'file_ticket',
      'realtime',
      'text',
    ]),
    startMs: z.number().int().min(0).max(2147483647),
    durationMs: z.number().int().min(0).max(2147483647),
    stage: z.enum([
      'start',
      'dns',
      'tcp',
      'tls',
      'upgrade',
      'ready',
      'send',
      'response',
      'body',
      'stream',
      'finish',
      'done',
    ]),
    provider: z.enum(['soniox', 'bailian', 'elevenlabs']).optional(),
    error: z
      .enum([
        'ENOTFOUND',
        'EAI_AGAIN',
        'ECONNREFUSED',
        'ECONNRESET',
        'ENETUNREACH',
        'EHOSTUNREACH',
        'ETIMEDOUT',
        'EPIPE',
        'UND_ERR_CONNECT_TIMEOUT',
        'UND_ERR_HEADERS_TIMEOUT',
        'UND_ERR_BODY_TIMEOUT',
        'UND_ERR_SOCKET',
        'tls_error',
        'timeout',
        'cancelled',
        'http_error',
        'closed',
        'invalid_response',
        'unauthorized',
        'rate_limited',
        'unavailable',
        'audio_encoding_failed',
        'queue_overflow',
        'invalid_grant',
        'invalid_input',
        'create_unknown',
        'rejected',
        'unknown',
      ])
      .optional(),
    status: z.number().int().min(100).max(599).optional(),
    socketMs: z.number().int().min(0).max(2147483647).optional(),
    lookupMs: z.number().int().min(0).max(2147483647).optional(),
    connectMs: z.number().int().min(0).max(2147483647).optional(),
    secureMs: z.number().int().min(0).max(2147483647).optional(),
    sentMs: z.number().int().min(0).max(2147483647).optional(),
    headersMs: z.number().int().min(0).max(2147483647).optional(),
    readyMs: z.number().int().min(0).max(2147483647).optional(),
    firstAudioMs: z.number().int().min(0).max(2147483647).optional(),
    firstResponseMs: z.number().int().min(0).max(2147483647).optional(),
    lastProgressMs: z.number().int().min(0).max(2147483647).optional(),
    processedMs: z.number().int().min(0).max(2147483647).optional(),
    finishMs: z.number().int().min(0).max(2147483647).optional(),
    trigger: z
      .enum(['quota', 'grant', 'connect', 'gap', 'lag', 'stream', 'finish', 'race', 'deadline'])
      .optional(),
    pendingMs: z.number().int().min(0).max(2147483647).optional(),
    reused: z.boolean().optional(),
    truncated: z.boolean().optional(),
  })
  .strict();

// Transport milestones travel on terminal events, outside the cross-platform
// ASR summary copied between mobile keyboards and their host applications.
export const SPEECH_TRACE_SCHEMA = z.array(SPEECH_ATTEMPT_SCHEMA).min(1).max(16);
export type SpeechAttemptTiming = z.infer<typeof SPEECH_ATTEMPT_SCHEMA>;

export const CLIENT_ASR_DIAGNOSTIC_FIELDS = {
  runDiagnostics: RUN_DIAGNOSTICS_SCHEMA.extend({
    attempts: z
      .array(RUN_DIAGNOSTICS_SCHEMA.shape.attempts.unwrap().element.strict())
      .max(12)
      .optional(),
  })
    .strict()
    .optional()
    .catch(undefined),
  realtimeAsrResult: REALTIME_ASR_RESULT_SCHEMA.nullable().optional(),
  realtimeAsrFailureStep: REALTIME_ASR_FAILURE_STEP_SCHEMA.nullable().optional(),
  asrFinishWaitMs: z.number().int().min(0).max(2147483647).nullable().optional(),
  asrFinishResult: ASR_FINISH_RESULT_SCHEMA.nullable().optional(),
  fileAsrWaitMs: z.number().int().min(0).max(2147483647).nullable().optional(),
  fileAsrFailureStep: FILE_ASR_FAILURE_STEP_SCHEMA.nullable().optional(),
  fileAsrResult: FILE_ASR_RESULT_SCHEMA.nullable().optional(),
  /**
   * Client-perceived wait for this run's realtime ticket: from the first send to the settled answer, hedged resends
   * included. Null when the run took a ticket already held (warm slot) without a request, or never asked for one.
   * The sample that tunes the hedge delay (`SPEECH_TICKET.hedgeDelayMs`).
   */
  realtimeGrantWaitMs: z.number().int().min(0).max(2147483647).nullable().optional(),
  /** Ticket requests sent for this run (hedged resends included); null exactly when `realtimeGrantWaitMs` is. */
  realtimeGrantAttempts: z
    .number()
    .int()
    .min(1)
    .max(SPEECH_TICKET.maxAttempts)
    .nullable()
    .optional(),
} as const;
export const CLIENT_ASR_DIAGNOSTICS_SCHEMA = z.object(CLIENT_ASR_DIAGNOSTIC_FIELDS).strict();
export type ClientAsrDiagnostics = z.infer<typeof CLIENT_ASR_DIAGNOSTICS_SCHEMA>;

const CLIENT_EVENT_RUN_ENVELOPE = {
  speechTrace: SPEECH_TRACE_SCHEMA.nullable().optional(),
  ...CLIENT_ASR_DIAGNOSTIC_FIELDS,
  productMode: PRODUCT_MODE_SCHEMA.optional(),
  deliveryIntent: z.enum(['insert', 'replace']).optional(),
  ...CLIENT_EVENT_ENVELOPE,
  mode: SPEECH_RUN_MODE_SCHEMA,
  audioDurationMs: z.number().int().min(0).max(2147483647).nullable().optional(),
  fileAsrEnabled: z.boolean().optional(),
  startKeyPressedAt: z.string().datetime({ offset: true }).optional(),
  stopSentToFinalReceivedMs: z.number().int().min(0).max(2147483647).nullable().optional(),
  stopKeyToStopSentMs: z.number().int().min(0).max(2147483647).nullable().optional(),
  stopKeyToAsrFinishedMs: z.number().int().min(0).max(2147483647).nullable().optional(),
  asrFinishedToStopSentMs: z.number().int().min(0).max(2147483647).nullable().optional(),
  finalReceivedToDeliveryMs: z.number().int().min(0).max(2147483647).nullable().optional(),
  serverRunId: z.guid().nullable().optional(),
  stopKeyToDeliveryMs: z.number().int().min(0).max(2147483647).nullable().optional(),
} as const;

export const CLIENT_EVENT_FAILURE_REASON_SCHEMA = z.enum([
  'microphone_unavailable',
  'microphone_permission_denied',
  'notification_permission_denied',
  'capture_failed',
  'audio_encoding_failed',
  'network_unavailable',
  'service_unavailable',
  'quota_exhausted',
  'authentication_failed',
  'command_failed',
  'refinement_failed',
  'timeout',
  'delivery_in_flight',
  'clipboard_write_failed',
  'history_write_failed',
  'gesture_rejected',
  'input_blocked',
  'unknown',
]);
export type ClientEventFailureReason = z.infer<typeof CLIENT_EVENT_FAILURE_REASON_SCHEMA>;

export const CLIENT_EVENT_RUN_DELIVERY_BODY_SCHEMA = z
  .object({
    ...CLIENT_EVENT_RUN_ENVELOPE,
    dictationObservation: z.enum(['unmodified', 'modified']).optional(),
    name: z.enum([
      'run_editable_inserted',
      'run_editable_clipboard',
      'run_editable_history',
      'run_non_editable_clipboard',
      'run_non_editable_history',
    ]),
  })
  .strict();

export const CLIENT_EVENT_RUN_DELIVERY_FAILED_BODY_SCHEMA = z
  .object({
    ...CLIENT_EVENT_RUN_ENVELOPE,
    name: z.enum(['run_editable_failed', 'run_non_editable_failed']),
    reason: CLIENT_EVENT_FAILURE_REASON_SCHEMA,
  })
  .strict();

export const CLIENT_EVENT_RUN_OTHER_BODY_SCHEMA = z
  .object({
    ...CLIENT_EVENT_RUN_ENVELOPE,
    name: z.enum(['run_cancelled', 'run_empty']),
  })
  .strict();

export const CLIENT_EVENT_RUN_FAILED_BODY_SCHEMA = z
  .object({
    ...CLIENT_EVENT_RUN_ENVELOPE,
    name: z.literal('run_failed'),
    reason: CLIENT_EVENT_FAILURE_REASON_SCHEMA,
  })
  .strict();

/**
 * Real-time connection failed: The provider grant was received, but the connection failed before receiving the first identification or progress message from the provider.
 * It is not a run state; the server only counts alarms based on accounts, without saving the provider ID.
 */
export const CLIENT_EVENT_SPEECH_CONNECT_FAILED_BODY_SCHEMA = z
  .object({
    ...CLIENT_EVENT_ENVELOPE,
    name: z.literal('speech_connect_failed'),
    speechProvider: SPEECH_PROVIDER_ID_SCHEMA,
    reason: CLIENT_EVENT_FAILURE_REASON_SCHEMA,
  })
  .strict();

export const CREATE_CLIENT_EVENT_REQUEST_SCHEMA = withContractFieldInvariant(
  z
    .object({
      body: z.discriminatedUnion('name', [
        CLIENT_EVENT_PLAIN_BODY_SCHEMA,
        CLIENT_EVENT_RUN_DELIVERY_BODY_SCHEMA,
        CLIENT_EVENT_RUN_DELIVERY_FAILED_BODY_SCHEMA,
        CLIENT_EVENT_RUN_OTHER_BODY_SCHEMA,
        CLIENT_EVENT_RUN_FAILED_BODY_SCHEMA,
        CLIENT_EVENT_SPEECH_CONNECT_FAILED_BODY_SCHEMA,
      ]),
    })
    .strict()
    .superRefine(({ body: event }, ctx) => {
      if (
        'mode' in event &&
        event.productMode !== undefined &&
        (event.productMode === 'command' ? event.mode !== 'command' : event.mode !== 'dictation')
      ) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['body', 'productMode'],
          message: 'Product mode must match speech mode',
        });
      }
      if (
        'deliveryIntent' in event &&
        event.deliveryIntent !== undefined &&
        event.mode !== 'command'
      ) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['body', 'deliveryIntent'],
          message: 'Intent requires command',
        });
      }
      if (
        'dictationObservation' in event &&
        event.dictationObservation !== undefined &&
        (event.name !== 'run_editable_inserted' ||
          event.mode !== 'dictation' ||
          event.productMode === 'translation')
      ) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['body', 'dictationObservation'],
          message: 'Observation requires inserted dictation',
        });
      }
    }),
  'events.dictation-observation',
);

/**
 * All event names that can be reported by the client.
 *
 * The body's name is used to form the enumeration; the request body is used to determine the union, and the body is the only owner of the wire.
 * Generate an enumeration from the request body, and update the full set of client events when an event is added.
 */
export const CLIENT_EVENT_NAME_SCHEMA = z.enum([
  ...CLIENT_EVENT_PLAIN_BODY_SCHEMA.shape.name.options,
  ...CLIENT_EVENT_RUN_DELIVERY_BODY_SCHEMA.shape.name.options,
  ...CLIENT_EVENT_RUN_DELIVERY_FAILED_BODY_SCHEMA.shape.name.options,
  ...CLIENT_EVENT_RUN_OTHER_BODY_SCHEMA.shape.name.options,
  CLIENT_EVENT_RUN_FAILED_BODY_SCHEMA.shape.name.value,
  CLIENT_EVENT_SPEECH_CONNECT_FAILED_BODY_SCHEMA.shape.name.value,
]);
export type ClientEventName = z.infer<typeof CLIENT_EVENT_NAME_SCHEMA>;

export const createClientEventContract = defineEndpointContract({
  meta: CREATE_CLIENT_EVENT_ENDPOINT,
  request: CREATE_CLIENT_EVENT_REQUEST_SCHEMA,
  response: NO_CONTENT_RESPONSE_SCHEMA,
});
export type CreateClientEventBody = InferEndpointBody<typeof createClientEventContract>;
