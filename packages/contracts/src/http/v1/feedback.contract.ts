import { FEEDBACK_DIAGNOSTICS_SCHEMA } from '../../common/run-diagnostics.js';
import { z } from 'zod';
import { maxUtf16Length } from '../../common/utf16-length.js';

import { DISPLAY_LOCALE_SCHEMA } from '../../common/auth-session.js';
import { CLIENT_PLATFORM_SCHEMA } from '../../common/commerce.js';
import {
  defineEndpointContract,
  EMPTY_REQUEST_SCHEMA,
  NO_CONTENT_RESPONSE_SCHEMA,
  REQUEST_BODY_LIMIT,
  type EndpointMeta,
  type InferEndpointBody,
  type InferEndpointResponse,
} from '../../common/endpoint.js';
import { DICTATION_CONTEXT_SCHEMA, WIRE_CONTEXT_SCHEMA } from '../../common/dictation-context.js';
import { SPEECH_RECORDING_MAX_AUDIO_BYTES } from '../../common/run-phase.generated.js';

/* -------------------------------------------------------------------------- */
/* Historical Record Feedback                                    */
/* -------------------------------------------------------------------------- */

/** Maximum feedback text length, calculated in UTF-16 characters after trimming; client form shared between client and server. */
export const FEEDBACK_MESSAGE_MAX_LENGTH = 2000;
/** Upper limit of attached text; exceeding the limit will be truncated by the client, and the server will not truncate it for you. */
export const FEEDBACK_ENTRY_TEXT_MAX_LENGTH = 20_000;
export const FEEDBACK_ENTRY_INSTRUCTION_MAX_LENGTH = 2000;
/** The maximum recording size is the same as the safe size of the compressed files for local recordings. */
export const FEEDBACK_AUDIO_MAX_BYTES = SPEECH_RECORDING_MAX_AUDIO_BYTES;
export const FEEDBACK_AUDIO_CONTENT_TYPE = 'audio/ogg';

/** The local recording status corresponding to the attached record; the semantic manifest of the locally stored recordings. */
export const FEEDBACK_RECORDING_SCHEMA = z.object({
  state: z.enum(['capturing', 'sealed', 'incomplete', 'recovered']),
  noSpeech: z.boolean().nullable(),
  cancelled: z.boolean().nullable(),
});

/**
 * The attached record is based on the context obtained during the oral narration: fields, meanings, and the maximum length limit, which serves as corroborative evidence for the oral narration (common/dictation-context.ts).
 * The client retrieves the historical rows from the local machine as is; items exceeding the limit are truncated by the client before being sent, and the server does not perform any truncation.
 * Here is a loose shape that can be reused on the response side, while the request side is tightened to strict.
 */
export const FEEDBACK_CONTEXT_SCHEMA = DICTATION_CONTEXT_SCHEMA.extend({
  input: DICTATION_CONTEXT_SCHEMA.shape.input.unwrap().strip().optional(),
}).strip();
export type FeedbackContext = z.infer<typeof FEEDBACK_CONTEXT_SCHEMA>;

/** A local historical record attached; items that cannot be retrieved from one end result in null. */
export const FEEDBACK_ENTRY_SCHEMA = z.object({
  diagnostics: FEEDBACK_DIAGNOSTICS_SCHEMA,
  id: z.string().min(1).max(64),
  recordingId: z.guid().nullable(),
  mode: z.enum(['dictation', 'command']).nullable(),
  inputMode: z.enum(['dictation', 'translation', 'command']).nullable(),
  status: z.enum(['inserted', 'copied', 'closed', 'failed']).nullable(),
  delivery: z.enum(['replace', 'insert']).nullable(),
  text: z.string().max(FEEDBACK_ENTRY_TEXT_MAX_LENGTH),
  transcript: z.string().max(FEEDBACK_ENTRY_TEXT_MAX_LENGTH).nullable(),
  original: z.string().max(FEEDBACK_ENTRY_TEXT_MAX_LENGTH).nullable(),
  instruction: z.string().max(FEEDBACK_ENTRY_INSTRUCTION_MAX_LENGTH).nullable(),
  appName: z.string().max(200).nullable(),
  /** Oral context at the time of speaking; the record is null when the context is not saved (old records, instructions, lines created from file restoration). */
  context: FEEDBACK_CONTEXT_SCHEMA.nullable(),
  detectedLanguage: z.string().max(32).nullable(),
  durationMs: z.number().int().nonnegative(),
  wordCount: z.number().int().nonnegative(),
  createdAt: z.string().datetime(),
  asrComplete: z.boolean().nullable(),
  recording: FEEDBACK_RECORDING_SCHEMA.nullable(),
});
export type FeedbackEntry = z.infer<typeof FEEDBACK_ENTRY_SCHEMA>;

/** Client environment at the time of sending. */
export const FEEDBACK_ENVIRONMENT_SCHEMA = z.object({
  platform: CLIENT_PLATFORM_SCHEMA,
  clientVersion: z.string().min(1).max(32),
  osVersion: z.string().min(1).max(64),
  deviceModel: z.string().min(1).max(128).nullable(),
  locale: DISPLAY_LOCALE_SCHEMA,
  microphoneName: z.string().min(1).max(200).nullable(),
  microphonePermission: z.enum(['granted', 'denied', 'restricted', 'not-determined']).nullable(),
  accessibilityPermission: z.boolean().nullable(),
  keyboardEnabled: z.boolean().nullable(),
  keyboardFullAccess: z.boolean().nullable(),
});
export type FeedbackEnvironment = z.infer<typeof FEEDBACK_ENVIRONMENT_SCHEMA>;

/** One-time recording upload authorization: The client sends a PUT request to `url`, with the request body containing the original audio file bytes. */
export const FEEDBACK_AUDIO_UPLOAD_SCHEMA = z.object({
  url: z.string().url(),
  contentType: z.literal(FEEDBACK_AUDIO_CONTENT_TYPE),
  expiresAt: z.string().datetime(),
});
export type FeedbackAudioUpload = z.infer<typeof FEEDBACK_AUDIO_UPLOAD_SCHEMA>;

/** Feedback capabilities provided with `GET /v1/me`; enabled stays true for older clients. Only attachments depend on storage. */
export const FEEDBACK_CAPABILITIES_SCHEMA = z.object({
  diagnostics: z.boolean().optional(),
  enabled: z.boolean(),
  audio: z.boolean(),
  maxAudioBytes: z.number().int().positive(),
});
export type FeedbackCapabilities = z.infer<typeof FEEDBACK_CAPABILITIES_SCHEMA>;

export const CREATE_FEEDBACK_ENDPOINT = {
  key: 'feedback.create',
  method: 'POST',
  path: '/v1/feedback',
  auth: 'bearer-session',
  idempotent: true,
  maxBodyBytes: REQUEST_BODY_LIMIT.feedbackWithContext,
  summary: '保存当前账户针对一条本机历史记录主动发送的反馈。',
} as const satisfies EndpointMeta;

export const CREATE_FEEDBACK_REQUEST_SCHEMA = z
  .object({
    body: z
      .object({
        feedbackId: z.guid(),
        message: z.string().trim().min(1).check(maxUtf16Length(FEEDBACK_MESSAGE_MAX_LENGTH)),
        // The response side (Admin details) reuses the same set of basic shapes and does not use strict; the request side tightens up layer by layer here.
        entry: FEEDBACK_ENTRY_SCHEMA.extend({
          context: WIRE_CONTEXT_SCHEMA.nullable(),
          recording: FEEDBACK_RECORDING_SCHEMA.strict().nullable(),
        }).strict(),
        environment: FEEDBACK_ENVIRONMENT_SCHEMA.strict(),
        /** Number of bytes in the audio file when the recording is attached; null when there is no available local recording or the server does not accept recordings. */
        audioBytes: z.number().int().min(1).max(FEEDBACK_AUDIO_MAX_BYTES).nullable(),
      })
      .strict(),
  })
  .strict();

export const CREATE_FEEDBACK_RESPONSE_SCHEMA = z.object({
  audioUpload: FEEDBACK_AUDIO_UPLOAD_SCHEMA.nullable(),
});

export const createFeedbackContract = defineEndpointContract({
  meta: CREATE_FEEDBACK_ENDPOINT,
  request: CREATE_FEEDBACK_REQUEST_SCHEMA,
  response: CREATE_FEEDBACK_RESPONSE_SCHEMA,
});
export type CreateFeedbackBody = InferEndpointBody<typeof createFeedbackContract>;
export type CreateFeedbackResponse = InferEndpointResponse<typeof createFeedbackContract>;

export const CONFIRM_FEEDBACK_AUDIO_ENDPOINT = {
  key: 'feedback.audio.confirm',
  method: 'POST',
  path: '/v1/feedback/:feedbackId/audio',
  auth: 'bearer-session',
  idempotent: true,
  maxBodyBytes: REQUEST_BODY_LIMIT.none,
  summary: '确认该反馈的录音已上传完成。',
} as const satisfies EndpointMeta;

export const CONFIRM_FEEDBACK_AUDIO_REQUEST_SCHEMA = z
  .object({
    params: z.object({ feedbackId: z.guid() }).strict(),
  })
  .strict();
export const confirmFeedbackAudioContract = defineEndpointContract({
  meta: CONFIRM_FEEDBACK_AUDIO_ENDPOINT,
  request: CONFIRM_FEEDBACK_AUDIO_REQUEST_SCHEMA,
  response: NO_CONTENT_RESPONSE_SCHEMA,
});

/* -------------------------------------------------------------------------- */
/* Admin Feedback                                */
/* -------------------------------------------------------------------------- */

export const FEEDBACK_AUDIO_STATE_SCHEMA = z.enum(['none', 'pending', 'attached']);
export type FeedbackAudioState = z.infer<typeof FEEDBACK_AUDIO_STATE_SCHEMA>;
export const FEEDBACK_STATUS_SCHEMA = z.enum(['open', 'resolved']);
export type FeedbackStatus = z.infer<typeof FEEDBACK_STATUS_SCHEMA>;

/** Number of entries on the list page; strictly aligned with `admin feedback API`. */
export const ADMIN_FEEDBACK_PAGE_SIZE = 50;

export const ADMIN_FEEDBACK_SUMMARY_SCHEMA = z.object({
  id: z.guid(),
  createdAt: z.string().datetime(),
  email: z.string().email(),
  platform: CLIENT_PLATFORM_SCHEMA,
  clientVersion: z.string(),
  mode: z.enum(['dictation', 'translation', 'command']).nullable(),
  entryStatus: z.enum(['inserted', 'copied', 'closed', 'failed']).nullable(),
  message: z.string(),
  audioState: FEEDBACK_AUDIO_STATE_SCHEMA,
  status: FEEDBACK_STATUS_SCHEMA,
});
export type AdminFeedbackSummary = z.infer<typeof ADMIN_FEEDBACK_SUMMARY_SCHEMA>;

export const ADMIN_FEEDBACK_SCHEMA = ADMIN_FEEDBACK_SUMMARY_SCHEMA.extend({
  linkedDiagnostics: FEEDBACK_DIAGNOSTICS_SCHEMA,
  entry: FEEDBACK_ENTRY_SCHEMA,
  environment: FEEDBACK_ENVIRONMENT_SCHEMA,
  audioBytes: z.number().int().positive().nullable(),
  expiresAt: z.string().datetime(),
  resolvedAt: z.string().datetime().nullable(),
  resolvedByEmail: z.string().email().nullable(),
});
export type AdminFeedback = z.infer<typeof ADMIN_FEEDBACK_SCHEMA>;

export const LIST_ADMIN_FEEDBACK_ENDPOINT = {
  key: 'admin.feedback.list',
  method: 'GET',
  path: '/v1/admin/feedback',
  auth: 'admin-session',
  idempotent: true,
  maxBodyBytes: REQUEST_BODY_LIMIT.none,
  summary: '按提交时刻倒序分页返回用户反馈。',
} as const satisfies EndpointMeta;

export const ADMIN_FEEDBACK_QUERY_SCHEMA = z
  .object({
    status: z.enum(['open', 'resolved', 'all']).default('open'),
    platform: CLIENT_PLATFORM_SCHEMA.optional(),
    before: z.string().datetime().optional(),
  })
  .strict();
export type AdminFeedbackQuery = z.infer<typeof ADMIN_FEEDBACK_QUERY_SCHEMA>;

export const LIST_ADMIN_FEEDBACK_RESPONSE_SCHEMA = z.object({
  items: z.array(ADMIN_FEEDBACK_SUMMARY_SCHEMA).max(ADMIN_FEEDBACK_PAGE_SIZE),
  openCount: z.number().int().nonnegative(),
  nextBefore: z.string().datetime().nullable(),
});
export const listAdminFeedbackContract = defineEndpointContract({
  meta: LIST_ADMIN_FEEDBACK_ENDPOINT,
  request: z.object({ query: ADMIN_FEEDBACK_QUERY_SCHEMA.optional() }).strict(),
  response: LIST_ADMIN_FEEDBACK_RESPONSE_SCHEMA,
});
export type ListAdminFeedbackResponse = InferEndpointResponse<typeof listAdminFeedbackContract>;

export const GET_ADMIN_FEEDBACK_ENDPOINT = {
  key: 'admin.feedback.get',
  method: 'GET',
  path: '/v1/admin/feedback/:feedbackId',
  auth: 'admin-session',
  idempotent: true,
  maxBodyBytes: REQUEST_BODY_LIMIT.none,
  summary: '返回一条反馈的全部随附内容。',
} as const satisfies EndpointMeta;

export const getAdminFeedbackContract = defineEndpointContract({
  meta: GET_ADMIN_FEEDBACK_ENDPOINT,
  request: EMPTY_REQUEST_SCHEMA,
  response: ADMIN_FEEDBACK_SCHEMA,
});

export const REPLACE_ADMIN_FEEDBACK_STATUS_ENDPOINT = {
  key: 'admin.feedback.status.replace',
  method: 'PUT',
  path: '/v1/admin/feedback/:feedbackId/status',
  auth: 'admin-session',
  idempotent: true,
  maxBodyBytes: REQUEST_BODY_LIMIT.compact,
  summary: '把一条反馈标记为已处理或重新打开。',
} as const satisfies EndpointMeta;

export const REPLACE_ADMIN_FEEDBACK_STATUS_REQUEST_SCHEMA = z
  .object({
    body: z.object({ status: FEEDBACK_STATUS_SCHEMA }).strict(),
  })
  .strict();
export const replaceAdminFeedbackStatusContract = defineEndpointContract({
  meta: REPLACE_ADMIN_FEEDBACK_STATUS_ENDPOINT,
  request: REPLACE_ADMIN_FEEDBACK_STATUS_REQUEST_SCHEMA,
  response: NO_CONTENT_RESPONSE_SCHEMA,
});
export type ReplaceAdminFeedbackStatusBody = InferEndpointBody<
  typeof replaceAdminFeedbackStatusContract
>;

export const CREATE_ADMIN_FEEDBACK_AUDIO_URL_ENDPOINT = {
  key: 'admin.feedback.audioUrl.create',
  method: 'POST',
  path: '/v1/admin/feedback/:feedbackId/audio-urls',
  auth: 'admin-session',
  idempotent: false,
  maxBodyBytes: REQUEST_BODY_LIMIT.none,
  summary: '签发一条反馈录音的短时播放地址并写入审计。',
} as const satisfies EndpointMeta;

export const ADMIN_FEEDBACK_AUDIO_URL_SCHEMA = z.object({
  url: z.string().url(),
  expiresAt: z.string().datetime(),
});
export const createAdminFeedbackAudioUrlContract = defineEndpointContract({
  meta: CREATE_ADMIN_FEEDBACK_AUDIO_URL_ENDPOINT,
  request: EMPTY_REQUEST_SCHEMA,
  response: ADMIN_FEEDBACK_AUDIO_URL_SCHEMA,
});
export type AdminFeedbackAudioUrl = InferEndpointResponse<
  typeof createAdminFeedbackAudioUrlContract
>;

/** Deletion modeling as a sub-set of creations: A reason must be provided, and the DELETE body does not define semantics. */
export const CREATE_ADMIN_FEEDBACK_DELETION_ENDPOINT = {
  key: 'admin.feedback.delete',
  method: 'POST',
  path: '/v1/admin/feedback/:feedbackId/deletions',
  auth: 'admin-session',
  idempotent: true,
  maxBodyBytes: REQUEST_BODY_LIMIT.compact,
  summary: '删除一条反馈及其录音并写入审计。',
} as const satisfies EndpointMeta;

export const CREATE_ADMIN_FEEDBACK_DELETION_REQUEST_SCHEMA = z
  .object({
    body: z.object({ reason: z.string().trim().min(3).max(500) }).strict(),
  })
  .strict();
export const createAdminFeedbackDeletionContract = defineEndpointContract({
  meta: CREATE_ADMIN_FEEDBACK_DELETION_ENDPOINT,
  request: CREATE_ADMIN_FEEDBACK_DELETION_REQUEST_SCHEMA,
  response: NO_CONTENT_RESPONSE_SCHEMA,
});
export type CreateAdminFeedbackDeletionBody = InferEndpointBody<
  typeof createAdminFeedbackDeletionContract
>;

/** Snapshot of feedback-based audit: Only records which item was involved and whether a recording was made at the time, without any text content. */
export const FEEDBACK_AUDIT_SNAPSHOT_SCHEMA = z.object({
  feedbackId: z.guid(),
  audioState: FEEDBACK_AUDIO_STATE_SCHEMA,
});
export type FeedbackAuditSnapshot = z.infer<typeof FEEDBACK_AUDIT_SNAPSHOT_SCHEMA>;
