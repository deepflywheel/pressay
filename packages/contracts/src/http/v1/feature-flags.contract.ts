import { z } from 'zod';

import {
  defineEndpointContract,
  EMPTY_REQUEST_SCHEMA,
  REQUEST_BODY_LIMIT,
  type EndpointMeta,
  type InferEndpointResponse,
} from '../../common/endpoint.js';

export const FEATURE_FLAG_KEY_SCHEMA = z.enum(['desktopOnboardingSurvey']);
export const FEATURE_FLAG_SNAPSHOT_SCHEMA = z.object({
  key: FEATURE_FLAG_KEY_SCHEMA,
  enabled: z.boolean(),
});

export const GET_FEATURE_FLAGS_ENDPOINT = {
  key: 'featureFlags.get',
  method: 'GET',
  path: '/v1/feature-flags',
  auth: 'bearer-session',
  idempotent: true,
  maxBodyBytes: REQUEST_BODY_LIMIT.none,
  summary: '读取当前客户端生效的功能开关。',
} as const satisfies EndpointMeta;

export const getFeatureFlagsContract = defineEndpointContract({
  meta: GET_FEATURE_FLAGS_ENDPOINT,
  request: EMPTY_REQUEST_SCHEMA,
  response: z.object({ flags: z.object({ desktopOnboardingSurvey: z.boolean().optional() }) }),
});
export type GetFeatureFlagsResponse = InferEndpointResponse<typeof getFeatureFlagsContract>;

export const REPLACE_ADMIN_FEATURE_FLAG_ENDPOINT = {
  key: 'admin.featureFlags.replace',
  method: 'PUT',
  path: '/v1/admin/feature-flags/:key',
  auth: 'admin-session',
  idempotent: true,
  maxBodyBytes: REQUEST_BODY_LIMIT.compact,
  summary: '设置指定功能开关并审计实际变更。',
} as const satisfies EndpointMeta;

export const replaceAdminFeatureFlagContract = defineEndpointContract({
  meta: REPLACE_ADMIN_FEATURE_FLAG_ENDPOINT,
  request: z
    .object({
      params: z.object({ key: FEATURE_FLAG_KEY_SCHEMA }).strict(),
      body: z.object({ enabled: z.boolean(), reason: z.string().trim().min(1).max(240) }).strict(),
    })
    .strict(),
  response: FEATURE_FLAG_SNAPSHOT_SCHEMA,
});
