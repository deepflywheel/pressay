import Fastify from 'fastify';
import { afterEach, expect, it, vi } from 'vitest';
import { LEGAL_VERSION } from '@pressay/contracts';
import { pkceChallenge, randomSecret } from '@deepflywheel/oauth';
import { registerAuthRoutes } from '../../src/modules/auth/route.js';
import { createAppleLogin } from '../../src/modules/auth/apple.js';
import { useIsolatedDatabase } from '../helpers/postgres-test-db.js';
process.env['NODE_ENV'] = 'development';
useIsolatedDatabase();
const apps: ReturnType<typeof Fastify>[] = [];
afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.close()));
  vi.restoreAllMocks();
});
it('Web Apple 凭证只能在绑定的 Origin 签发 Cookie', async () => {
  let subject = 'subject';
  const apple = createAppleLogin({
    authorizationUrl: (input) => `https://appleid.apple.com/auth/authorize?state=${input.state}`,
    exchange: async () => ({ subject, email: 'test@example.com' }),
  })!;
  const app = Fastify();
  apps.push(app);
  registerAuthRoutes(app, { apple });
  const verifier = randomSecret();
  const origin = 'http://127.0.0.1:10041';
  const payload = {
    client: 'web',
    returnUrl: `${origin}/en/login/`,
    codeChallenge: await pkceChallenge(verifier),
    flowId: randomSecret(),
    legalAcceptance: {
      termsVersion: LEGAL_VERSION,
      privacyVersion: LEGAL_VERSION,
      locale: 'en-US',
    },
  };

  const response = await app.inject({ method: 'POST', url: '/v1/auth/oauth/apple/start', payload });

  expect(response.statusCode).toBe(400);
  const start = await app.inject({
    method: 'POST',
    url: '/v1/auth/oauth/apple/start',
    headers: { origin },
    payload,
  });
  const state = new URL(start.json().authorizationUrl).searchParams.get('state');
  const callback = await app.inject({
    method: 'POST',
    url: '/v1/auth/oauth/apple/callback',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    payload: new URLSearchParams({ state: state!, code: 'code' }).toString(),
  });

  expect(callback.statusCode).toBe(303);
  const ticket = new URLSearchParams(new URL(callback.headers.location!).hash.slice(1)).get(
    'oauth_ticket',
  );
  const grant = { grantType: 'apple_oauth', ticket, codeVerifier: verifier };

  const httpResponse = await app.inject({
    method: 'POST',
    url: '/v1/auth/sessions',
    payload: grant,
  });
  expect(httpResponse.statusCode).toBe(400);
  const requestResponse = await app.inject({
    method: 'POST',
    url: '/v1/auth/website-sessions',
    headers: { origin: 'https://evil.example' },
    payload: grant,
  });
  expect(requestResponse.statusCode).toBe(400);
  expect(
    (
      await app.inject({
        method: 'POST',
        url: '/v1/auth/website-sessions',
        headers: { origin },
        payload: { ...grant, grantType: 'google_oauth' },
      })
    ).statusCode,
  ).toBe(400);

  const session = await app.inject({
    method: 'POST',
    url: '/v1/auth/website-sessions',
    headers: { origin },
    payload: grant,
  });

  expect(session.statusCode).toBe(204);
  expect(session.body).toBe('');
  expect(String(session.headers['set-cookie'])).toContain('HttpOnly');
  expect(String(session.headers['set-cookie'])).toContain('SameSite=Strict');
  const cookie = session.cookies
    .map((c: { name: string; value: string }) => c.name + '=' + c.value)
    .join('; ');
  const reauth = (body: Record<string, string>) =>
    app.inject({
      method: 'POST',
      url: '/v1/me/deletion-auth',
      headers: { origin, cookie },
      payload: body,
    });
  const options = await reauth({ action: 'options' });
  expect(options.json()).toMatchObject({ current: 'apple', methods: ['apple', 'email_otp'] });
  for (const match of [false, true]) {
    subject = match ? 'subject' : 'different';
    const begun = await reauth({
      action: 'start',
      provider: 'apple',
      locale: 'en-US',
      codeChallenge: payload.codeChallenge,
      flowId: randomSecret(),
    });
    const state = new URL(begun.json().authorizationUrl).searchParams.get('state')!;
    const target = await apple.callback({ state, code: 'code' });
    expect(new URL(target).pathname).toBe('/en/billing-subscription/');
    const ticket = new URLSearchParams(new URL(target).hash.slice(1)).get('oauth_ticket')!;
    const login = await app.inject({
      method: 'POST',
      url: '/v1/auth/website-sessions',
      headers: { origin },
      payload: { ...grant, ticket },
    });
    expect(login.statusCode).toBe(400);
    const exchange = { action: 'exchange', ticket, verifier };
    expect((await reauth({ ...exchange, verifier: randomSecret() })).statusCode).toBe(400);
    expect((await reauth(exchange)).json().kind).toBe(match ? 'verified' : 'mismatch');
    expect((await reauth(exchange)).statusCode).toBe(400);
  }

  expect(
    (
      await app.inject({
        method: 'POST',
        url: '/v1/auth/website-sessions',
        headers: { origin },
        payload: grant,
      })
    ).statusCode,
  ).toBe(400);
  expect(
    (
      await app.inject({
        method: 'POST',
        url: '/v1/auth/oauth/apple/callback',
        payload: { state, code: 'code' },
      })
    ).statusCode,
  ).toBe(400);
});

it('Apple 取消操作消耗状态而不交换代码并拒绝重复表单字段', async () => {
  const exchange = vi.fn(async () => ({ subject: 'subject', email: 'test@example.com' }));
  const apple = createAppleLogin({
    authorizationUrl: (input) => `https://appleid.apple.com/auth/authorize?state=${input.state}`,
    exchange,
  })!;
  const app = Fastify();
  apps.push(app);
  registerAuthRoutes(app, { apple });
  const origin = 'http://127.0.0.1:10041';
  const flowId = randomSecret();
  const start = await app.inject({
    method: 'POST',
    url: '/v1/auth/oauth/apple/start',
    headers: { origin },
    payload: {
      client: 'web',
      returnUrl: `${origin}/en/login/`,
      codeChallenge: randomSecret(),
      flowId,
      legalAcceptance: {
        termsVersion: LEGAL_VERSION,
        privacyVersion: LEGAL_VERSION,
        locale: 'en-US',
      },
    },
  });
  const state = new URL(start.json().authorizationUrl).searchParams.get('state')!;
  const headers = { 'content-type': 'application/x-www-form-urlencoded' };
  const duplicate = await app.inject({
    method: 'POST',
    url: '/v1/auth/oauth/apple/callback',
    headers,
    payload: new URLSearchParams([
      ['state', state],
      ['state', state],
      ['error', 'access_denied'],
    ]).toString(),
  });

  expect(duplicate.statusCode).toBe(400);

  const callback = await app.inject({
    method: 'POST',
    url: '/v1/auth/oauth/apple/callback',
    headers,
    payload: new URLSearchParams({ state, error: 'access_denied' }).toString(),
  });

  expect(callback.statusCode).toBe(303);
  expect(new URL(callback.headers.location!).hash).toBe(
    `#oauth_flow=${flowId}&oauth_error=cancelled`,
  );
  expect(exchange).not.toHaveBeenCalled();
  const response = await app.inject({
    method: 'POST',
    url: '/v1/auth/oauth/apple/callback',
    payload: { state, code: 'code' },
  });

  expect(response.statusCode).toBe(400);
});

it('Apple 提供商无法使用 Google 状态', async () => {
  const { createGoogleLogin } = await import('../../src/modules/auth/google.js');
  const google = createGoogleLogin({
    authorizationUrl: (input) =>
      `https://accounts.google.com/o/oauth2/v2/auth?state=${input.state}`,
    exchange: async () => ({ subject: 'google-sub', email: 'g@example.com' }),
  })!;
  const apple = createAppleLogin({
    authorizationUrl: () => 'https://appleid.apple.com/auth/authorize',
    exchange: async () => {
      throw new Error('must not exchange');
    },
  })!;
  const app = Fastify();
  apps.push(app);
  registerAuthRoutes(app, { google, apple });
  const origin = 'http://127.0.0.1:10041';
  const start = await app.inject({
    method: 'POST',
    url: '/v1/auth/oauth/google/start',
    headers: { origin },
    payload: {
      client: 'web',
      returnUrl: `${origin}/en/login/`,
      codeChallenge: randomSecret(),
      flowId: randomSecret(),
      legalAcceptance: {
        termsVersion: LEGAL_VERSION,
        privacyVersion: LEGAL_VERSION,
        locale: 'en-US',
      },
    },
  });
  const state = new URL(start.json().authorizationUrl).searchParams.get('state')!;

  const response = await app.inject({
    method: 'POST',
    url: '/v1/auth/oauth/apple/callback',
    payload: { state, code: 'code' },
  });
  expect(response.statusCode).toBe(400);
  const httpResponse = await app.inject({
    method: 'GET',
    url: `/v1/auth/oauth/google/callback?state=${state}&code=code`,
  });

  expect(httpResponse.statusCode).toBe(302);
});
