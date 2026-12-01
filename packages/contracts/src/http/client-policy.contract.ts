import { z } from 'zod';
import {
  CLIENT_KINDS,
  CLIENT_POLICY_LINE_RESPONSE_SCHEMA,
  CLIENT_VERSION_SCHEMA,
  CLIENT_POLICY_LINE_SCHEMA,
  CLIENT_POLICY_SCHEMA,
} from '../common/client-policy.js';
import {
  EMPTY_REQUEST_SCHEMA,
  REQUEST_BODY_LIMIT,
  defineEndpointContract,
  type EndpointMeta,
  type InferEndpointResponse,
} from '../common/endpoint.js';

/** Client Version Policy Reading. */
export const GET_CLIENT_POLICY_ENDPOINT = {
  key: 'clientPolicy.get',
  method: 'GET',
  path: '/api/client-policy',
  auth: 'public',
  idempotent: true,
  maxBodyBytes: REQUEST_BODY_LIMIT.none,
  summary: '按自报的 client kind 与版本读取准入三态、两条策略线与当前下载地址。',
} as const satisfies EndpointMeta;

export const GET_CLIENT_POLICY_CONTRACT = defineEndpointContract({
  meta: GET_CLIENT_POLICY_ENDPOINT,
  request: EMPTY_REQUEST_SCHEMA,
  response: CLIENT_POLICY_SCHEMA,
});

export type GetClientPolicyResponse = InferEndpointResponse<typeof GET_CLIENT_POLICY_CONTRACT>;

export const GET_ADMIN_CLIENT_POLICIES_ENDPOINT = {
  key: 'admin.clientPolicies.list',
  method: 'GET',
  path: '/v1/admin/client-policies',
  auth: 'admin-session',
  idempotent: true,
  maxBodyBytes: REQUEST_BODY_LIMIT.none,
  summary: '读取五个渠道当前的版本线。',
} as const satisfies EndpointMeta;

export const REPLACE_ADMIN_CLIENT_POLICY_ENDPOINT = {
  key: 'admin.clientPolicies.replace',
  method: 'PUT',
  path: '/v1/admin/client-policies/:kind',
  auth: 'admin-session',
  idempotent: true,
  maxBodyBytes: REQUEST_BODY_LIMIT.compact,
  summary: '替换指定渠道的两条版本线。',
} as const satisfies EndpointMeta;

export const ADMIN_CLIENT_POLICY_ROW_SCHEMA = z.object({
  kind: z.enum(CLIENT_KINDS),
  minimumVersion: CLIENT_VERSION_SCHEMA,
  recommendedVersion: CLIENT_VERSION_SCHEMA,
});

export const getAdminClientPoliciesContract = defineEndpointContract({
  meta: GET_ADMIN_CLIENT_POLICIES_ENDPOINT,
  request: EMPTY_REQUEST_SCHEMA,
  response: z.object({ policies: z.array(ADMIN_CLIENT_POLICY_ROW_SCHEMA) }),
});

export const replaceAdminClientPolicyContract = defineEndpointContract({
  meta: REPLACE_ADMIN_CLIENT_POLICY_ENDPOINT,
  request: z
    .object({
      params: z.object({ kind: z.enum(CLIENT_KINDS) }).strict(),
      body: CLIENT_POLICY_LINE_SCHEMA,
    })
    .strict(),
  response: CLIENT_POLICY_LINE_RESPONSE_SCHEMA,
});
