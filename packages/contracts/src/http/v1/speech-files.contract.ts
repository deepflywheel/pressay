import { SPEECH_FALLBACK } from '../../common/run-phase.generated.js';
import { z } from 'zod';
import {
  SPEECH_FLOW_MAX_RUN_MS,
  SPEECH_RECORDING_MAX_AUDIO_BYTES,
} from '../../common/run-phase.generated.js';
import {
  defineEndpointContract,
  REQUEST_BODY_LIMIT,
  type EndpointMeta,
} from '../../common/endpoint.js';
import { withContractFieldInvariant } from '../../common/field-semantics.js';

export const SPEECH_FILE_MAX_BYTES = SPEECH_RECORDING_MAX_AUDIO_BYTES;
/** Current product capability value; not used as the upper limit of the API duration field schema. */
export const SPEECH_FILE_MAX_DURATION_MS = SPEECH_FLOW_MAX_RUN_MS;
export const SPEECH_FILE_REQUEST_TIMEOUT_MS = SPEECH_FALLBACK.fileRequestTimeoutMs;
export const SPEECH_FILE_LIMIT_HEADER = 'X-DF-Speech-File-Limit';
export const SPEECH_FILE_LIMIT_REASON_SCHEMA = z.enum(['request_rate']);
export type SpeechFileLimitReason = z.infer<typeof SPEECH_FILE_LIMIT_REASON_SCHEMA>;
export const SPEECH_FILE_PROVIDER_SCHEMA = z.literal('elevenlabs');
export const SPEECH_FILE_TASK_SCHEMA = z.object({
  id: z.string().uuid(),
  requestId: z.string().min(1).max(64),
  status: z.enum(['prepared', 'running', 'succeeded', 'failed', 'abandoned', 'acknowledged']),
  provider: SPEECH_FILE_PROVIDER_SCHEMA,
  createdAt: z.string().datetime(),
  expiresAt: z.string().datetime(),
  durationMs: z.number().int().min(1).nullable(),
  retryAfterMs: z.number().int().nonnegative(),
  errorCode: z.enum(['upstream_failed', 'create_unknown', 'expired', 'unavailable']).optional(),
});
export const SPEECH_FILE_GRANT_TASK_SCHEMA = SPEECH_FILE_TASK_SCHEMA.pick({
  id: true,
  requestId: true,
  status: true,
});
export const GRANT_SPEECH_FILE_REQUEST_SCHEMA = z
  .object({
    body: z
      .object({
        requestId: z.string().min(1).max(64),
      })
      .strict(),
  })
  .strict();
export const SPEECH_FILE_CAPABILITIES_SCHEMA = z.object({
  enabled: z.boolean(),
  provider: SPEECH_FILE_PROVIDER_SCHEMA.nullable(),
  maxBytes: z.number().int().positive(),
  maxDurationMs: z.number().int().positive(),
});
export const COMPLETE_SPEECH_FILE_BODY_SCHEMA = withContractFieldInvariant(
  z
    .object({
      body: z
        .object({
          requestId: z.string().min(1).max(64),
          status: z.enum(['succeeded', 'failed', 'abandoned']),
          mode: z.enum(['dictation', 'command']).optional(),
          durationMs: z.number().int().min(1).optional(),
        })
        .strict(),
    })
    .strict()
    .refine(
      ({ body }) =>
        (body.mode !== undefined && body.durationMs !== undefined) ||
        (body.status === 'abandoned' && body.mode === undefined && body.durationMs === undefined),
      { message: '完成报告需要模式与录音时长，放弃可同时省略' },
    ),
  'speech.files-complete-metering',
);
const endpoint = (key: string, path: string, summary: string) =>
  ({
    key,
    method: 'POST',
    path,
    auth: 'bearer-session',
    idempotent: true,
    maxBodyBytes: REQUEST_BODY_LIMIT.compact,
    summary,
  }) as const satisfies EndpointMeta;
export const GRANT_SPEECH_FILE_ENDPOINT = endpoint(
  'speech.files.grant',
  '/v1/speech/files/grant',
  '幂等创建文件恢复并领取唯一授权，重复返回任务状态。',
);
export const COMPLETE_SPEECH_FILE_ENDPOINT = endpoint(
  'speech.files.complete',
  '/v1/speech/files/complete',
  '按恢复尝试身份报告已知终态或放弃。',
);
export const SPEECH_FILE_GRANT_SCHEMA = z.object({
  version: z.literal(1),
  provider: z.literal('elevenlabs'),
  model: z.literal('scribe_v2'),
  region: z.literal('us'),
  credentialSecret: z.string().min(1),
  expiresAt: z.string().datetime(),
});
export const SPEECH_FILE_GRANT_RESPONSE_SCHEMA = z.object({
  task: SPEECH_FILE_GRANT_TASK_SCHEMA,
  grant: SPEECH_FILE_GRANT_SCHEMA.nullable(),
  terms: z.array(z.string()),
});
export const grantSpeechFileContract = defineEndpointContract({
  meta: GRANT_SPEECH_FILE_ENDPOINT,
  request: GRANT_SPEECH_FILE_REQUEST_SCHEMA,
  response: SPEECH_FILE_GRANT_RESPONSE_SCHEMA,
});
export const completeSpeechFileContract = defineEndpointContract({
  meta: COMPLETE_SPEECH_FILE_ENDPOINT,
  request: COMPLETE_SPEECH_FILE_BODY_SCHEMA,
  response: SPEECH_FILE_TASK_SCHEMA,
});
export type SpeechFileTask = z.infer<typeof SPEECH_FILE_TASK_SCHEMA>;
export type GrantSpeechFileBody = z.infer<typeof GRANT_SPEECH_FILE_REQUEST_SCHEMA>['body'];
export type GrantSpeechFileResponse = z.infer<typeof SPEECH_FILE_GRANT_RESPONSE_SCHEMA>;
export type CompleteSpeechFileBody = z.infer<typeof COMPLETE_SPEECH_FILE_BODY_SCHEMA>['body'];
