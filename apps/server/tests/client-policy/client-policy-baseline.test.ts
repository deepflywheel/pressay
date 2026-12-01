import Fastify from 'fastify';
import { expect, it, onTestFinished } from 'vitest';

import { registerClientPolicyRoutes } from '../../src/modules/client-policy/route.js';

function createPublicPolicyApp() {
  const app = Fastify();
  onTestFinished(() => app.close());
  registerClientPolicyRoutes(app, async () => ({
    minimumVersion: '2.0.0',
    recommendedVersion: '2.0.0',
  }));
  return app;
}

it('公开策略拒绝带 beta.1 后缀的客户端版本', async () => {
  const app = createPublicPolicyApp();

  const response = await app.inject({
    url: '/api/client-policy',
    headers: { 'x-df-client': 'pressay-macos/1.0.0-beta.1' },
  });

  expect(response.statusCode).toBe(400);
  expect(response.json()).toMatchObject({ code: 'invalid_client_header' });
});

it.each([
  { client: 'pressay-macos', downloadUrl: 'https://pressay.ai/en/download/' },
  { client: 'pressay-windows', downloadUrl: 'https://pressay.ai/en/download/' },
  { client: 'pressay-ios', downloadUrl: 'https://apps.apple.com/app/id6793432219' },
  { client: 'pressay-android', downloadUrl: 'https://pressay.ai/en/download/' },
])(
  '[client-policy.public-lifetime] $client 低于最低版本且凭据已过期，仍可读取完整策略',
  async ({ client, downloadUrl }) => {
    const app = createPublicPolicyApp();

    const response = await app.inject({
      url: '/api/client-policy',
      headers: { 'x-df-client': `${client}/1.1.0`, authorization: 'Bearer expired' },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      minimumVersion: '2.0.0',
      recommendedVersion: '2.0.0',
      status: 'unsupported',
      downloadUrl,
    });
  },
);
