import { z } from 'zod';

import {
  defineEndpointContract,
  EMPTY_REQUEST_SCHEMA,
  REQUEST_BODY_LIMIT,
  type EndpointMeta,
  type InferEndpointResponse,
} from '../../common/endpoint.js';
import { SPEECH_PROVIDER_DIRECTORY_ITEM_SCHEMA } from '../../common/speech-policy.js';

/* -------------------------------------------------------------------------- */
/* GET /v1/speech/providers — Current user-selectable provider directory enabled in the Realm            */
/* -------------------------------------------------------------------------- */

export const GET_SPEECH_PROVIDERS_ENDPOINT = {
  key: 'speech.providers.list',
  method: 'GET',
  path: '/v1/speech/providers',
  auth: 'bearer-session',
  idempotent: true,
  maxBodyBytes: REQUEST_BODY_LIMIT.none,
  summary: '返回当前 Realm 已启用的语音供应商目录、隐私披露与策略 revision。',
} as const satisfies EndpointMeta;

export const GET_SPEECH_PROVIDERS_RESPONSE_SCHEMA = z.object({
  /** The policy version increases monotonically. The client must reread it every time settings opens. */
  revision: z.number().int().nonnegative(),
  /** providers enabled by Admin only; the client intersects with its own code support set. */
  providers: z.array(SPEECH_PROVIDER_DIRECTORY_ITEM_SCHEMA),
});

export const getSpeechProvidersContract = defineEndpointContract({
  meta: GET_SPEECH_PROVIDERS_ENDPOINT,
  request: EMPTY_REQUEST_SCHEMA,
  response: GET_SPEECH_PROVIDERS_RESPONSE_SCHEMA,
});
export type GetSpeechProvidersResponse = InferEndpointResponse<typeof getSpeechProvidersContract>;
