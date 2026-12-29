import { RUN_DIAGNOSTICS_SCHEMA } from '../../common/run-diagnostics.js';
import { z } from 'zod';
import { FEATURE_FLAG_SNAPSHOT_SCHEMA } from './feature-flags.contract.js';
import {
  CLIENT_ASR_DIAGNOSTIC_FIELDS,
  PRODUCT_MODE_SCHEMA,
  SPEECH_ATTEMPT_SCHEMA,
} from './events.contract.js';

import { CLIENT_PLATFORM_SCHEMA, ENTITLEMENT_SOURCE_SCHEMA } from '../../common/commerce.js';
import {
  SPEECH_CLIENT_CAPABILITY_SCHEMA,
  SPEECH_PROVIDER_DIRECTORY_ITEM_SCHEMA,
  SPEECH_PROVIDER_ID_SCHEMA,
  SPEECH_PROVIDER_POLICY_SNAPSHOT_SCHEMA,
} from '../../common/speech-policy.js';
import {
  defineEndpointContract,
  EMPTY_REQUEST_SCHEMA,
  REQUEST_BODY_LIMIT,
  type EndpointMeta,
  type InferEndpointBody,
  type InferEndpointResponse,
} from '../../common/endpoint.js';
import { withContractFieldInvariant } from '../../common/field-semantics.js';
import { FEEDBACK_AUDIT_SNAPSHOT_SCHEMA } from './feedback.contract.js';

export const HISTORICAL_QUOTA_OVERRIDE_SNAPSHOT_SCHEMA = z.object({
  wordsLimitPerPeriod: z.number().int().positive(),
  /** Retired quota-covered historical snapshots, with a constant time of UTC. */
  expiresAt: z.string().datetime().nullable(),
  reason: z.string(),
  updatedAt: z.string().datetime(),
});

export const ADMIN_USER_SCHEMA = z.object({
  id: z.guid(),
  email: z.string().email(),
  createdAt: z.string().datetime(),
  lastActiveAt: z.string().datetime().nullable(),
  runsThisPeriod: z.number().int().nonnegative(),
  wordsUsedThisPeriod: z.number().int().nonnegative(),
  totalRuns: z.number().int().nonnegative(),
  totalWords: z.number().int().nonnegative(),
  wordsLimitPerPeriod: z.number().int().positive().nullable(),
  wordsRemainingThisPeriod: z.number().int().nonnegative().nullable(),
  /** Current effective quota source; same enumeration as entitlement.source in /v1/, subscription facts are no longer distributed separately. */
  entitlementSource: ENTITLEMENT_SOURCE_SCHEMA,
});
export type AdminUser = z.infer<typeof ADMIN_USER_SCHEMA>;

const timingDuration = withContractFieldInvariant(
  z.number().nonnegative().refine(Number.isFinite),
  'admin.timing-finite',
);

export const ADMIN_TIMING_CALL_SCHEMA = z.object({
  phase: z.enum(['active_revision', 'tail']),
  revision: z.number().int(),
  tier: z.enum(['bounded', 'full']),
  attempt: z.number().int(),
  model: z.string(),
  startMs: z.number(),
  endMs: z.number(),
  inputTokens: z.number().int().nonnegative().nullable(),
  outputTokens: z.number().int().nonnegative().nullable(),
  cacheReadInputTokens: z.number().int().nonnegative().nullable(),
  cacheWriteInputTokens: z.number().int().nonnegative().nullable(),
  outcome: z.enum(['completed', 'failed', 'timeout', 'cancelled']),
  diagnostics: z
    .object({
      durationMs: timingDuration,
      providerLatencyMs: timingDuration.optional(),
      sdkAttempts: z.number().int().positive().optional(),
      sdkRetryDelayMs: timingDuration.optional(),
      requestId: z
        .string()
        .regex(/^[a-zA-Z0-9_-]{1,128}$/u)
        .optional(),
    })
    .optional(),
  rejection: z.string().optional(),
  escalation: z
    .enum(['model_requested', 'unsafe_patch', 'invisible_prefix', 'patch_rejected'])
    .optional(),
});

export const ADMIN_TIMING_DETAIL_SCHEMA = z.object({
  ...CLIENT_ASR_DIAGNOSTIC_FIELDS,
  runDiagnostics: RUN_DIAGNOSTICS_SCHEMA.optional().catch(undefined),
  // Event ingestion rejects unexpected fields. Older admin clients ignore added milestones.
  speechTrace: z.array(SPEECH_ATTEMPT_SCHEMA.strip()).min(1).max(16).nullable().optional(),
  clientEventId: z.guid(),
  platform: z.enum([...CLIENT_PLATFORM_SCHEMA.options, 'harmony']).nullable(),
  userId: z.guid(),
  email: z.string().email().nullable().optional(),
  mode: z.enum(['dictation', 'command']),
  productMode: PRODUCT_MODE_SCHEMA.optional(),
  deliveryIntent: z.enum(['insert', 'replace']).optional(),
  serverRunId: z.guid().nullable(),
  stopKeyToDeliveryMs: z.number().int().nonnegative().nullable(),
  outcome: z.enum(['delivered', 'failed', 'cancelled', 'empty']).optional(),
  reason: z.string().nullable().optional(),
  stopSentToFinalReceivedMs: z.number().int().nonnegative().nullable(),
  stopKeyToStopSentMs: z.number().int().nonnegative().nullable(),
  stopKeyToAsrFinishedMs: z.number().int().nonnegative().nullable(),
  audioDurationMs: z.number().int().nonnegative().nullable().optional(),
  fileAsrEnabled: z.boolean().nullable().optional(),
  asrFinishedToStopSentMs: z.number().int().nonnegative().nullable(),
  finalReceivedToDeliveryMs: z.number().int().nonnegative().nullable(),
  stopReceivedToFinalSendMs: z.number().int().nullable(),
  tailMs: z.number().int().nullable(),
  settlementMs: z.number().int().nullable(),
  tailFullInputChars: z.number().int().nonnegative().nullable(),
  tailFullOutputChars: z.number().int().nonnegative().nullable(),
  calls: z.array(ADMIN_TIMING_CALL_SCHEMA).nullable(),
});

export type AdminTimingDetail = z.infer<typeof ADMIN_TIMING_DETAIL_SCHEMA>;

export const GET_ADMIN_TIMING_SAMPLE_ENDPOINT = {
  key: 'admin.timingSample.get',
  method: 'GET',
  path: '/v1/admin/timing-samples/:eventId',
  auth: 'admin-session',
  idempotent: true,
  maxBodyBytes: REQUEST_BODY_LIMIT.none,
  summary: '按客户端 event ID 返回四类任务终态样本耗时详情。',
} as const satisfies EndpointMeta;
export const getAdminTimingSampleContract = defineEndpointContract({
  meta: GET_ADMIN_TIMING_SAMPLE_ENDPOINT,
  request: EMPTY_REQUEST_SCHEMA,
  response: z.object({ sample: ADMIN_TIMING_DETAIL_SCHEMA }),
});
export type GetAdminTimingSampleResponse = InferEndpointResponse<
  typeof getAdminTimingSampleContract
>;

export const ADMIN_DELIVERY_SAMPLE_SCHEMA = z.object({
  startedAt: z.string().datetime().nullable().optional(),
  clientEventId: z.guid(),
  stopKeyToDeliveryMs: z.number().int().nonnegative().nullable(),
  outcome: z.enum(['delivered', 'failed', 'cancelled', 'empty']).optional(),
  reason: z.string().nullable().optional(),
});
export type AdminDeliverySample = z.infer<typeof ADMIN_DELIVERY_SAMPLE_SCHEMA>;

export const ADMIN_TIMING_SORT_SCHEMA = z.enum([
  'startedAt',
  'stopKeyToDeliveryMs',
  'stopKeyToStopSentMs',
  'stopKeyToAsrFinishedMs',
  'fileAsrEnabled',
  'stopSentToFinalReceivedMs',
  'finalReceivedToDeliveryMs',
  'networkTransferMs',
  'stopReceivedToFinalSendMs',
  'tailMs',
  'settlementMs',
  'tailFullInputChars',
  'tailFullOutputChars',
  'platform',
  'audioDurationMs',
]);
export type AdminTimingSort = z.infer<typeof ADMIN_TIMING_SORT_SCHEMA>;

export const ADMIN_TIMING_QUERY_SCHEMA = z
  .object({
    timingMode: PRODUCT_MODE_SCHEMA.optional(),
    timingSort: ADMIN_TIMING_SORT_SCHEMA.optional(),
    timingSortDirection: z.enum(['asc', 'desc']).optional(),
    timingDays: z.coerce.number().int().min(1).max(365).optional(),
    timingVersion: z.string().min(1).max(32).optional(),
    timingOutcome: z.enum(['all', 'delivered', 'failed', 'cancelled', 'empty']).optional(),
    timingPlatform: z.enum(['all', 'macos', 'windows', 'ios', 'android', 'harmony']).optional(),
    timingUserId: z.union([z.literal('all'), z.guid()]).optional(),
  })
  .strict();
export type AdminTimingQuery = z.infer<typeof ADMIN_TIMING_QUERY_SCHEMA>;

const healthCount = z.number().int().nonnegative();
const healthTimes = z.array(healthCount).nullable();
export const ADMIN_OVERVIEW_RESPONSE_SCHEMA = z.object({
  providerHealth: z
    .array(
      z.object({
        platform: z.string(),
        version: z.string(),
        provider: z.string(),
        fileProvider: z.string(),
        runs: healthCount,
        finishSamples: healthCount,
        finishMs: healthTimes,
        overSecond: healthCount,
        deliveryMs: healthTimes,
        deliverySamples: healthCount,
        realtimeAttempts: healthCount,
        realtimeFailures: healthCount,
        fileAttempts: healthCount,
        fileFailures: healthCount,
        races: healthCount,
        fileWins: healthCount,
        dualFailures: healthCount,
        partialDeliveries: healthCount,
        retries: healthCount,
        retrySuccesses: healthCount,
        diagnosed: healthCount,
      }),
    )
    .optional(),
  totalUsers: z.number().int().nonnegative(),
  activeUsersLast7Days: z.number().int().nonnegative(),
  runsThisPeriod: z.number().int().nonnegative(),
  wordsThisPeriod: z.number().int().nonnegative(),
  quotaExhaustedUsers: z.number().int().nonnegative(),
  betaProGrantCount: z.number().int().nonnegative(),
  monthlyProUsersTotal: z.number().int().nonnegative().optional(),
  yearlyProUsersTotal: z.number().int().nonnegative().optional(),
  directDeliverySuccesses: z.number().int().nonnegative(),
  dictationObservation: z.object({
    total: z.number().int().nonnegative(),
    unmodified: z.number().int().nonnegative(),
    modified: z.number().int().nonnegative(),
  }),
  // All deliveries participate in sampleCount; no end key timing for automatic deliveries does not participate in time-consuming aggregations.
  stopKeyToDeliveryMs: z.object({
    sampleCount: z.number().int().nonnegative(),
    avgMs: z.number().nonnegative().nullable(),
    maxMs: z.number().int().nonnegative().nullable(),
    minMs: z.number().int().nonnegative().nullable(),
    p50Ms: z.number().int().nonnegative().nullable().optional(),
    p80Ms: z.number().int().nonnegative().nullable(),
    p90Ms: z.number().int().nonnegative().nullable(),
    p95Ms: z.number().int().nonnegative().nullable(),
    p99Ms: z.number().int().nonnegative().nullable().optional(),
  }),
  stopKeyToTerminalMs: z
    .object({
      sampleCount: z.number().int().nonnegative(),
      p50Ms: z.number().int().nonnegative().nullable(),
      p95Ms: z.number().int().nonnegative().nullable(),
      p99Ms: z.number().int().nonnegative().nullable(),
      maxMs: z.number().int().nonnegative().nullable(),
    })
    .optional(),
  stopKeyToStopSentMs: z
    .object({
      sampleCount: z.number().int().nonnegative(),
      p50Ms: z.number().int().nonnegative().nullable(),
      p95Ms: z.number().int().nonnegative().nullable(),
      p99Ms: z.number().int().nonnegative().nullable(),
      maxMs: z.number().int().nonnegative().nullable(),
    })
    .optional(),
  stopKeyToAsrFinishedMs: z
    .object({
      sampleCount: z.number().int().nonnegative(),
      p50Ms: z.number().int().nonnegative().nullable(),
      p95Ms: z.number().int().nonnegative().nullable(),
      p99Ms: z.number().int().nonnegative().nullable(),
      maxMs: z.number().int().nonnegative().nullable(),
    })
    .optional(),
  // sampleCount contains final failures without end-time measurement; the time aggregation uses only non-empty measurements.
  stopKeyToFailedMs: z.object({
    sampleCount: z.number().int().nonnegative(),
    avgMs: z.number().nonnegative().nullable(),
    maxMs: z.number().int().nonnegative().nullable(),
    minMs: z.number().int().nonnegative().nullable(),
  }),
  dictationCancelledSampleCount: z.number().int().nonnegative().optional(),
  dictationEmptySampleCount: z.number().int().nonnegative().optional(),
  clientLocalOver600MsSampleCount: z.number().int().nonnegative(),
  stopKeyToAsrFinishedOver600MsSampleCount: z.number().int().nonnegative(),
  finalReceivedToDeliveryOver100MsSampleCount: z.number().int().nonnegative(),
  networkTransferOver400MsSampleCount: z.number().int().nonnegative(),
  llmRetryDeliverySampleCount: z.number().int().nonnegative(),
  fileAsrEnabledSampleCount: z.number().int().nonnegative().optional(),
  llmFailedDeliverySampleCount: z.number().int().nonnegative(),
  llmTimeoutDeliverySampleCount: z.number().int().nonnegative(),
  llmFailedDeliveryMaxMs: z.number().int().nonnegative().nullable(),
  deliveryWithoutLlmFailureMaxMs: z.number().int().nonnegative().nullable(),
  deliverySamples: z.array(ADMIN_DELIVERY_SAMPLE_SCHEMA),
  timingFilters: z
    .object({
      versions: z.array(z.string().min(1).max(32)),
      version: z.string().min(1).max(32),
      userIds: z.array(z.guid()),
      userId: z.union([z.literal('all'), z.guid()]),
      since: z.string().datetime(),
      until: z.string().datetime(),
    })
    .optional(),
  periodEndsAt: z.string().datetime(),
});

export const GET_ADMIN_OVERVIEW_ENDPOINT = {
  key: 'admin.overview.get',
  method: 'GET',
  path: '/v1/admin/overview',
  auth: 'admin-session',
  idempotent: true,
  maxBodyBytes: REQUEST_BODY_LIMIT.none,
  summary: '返回 Admin 概览指标。',
} as const satisfies EndpointMeta;

export const getAdminOverviewContract = defineEndpointContract({
  meta: GET_ADMIN_OVERVIEW_ENDPOINT,
  request: z.object({ query: ADMIN_TIMING_QUERY_SCHEMA.optional() }).strict(),
  response: ADMIN_OVERVIEW_RESPONSE_SCHEMA,
});
export type GetAdminOverviewResponse = InferEndpointResponse<typeof getAdminOverviewContract>;

export const GET_ADMIN_USERS_ENDPOINT = {
  key: 'admin.users.list',
  method: 'GET',
  path: '/v1/admin/users',
  auth: 'admin-session',
  idempotent: true,
  maxBodyBytes: REQUEST_BODY_LIMIT.none,
  summary: '返回用户及当前有效额度。',
} as const satisfies EndpointMeta;

export const GET_ADMIN_USERS_RESPONSE_SCHEMA = z.object({ users: z.array(ADMIN_USER_SCHEMA) });
export const getAdminUsersContract = defineEndpointContract({
  meta: GET_ADMIN_USERS_ENDPOINT,
  request: EMPTY_REQUEST_SCHEMA,
  response: GET_ADMIN_USERS_RESPONSE_SCHEMA,
});
export type GetAdminUsersResponse = InferEndpointResponse<typeof getAdminUsersContract>;

export const BILLING_OPERATION_AUDIT_SNAPSHOT_SCHEMA = z.object({
  environment: z.enum(['sandbox', 'live']),
  businessKey: z.string(),
  operation: z.enum([
    'refund_decision',
    'tax_correction',
    'retry',
    'retention_hold',
    'retention_purge',
    'attention',
  ]),
  state: z.string(),
  amountMinor: z.number().nullable(),
  effectiveAt: z.string().datetime().nullable(),
  reference: z.string().nullable(),
});

export const ADMIN_AUDIT_LOG_SCHEMA = z.object({
  id: z.guid(),
  actorEmail: z.string().email(),
  /** Target email for account-level operations; null for non-account operations such as policies. */
  targetEmail: z.string().email().nullable(),
  /** One strategy replacement can activate or deactivate multiple providers simultaneously. The differences are derived from before/after snapshots, and the actions are not split by individual providers. */
  action: z.enum([
    'quota_override_set',
    'quota_override_revoked',
    'speech_policy_updated',
    'billing_operation',
    'feedback_audio_accessed',
    'feedback_deleted',
    'feature_flag_updated',
  ]),
  before: z
    .union([
      HISTORICAL_QUOTA_OVERRIDE_SNAPSHOT_SCHEMA,
      SPEECH_PROVIDER_POLICY_SNAPSHOT_SCHEMA,
      BILLING_OPERATION_AUDIT_SNAPSHOT_SCHEMA,
      FEEDBACK_AUDIT_SNAPSHOT_SCHEMA,
      FEATURE_FLAG_SNAPSHOT_SCHEMA,
    ])
    .nullable(),
  after: z
    .union([
      HISTORICAL_QUOTA_OVERRIDE_SNAPSHOT_SCHEMA,
      SPEECH_PROVIDER_POLICY_SNAPSHOT_SCHEMA,
      BILLING_OPERATION_AUDIT_SNAPSHOT_SCHEMA,
      FEEDBACK_AUDIT_SNAPSHOT_SCHEMA,
      FEATURE_FLAG_SNAPSHOT_SCHEMA,
    ])
    .nullable(),
  reason: z.string(),
  createdAt: z.string().datetime(),
});
export type AdminAuditLog = z.infer<typeof ADMIN_AUDIT_LOG_SCHEMA>;

/** Provider directory item from the Admin perspective: Additional fields required for operational rulings are added to the facts visible to users. */
export const ADMIN_SPEECH_PROVIDER_SCHEMA = SPEECH_PROVIDER_DIRECTORY_ITEM_SCHEMA.extend({
  /** The model is currently deployed frozen with this provider; only Admin can see it, and it does not enter the user directory. */
  model: z.string().min(1).max(120),
  /** The provider connection requirements displayed by the Admin are not considered client request parameters. */
  requiredCapabilities: z.array(SPEECH_CLIENT_CAPABILITY_SCHEMA),
  /** Have entered the user directory and the new grant route; the default value is false after the new adapter is deployed. */
  enabled: z.boolean(),
  /** Maximum expiration time (in seconds) for issued short-term credentials, with a confirmation box displayed when disabling. */
  maxCredentialTtlSeconds: z.number().int().positive(),
  /** The number of accounts explicitly selected for this provider; the confirmation dialog box displays the impact of the rollback accordingly. */
  selectedAccounts: z.number().int().nonnegative(),
});
export type AdminSpeechProvider = z.infer<typeof ADMIN_SPEECH_PROVIDER_SCHEMA>;

export const GET_ADMIN_SPEECH_PROVIDERS_ENDPOINT = {
  key: 'admin.speechProviders.list',
  method: 'GET',
  path: '/v1/admin/speech/providers',
  auth: 'admin-session',
  idempotent: true,
  maxBodyBytes: REQUEST_BODY_LIMIT.none,
  summary: '返回服务端代码支持的全部语音供应商（含未启用）与当前策略 revision。',
} as const satisfies EndpointMeta;

export const GET_ADMIN_SPEECH_PROVIDERS_RESPONSE_SCHEMA = z.object({
  revision: z.number().int().nonnegative(),
  providers: z.array(ADMIN_SPEECH_PROVIDER_SCHEMA),
});
export const getAdminSpeechProvidersContract = defineEndpointContract({
  meta: GET_ADMIN_SPEECH_PROVIDERS_ENDPOINT,
  request: EMPTY_REQUEST_SCHEMA,
  response: GET_ADMIN_SPEECH_PROVIDERS_RESPONSE_SCHEMA,
});
export type GetAdminSpeechProvidersResponse = InferEndpointResponse<
  typeof getAdminSpeechProvidersContract
>;

/* -------------------------------------------------------------------------- */
/* Strategy is the only verifiable fact: the directory is merely a derived read-only view of "Code Support ∩ Strategy Enablement".              */
/* -------------------------------------------------------------------------- */

export const GET_ADMIN_SPEECH_POLICY_ENDPOINT = {
  key: 'admin.speechPolicy.get',
  method: 'GET',
  path: '/v1/admin/speech/policy',
  auth: 'admin-session',
  idempotent: true,
  maxBodyBytes: REQUEST_BODY_LIMIT.none,
  summary: '返回当前语音供应商启用策略文档。',
} as const satisfies EndpointMeta;

export const getAdminSpeechPolicyContract = defineEndpointContract({
  meta: GET_ADMIN_SPEECH_POLICY_ENDPOINT,
  request: EMPTY_REQUEST_SCHEMA,
  response: SPEECH_PROVIDER_POLICY_SNAPSHOT_SCHEMA,
});
export type GetAdminSpeechPolicyResponse = InferEndpointResponse<
  typeof getAdminSpeechPolicyContract
>;

export const REPLACE_ADMIN_SPEECH_POLICY_ENDPOINT = {
  key: 'admin.speechPolicy.replace',
  method: 'PUT',
  path: '/v1/admin/speech/policy',
  auth: 'admin-session',
  idempotent: true,
  maxBodyBytes: REQUEST_BODY_LIMIT.compact,
  summary: '整体替换启用集合；替换、账户回退与审计同事务提交。',
} as const satisfies EndpointMeta;

export const REPLACE_ADMIN_SPEECH_POLICY_REQUEST_SCHEMA = z
  .object({
    body: z
      .object({
        /** Target enablement set; verification only for target state: members known, credentials complete, each runtime has an Auto candidate. */
        enabledProviderIds: withContractFieldInvariant(
          z
            .array(SPEECH_PROVIDER_ID_SCHEMA)
            .refine((ids) => new Set(ids).size === ids.length, '启用集合不得含重复 provider id'),
          'admin.provider-ids-unique',
        ),
        reason: z.string().trim().min(3).max(500),
        /** Optimistic concurrency: Returns 409 conflict when inconsistent with the current strategy revision, without silent overwriting. */
        expectedRevision: z.number().int().nonnegative(),
      })
      .strict(),
  })
  .strict();

export const replaceAdminSpeechPolicyContract = defineEndpointContract({
  meta: REPLACE_ADMIN_SPEECH_POLICY_ENDPOINT,
  request: REPLACE_ADMIN_SPEECH_POLICY_REQUEST_SCHEMA,
  response: SPEECH_PROVIDER_POLICY_SNAPSHOT_SCHEMA,
});
export type PutAdminSpeechPolicyBody = InferEndpointBody<typeof replaceAdminSpeechPolicyContract>;
export type PutAdminSpeechPolicyResponse = InferEndpointResponse<
  typeof replaceAdminSpeechPolicyContract
>;

/** Fixed truncation limit for audit list; strictly aligned with `admin audit logs API`. */
export const ADMIN_AUDIT_LOG_LIMIT = 100;

export const GET_ADMIN_AUDIT_LOGS_ENDPOINT = {
  key: 'admin.auditLogs.list',
  method: 'GET',
  path: '/v1/admin/audit-logs',
  auth: 'admin-session',
  idempotent: true,
  maxBodyBytes: REQUEST_BODY_LIMIT.none,
  summary: '返回最近的 Admin 写操作审计。',
} as const satisfies EndpointMeta;

export const GET_ADMIN_AUDIT_LOGS_RESPONSE_SCHEMA = z.object({
  logs: z.array(ADMIN_AUDIT_LOG_SCHEMA).max(ADMIN_AUDIT_LOG_LIMIT),
});
export const getAdminAuditLogsContract = defineEndpointContract({
  meta: GET_ADMIN_AUDIT_LOGS_ENDPOINT,
  request: EMPTY_REQUEST_SCHEMA,
  response: GET_ADMIN_AUDIT_LOGS_RESPONSE_SCHEMA,
});
export type GetAdminAuditLogsResponse = InferEndpointResponse<typeof getAdminAuditLogsContract>;
