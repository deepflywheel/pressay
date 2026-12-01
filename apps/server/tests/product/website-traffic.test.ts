import Fastify from 'fastify';
import { expect, it, vi } from 'vitest';

import * as serverEnv from '../../src/config/env.js';
import { installClientAdmissionGate } from '../../src/modules/client-policy/route.js';
import { registerWebsiteTrafficRoute } from '../../src/modules/product/website-traffic.js';
import { setAlarmMetricSinkForTesting } from '../../src/platform/alarm-metrics.js';

it('[website.traffic-aggregate-only] 只接受无凭据的闭集计数并按批次输出总数', async () => {
  const app = Fastify();
  const lines: string[] = [];
  const origin = 'http://127.0.0.1:10041';
  const url = '/api/v1/website-traffic';
  const headers = { origin, 'sec-fetch-site': 'same-origin' };
  setAlarmMetricSinkForTesting((line) => lines.push(line));
  await app.register(
    async (instance) => {
      installClientAdmissionGate(instance);
      registerWebsiteTrafficRoute(instance);
    },
    { prefix: '/api' },
  );
  try {
    for (const event of ['page_view', 'page_view', 'download_click']) {
      const response = await app.inject({ method: 'POST', url, headers, payload: { event } });
      expect(response.statusCode).toBe(204);
      expect(response.body).toBe('');
    }
    for (const [extraHeaders, query, body] of [
      [{ cookie: 'test=marker' }, '', { event: 'page_view' }],
      [{ authorization: 'Bearer marker' }, '', { event: 'page_view' }],
      [{ referer: origin + '/?marker=1' }, '', { event: 'page_view' }],
      [{}, '?marker=1', { event: 'page_view' }],
      [{}, '', { event: 'page_view', account: 'marker' }],
      [{}, '', { event: 'login' }],
    ] as const) {
      const response = await app.inject({
        method: 'POST',
        url: url + query,
        headers: { ...headers, ...extraHeaders },
        payload: body,
      });
      expect(response.statusCode).toBe(400);
      expect(response.body).not.toContain('marker');
    }
    for (const untrusted of [
      {},
      { origin: 'https://example.com' },
      { origin, 'sec-fetch-site': 'cross-site' },
    ]) {
      const response = await app.inject({
        method: 'POST',
        url,
        headers: untrusted,
        payload: { event: 'page_view' },
      });
      expect(response.statusCode).toBe(403);
    }

    expect(lines).toEqual([]);
  } finally {
    await app.close();
    setAlarmMetricSinkForTesting(null);
  }

  expect(lines.map((line) => JSON.parse(line))).toEqual([
    {
      _aws: {
        Timestamp: expect.any(Number),
        CloudWatchMetrics: [
          {
            Namespace: 'DeepFlywheel/Pressay',
            Dimensions: [[]],
            Metrics: [{ Name: 'WebsitePageViews', Unit: 'Count' }],
          },
        ],
      },
      WebsitePageViews: 2,
    },
    {
      _aws: {
        Timestamp: expect.any(Number),
        CloudWatchMetrics: [
          {
            Namespace: 'DeepFlywheel/Pressay',
            Dimensions: [[]],
            Metrics: [{ Name: 'WebsiteDownloadClicks', Unit: 'Count' }],
          },
        ],
      },
      WebsiteDownloadClicks: 1,
    },
  ]);
});

it('生产环境只计数官网来源，即使另一来源在开发 CORS 列表里', async () => {
  const app = Fastify();
  const env = serverEnv.getServerEnv();
  const websiteOrigin = 'https://pressay.ai';
  const otherOrigin = 'https://preview.example';
  const getEnv = vi.spyOn(serverEnv, 'getServerEnv').mockReturnValue({
    ...env,
    isProduction: true,
    billing: { ...env.billing, websiteOrigin },
    corsAllowedOrigins: [otherOrigin],
  });
  setAlarmMetricSinkForTesting(() => {});
  try {
    registerWebsiteTrafficRoute(app);
    for (const [origin, status] of [
      [websiteOrigin, 204],
      [otherOrigin, 403],
    ] as const) {
      const response = await app.inject({
        method: 'POST',
        url: '/v1/website-traffic',
        headers: { origin },
        payload: { event: 'page_view' },
      });
      expect(response.statusCode).toBe(status);
    }
  } finally {
    await app.close();
    setAlarmMetricSinkForTesting(null);
    getEnv.mockRestore();
  }
});
