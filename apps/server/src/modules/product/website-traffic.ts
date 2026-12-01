import {
  COUNT_WEBSITE_TRAFFIC_ENDPOINT,
  WEBSITE_TRAFFIC_EVENT_SCHEMA,
  WEBSITE_TRAFFIC_REQUEST_SCHEMA,
  type WebsiteTrafficEvent,
} from '@pressay/contracts';
import type { FastifyInstance } from 'fastify';

import { getServerEnv } from '../../config/env.js';
import { recordAlarmMetric } from '../../platform/alarm-metrics.js';
import { routeOptions } from '../../platform/http/http-semantics.js';
import {
  failure,
  sendNoContentResult,
  sendServiceResult,
} from '../../platform/http/service-result.js';

export function registerWebsiteTrafficRoute(app: FastifyInstance): void {
  const counts: Record<WebsiteTrafficEvent, number> = { page_view: 0, download_click: 0 };
  const metricNames = {
    page_view: 'WebsitePageViews',
    download_click: 'WebsiteDownloadClicks',
  } as const;
  const flush = () => {
    const now = Date.now();
    for (const event of WEBSITE_TRAFFIC_EVENT_SCHEMA.options) {
      const count = counts[event];
      if (count === 0) continue;
      counts[event] = 0;
      recordAlarmMetric(metricNames[event], {}, now, count);
    }
  };
  const timer = setInterval(flush, 60_000);
  timer.unref();
  app.addHook('onClose', async () => {
    clearInterval(timer);
    flush();
  });

  app.post(
    COUNT_WEBSITE_TRAFFIC_ENDPOINT.path,
    routeOptions(COUNT_WEBSITE_TRAFFIC_ENDPOINT),
    async (request, reply) => {
      const { origin, authorization, cookie, referer } = request.headers;
      const env = getServerEnv();
      const allowed = env.isProduction
        ? origin === env.billing.websiteOrigin
        : origin && env.corsAllowedOrigins.includes(origin);
      const fetchSite = request.headers['sec-fetch-site'];
      if (!allowed || (fetchSite && fetchSite !== 'same-origin')) {
        return sendServiceResult(reply, failure('forbidden', '此来源不可上报官网计数'));
      }
      const parsed = WEBSITE_TRAFFIC_REQUEST_SCHEMA.safeParse({ body: request.body });
      if (!parsed.success || request.url.includes('?') || authorization || cookie || referer) {
        return sendServiceResult(reply, failure('invalid_request', '官网计数只接受事件类别'));
      }
      counts[parsed.data.body.event]++;
      return sendNoContentResult(reply, { ok: true, body: null });
    },
  );
}
