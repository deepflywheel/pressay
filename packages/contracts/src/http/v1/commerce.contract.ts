import { z } from 'zod';

import { COMMERCE_ENTITLEMENT_SCHEMA } from '../../common/commerce.js';
import {
  defineEndpointContract,
  EMPTY_REQUEST_SCHEMA,
  REQUEST_BODY_LIMIT,
  type EndpointMeta,
  type InferEndpointResponse,
} from '../../common/endpoint.js';

/* -------------------------------------------------------------------------- */
/* POST /v1/commerce/beta-pro/claims — Free access for beta testing                      */
/* -------------------------------------------------------------------------- */

/**
 * Create a public beta Pro record for the account corresponding to the website cookie session.
 * Do not modify `plan`, do not create an order: It is an equity system, not a payment system; separate Billing for payment functionality.
 */
export const CLAIM_BETA_PRO_ENDPOINT = {
  key: 'commerce.betaProClaims.create',
  method: 'POST',
  path: '/v1/commerce/beta-pro/claims',
  auth: 'website-session',
  idempotent: true,
  maxBodyBytes: REQUEST_BODY_LIMIT.none,
  summary: '为当前官网账户领取公测 Pro；已领取时返回首次领取的时刻。',
} as const satisfies EndpointMeta;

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
