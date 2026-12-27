import { z } from 'zod';

import { COMMERCE_ENTITLEMENT_SCHEMA } from '../../common/commerce.js';
import {
  defineEndpointContract,
  EMPTY_REQUEST_SCHEMA,
  REQUEST_BODY_LIMIT,
  type EndpointMeta,
  type InferEndpointResponse,
} from '../../common/endpoint.js';

/** Retired endpoint. Authenticated requests always receive 403. */
export const CLAIM_BETA_PRO_ENDPOINT = {
  key: 'commerce.betaProClaims.create',
  method: 'POST',
  path: '/v1/commerce/beta-pro/claims',
  auth: 'website-session',
  idempotent: true,
  maxBodyBytes: REQUEST_BODY_LIMIT.none,
  summary: '公测 Pro 领取已结束，已认证请求固定返回 403。',
} as const satisfies EndpointMeta;

/** Historical payload retained for older clients only. */
export const CLAIM_BETA_PRO_RESPONSE_SCHEMA = z.object({
  grantedAt: z.string().datetime(),
  entitlement: COMMERCE_ENTITLEMENT_SCHEMA,
});

export const claimBetaProContract = defineEndpointContract({
  meta: CLAIM_BETA_PRO_ENDPOINT,
  request: EMPTY_REQUEST_SCHEMA,
  response: CLAIM_BETA_PRO_RESPONSE_SCHEMA,
});
export type ClaimBetaProResponse = InferEndpointResponse<typeof claimBetaProContract>;
