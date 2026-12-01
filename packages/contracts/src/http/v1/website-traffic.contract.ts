import { z } from 'zod';

import {
  defineEndpointContract,
  NO_CONTENT_RESPONSE_SCHEMA,
  REQUEST_BODY_LIMIT,
  type EndpointMeta,
} from '../../common/endpoint.js';

export const COUNT_WEBSITE_TRAFFIC_ENDPOINT = {
  key: 'website.traffic.count',
  method: 'POST',
  path: '/v1/website-traffic',
  auth: 'public',
  idempotent: false,
  maxBodyBytes: REQUEST_BODY_LIMIT.compact,
  summary: '增加一项官网流量计数。',
} as const satisfies EndpointMeta;

export const WEBSITE_TRAFFIC_EVENT_SCHEMA = z.enum(['page_view', 'download_click']);
export type WebsiteTrafficEvent = z.infer<typeof WEBSITE_TRAFFIC_EVENT_SCHEMA>;

export const WEBSITE_TRAFFIC_BODY_SCHEMA = z
  .object({ event: WEBSITE_TRAFFIC_EVENT_SCHEMA })
  .strict();

export const WEBSITE_TRAFFIC_REQUEST_SCHEMA = z
  .object({ body: WEBSITE_TRAFFIC_BODY_SCHEMA })
  .strict();

export const countWebsiteTrafficContract = defineEndpointContract({
  meta: COUNT_WEBSITE_TRAFFIC_ENDPOINT,
  request: WEBSITE_TRAFFIC_REQUEST_SCHEMA,
  response: NO_CONTENT_RESPONSE_SCHEMA,
});
