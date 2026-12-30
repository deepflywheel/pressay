import { SPEECH_RUN_CONFIG_SCHEMA } from '../../common/speech.js';
import { SPEECH_FLOW_REFINED_SCHEMA } from '../../realtime/speech-flow.js';
import { z } from 'zod';
import { speechClientGrantSchema } from '@deepflywheel/speech/client';
import { withContractFieldInvariant } from '../../common/field-semantics.js';

/** Document `SPEECH_CLIENT_GRANT` has the same name projection; the shape is owned by `@deepflywheel/speech`. */
export const SPEECH_CLIENT_GRANT_SCHEMA = speechClientGrantSchema;

import {
  defineEndpointContract,
  REQUEST_BODY_LIMIT,
  type EndpointMeta,
  type InferEndpointResponse,
} from '../../common/endpoint.js';
import {
  PREFERRED_SPEECH_PROVIDER_SCHEMA,
  SPEECH_PROVIDER_ID_SCHEMA,
} from '../../common/speech-policy.js';

/* -------------------------------------------------------------------------- */
/* POST /v1/speech/runs — Create a speech run, issue channel tickets for direct connection with the provider      */
/* -------------------------------------------------------------------------- */

export const CREATE_SPEECH_RUN_ENDPOINT = {
  key: 'speech.runs.create',
  method: 'POST',
  path: '/v1/speech/runs',
  auth: 'bearer-session',
  idempotent: true,
  maxBodyBytes: REQUEST_BODY_LIMIT.speechWithContext,
  summary: '创建一次 speech run，同时签发实时通道票据与供应商直连 grant。',
} as const satisfies EndpointMeta;

export const SPEECH_RUN_FLOW_HEADER = 'x-df-speech-flow';
export const SPEECH_RUN_DEV_CONFIG_HEADER = 'x-df-speech-dev-config';

export const CREATE_SPEECH_RUN_RESPONSE_SCHEMA = z.object({
  /** The server-issued run ID is the primary key for usage accounting and ties together history, editing, and diagnostics. */
  runId: z.guid(),
  /** One-time admission ticket that includes the `ticket` query parameters in `channelPath`. */
  ticket: z.string().min(16),
  expiresAt: z.string().datetime(),
  /** This is a dedicated path for this run, in the format of `/ws/speech/runs/<runId>`. */
  channelPath: z.string().min(1),
  providerGrant: speechClientGrantSchema.nullable(),
  fileResult: SPEECH_FLOW_REFINED_SCHEMA.optional(),
  flow: z.literal('segmented').optional(),
});

export const CREATE_SPEECH_RUN_REQUEST_SCHEMA = withContractFieldInvariant(
  z
    .object({
      body: z
        .object({
          /**
           * Idempotent Key: Generated once during preheating, reused with the original ID after timeout retries.
           * Upon hit, the server replays the issued runId, ticket, and grant, avoiding the need to preheat multiple provider credentials at once.
           */
          requestId: z.string().min(1).max(64),
          continuationTicket: z.string().min(16).max(4096).optional(),
          /** Successfully cleaned file tasks that were not confirmed; only text organization channel is available for retrieval. */
          fileTaskId: z.guid().optional(),
          fileConfig: SPEECH_RUN_CONFIG_SCHEMA.optional(),
          fileTranscript: z.string().min(1).max(20_000).optional(),
          /** Only idle warm-up statements; omitted to maintain independent issuance. The host app and IME do not share the same slot. */
          warmHolder: z.enum(['app', 'ime']).optional(),
          /** Client-side preference at recording time, intersected with the deployment allowlist. */
          preferredProviderId: PREFERRED_SPEECH_PROVIDER_SCHEMA.optional(),
          /** The first handshake failed. Exclude that provider from the replacement grant. */
          fallbackFromProviderId: SPEECH_PROVIDER_ID_SCHEMA.optional(),
          avoidProviderId: SPEECH_PROVIDER_ID_SCHEMA.optional(),
          /**
           * This client can fully support the collection of provider IDs for connection protocols (including handshake authentication); it can only narrow down the server candidate selection.
           * Cannot enable providers that have not been approved by Admin. By default, all code-supported providers are considered approved.
           */
          supportedProviderIds: z.array(SPEECH_PROVIDER_ID_SCHEMA).min(1).max(32).optional(),
        })
        .strict(),
    })
    .strict()
    .refine(
      ({ body }) =>
        (!body.fallbackFromProviderId || (!body.warmHolder && !body.avoidProviderId)) &&
        (!body.fileConfig ||
          (body.fileTaskId &&
            !body.fileConfig.flow &&
            !body.fileConfig.resume &&
            body.fileConfig.mode === 'dictation')) &&
        Boolean(body.fileTaskId) === (body.fileTranscript !== undefined) &&
        (!body.continuationTicket || (!body.warmHolder && !body.fileTaskId)) &&
        (!body.fileTaskId ||
          (!body.warmHolder &&
            !body.preferredProviderId &&
            !body.fallbackFromProviderId &&
            !body.avoidProviderId &&
            !body.supportedProviderIds)),
      { message: '文件恢复不得同时申请实时识别能力' },
    ),
  'speech.file-ticket-no-routing',
);

export const createSpeechRunContract = defineEndpointContract({
  meta: CREATE_SPEECH_RUN_ENDPOINT,
  request: CREATE_SPEECH_RUN_REQUEST_SCHEMA,
  response: CREATE_SPEECH_RUN_RESPONSE_SCHEMA,
});

export type CreateSpeechRunResponse = InferEndpointResponse<typeof createSpeechRunContract>;

export const PREPARE_SPEECH_GRANT_ENDPOINT = {
  key: 'speech.runs.prepareGrant',
  method: 'POST',
  path: '/v1/speech/runs/prepare-grant',
  auth: 'bearer-session',
  idempotent: true,
  maxBodyBytes: REQUEST_BODY_LIMIT.compact,
  summary: '为下一次实时语音任务准备仅服务端持有的供应商凭据。',
} as const satisfies EndpointMeta;

export const prepareSpeechGrantContract = defineEndpointContract({
  meta: PREPARE_SPEECH_GRANT_ENDPOINT,
  request: z
    .object({
      body: z
        .object({
          preferredProviderId: PREFERRED_SPEECH_PROVIDER_SCHEMA.optional(),
          supportedProviderIds: z.array(SPEECH_PROVIDER_ID_SCHEMA).min(1).max(32),
        })
        .strict(),
    })
    .strict(),
  response: z.object({ expiresAt: z.string().datetime().nullable() }),
});
