import Fastify from 'fastify';
import { afterEach, expect, it, vi } from 'vitest';
import { LEGAL_VERSION } from '@pressay/contracts';
import { pkceChallenge, randomSecret } from '@deepflywheel/oauth';
import { registerAuthRoutes } from '../../src/modules/auth/route.js';
import { createGoogleLogin } from '../../src/modules/auth/google.js';
import * as serverEnvironment from '../../src/config/env.js';
import { useIsolatedDatabase } from '../helpers/postgres-test-db.js';
process.env['NODE_ENV'] = 'development';
useIsolatedDatabase();
const apps: ReturnType<typeof Fastify>[] = [];
afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.close()));
  vi.restoreAllMocks();
});
it('Web Google 凭证只能在绑定的 Origin 签发 Cookie', async () => {
  let subject = 'subject';
  const google = createGoogleLogin({
    authorizationUrl: (input) =>
      `https://accounts.google.com/o/oauth2/v2/auth?state=${input.state}`,
    exchange: async () => ({ subject, email: 'test@example.com' }),
  })!;
  const app = Fastify();
  apps.push(app);
  registerAuthRoutes(app, { google });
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

  const response = await app.inject({
    method: 'POST',
    url: '/v1/auth/oauth/google/start',
    payload,
  });

  expect(response.statusCode).toBe(400);
  const start = await app.inject({
    method: 'POST',
    url: '/v1/auth/oauth/google/start',
    headers: { origin },
    payload,
  });
  const state = new URL(start.json().authorizationUrl).searchParams.get('state');
  const callback = await app.inject({
    method: 'GET',
    url: `/v1/auth/oauth/google/callback?state=${state}&code=code&scope=openid%20email&authuser=0&prompt=consent`,
  });

  expect(callback.statusCode).toBe(302);
  const ticket = new URLSearchParams(new URL(callback.headers.location!).hash.slice(1)).get(
    'oauth_ticket',
  );
  const grant = { grantType: 'google_oauth', ticket, codeVerifier: verifier };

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
  expect(options.json()).toMatchObject({ current: 'google', methods: ['google', 'email_otp'] });
  for (const match of [false, true]) {
    subject = match ? 'subject' : 'different';
    const begun = await reauth({
      action: 'start',
      provider: 'google',
      locale: 'en-US',
      codeChallenge: payload.codeChallenge,
      flowId: randomSecret(),
    });
    const state = new URL(begun.json().authorizationUrl).searchParams.get('state')!;
    const target = await google.callback({ state, code: 'code' });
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
});
it('禁用的 Google 在无效回调查询中不进行重定向', async () => {
  const app = Fastify();
  apps.push(app);
  registerAuthRoutes(app, { google: null });
  const origin = 'http://127.0.0.1:10041';
  const payload = {
    client: 'web',
    returnUrl: `${origin}/en/login/`,
    codeChallenge: randomSecret(),
    flowId: randomSecret(),
    legalAcceptance: {
      termsVersion: LEGAL_VERSION,
      privacyVersion: LEGAL_VERSION,
      locale: 'en-US',
    },
  };
  const start = await app.inject({
    method: 'POST',
    url: '/v1/auth/oauth/google/start',
    headers: { origin },
    payload,
  });

  expect(start.statusCode).toBe(503);
  expect(start.json().code).toBe('upstream_unavailable');

  const invalid = await app.inject({
    method: 'GET',
    url: '/v1/auth/oauth/google/callback?state=bad',
  });

  expect(invalid.statusCode).toBe(400);
  expect(invalid.headers.location).toBeUndefined();

  const disabled = await app.inject({
    method: 'GET',
    url: `/v1/auth/oauth/google/callback?state=${randomSecret()}`,
  });

  expect(disabled.statusCode).toBe(503);
  expect(disabled.headers.location).toBeUndefined();
});
it('Google 取消回原桌面流程，未发工单', async () => {
  const google = createGoogleLogin({
    authorizationUrl: (input) =>
      `https://accounts.google.com/o/oauth2/v2/auth?state=${input.state}`,
    exchange: async () => {
      throw new Error('must not exchange cancellation');
    },
  })!;
  const app = Fastify();
  apps.push(app);
  registerAuthRoutes(app, { google });
  const flowId = randomSecret();
  const payload = {
    client: 'desktop',
    returnUrl: 'pressay-dev://auth/google',
    codeChallenge: randomSecret(),
    flowId,
    legalAcceptance: {
      termsVersion: LEGAL_VERSION,
      privacyVersion: LEGAL_VERSION,
      locale: 'en-US',
    },
  };

  const response = await app.inject({
    method: 'POST',
    url: '/v1/auth/oauth/google/start',
    headers: { origin: 'http://127.0.0.1:10041' },
    payload,
  });

  expect(response.statusCode).toBe(400);
  const start = await app.inject({ method: 'POST', url: '/v1/auth/oauth/google/start', payload });
  const state = new URL(start.json().authorizationUrl).searchParams.get('state');
  const callback = await app.inject({
    method: 'GET',
    url: `/v1/auth/oauth/google/callback?state=${state}&error=access_denied`,
  });

  expect(callback.statusCode).toBe(302);
  const fragment = new URLSearchParams(new URL(callback.headers.location!).hash.slice(1));

  expect(fragment.get('oauth_flow')).toBe(flowId);
  expect(fragment.get('oauth_error')).toBe('cancelled');
  expect(fragment.has('oauth_ticket')).toBe(false);

  const replay = await app.inject({
    method: 'GET',
    url: `/v1/auth/oauth/google/callback?state=${state}&error=access_denied`,
  });

  expect(replay.statusCode).toBe(400);
  expect(replay.headers.location).toBeUndefined();
});
it.each([
  ['pressay-dev', 'development', 'en-US', 'en'],
  ['pressay', 'production', 'zh-CN', 'zh-hans'],
  ['pressay', 'production', 'zh-TW', 'zh-hant'],
] as const)(
  'pressay-rf-2026-09-22 本地桌面 %s 的 Google 回调在 %s / %s 完成已绑定的会话',
  async (protocol, profile, locale, prefix) => {
    let exchanges = 0;
    const google = createGoogleLogin({
      authorizationUrl: (input) =>
        `https://accounts.google.com/o/oauth2/v2/auth?state=${input.state}`,
      exchange: async () => {
        exchanges++;
        return { subject: 'desktop-issuer-sub', email: 'desktop-issuer@example.com' };
      },
    })!;
    const app = Fastify();
    apps.push(app);
    registerAuthRoutes(app, { google });
    const verifier = randomSecret();
    const flowId = randomSecret();
    const start = await app.inject({
      method: 'POST',
      url: '/v1/auth/oauth/google/start',
      payload: {
        client: 'desktop',
        returnUrl: `${protocol}://auth/google`,
        codeChallenge: await pkceChallenge(verifier),
        flowId,
        legalAcceptance: { termsVersion: LEGAL_VERSION, privacyVersion: LEGAL_VERSION, locale },
      },
    });

    expect(start.statusCode).toBe(200);
    const state = new URL(start.json().authorizationUrl).searchParams.get('state')!;
    // Only the real response's field shape is retained; authorization secrets and account details are synthetic.
    const query = new URLSearchParams({
      state,
      iss: 'https://evil.example',
      code: '4/synthetic-code',
      scope: 'email https://www.googleapis.com/auth/userinfo.email openid',
      authuser: '0',
      prompt: 'consent',
    });
    const foreign = await app.inject({
      method: 'GET',
      url: `/v1/auth/oauth/google/callback?${query}`,
    });

    expect(foreign.statusCode).toBe(400);
    expect(exchanges).toBe(0);
    query.set('iss', 'https://accounts.google.com');
    const callback = await app.inject({
      method: 'GET',
      url: `/v1/auth/oauth/google/callback?${query}`,
    });

    expect(callback.statusCode).toBe(302);
    expect(exchanges).toBe(1);
    const returned = new URL(callback.headers.location!);

    expect(`${returned.origin}${returned.pathname}`).toBe(
      `http://127.0.0.1:10041/${prefix}/login-complete/`,
    );
    expect(returned.searchParams.get('app')).toBe(profile);
    const fragment = new URLSearchParams(returned.hash.slice(1));

    expect(fragment.get('oauth_flow')).toBe(flowId);

    const session = await app.inject({
      method: 'POST',
      url: '/v1/auth/sessions',
      payload: {
        grantType: 'google_oauth',
        ticket: fragment.get('oauth_ticket'),
        codeVerifier: verifier,
      },
    });

    expect(session.statusCode).toBe(200);
    expect(session.json().user.email).toBe('desktop-issuer@example.com');
  },
);
it.each(['development', 'production'] as const)(
  '%s 服务端严格保留桌面回跳地址和 Origin 边界',
  async (mode) => {
    const env = serverEnvironment.getServerEnv();
    vi.spyOn(serverEnvironment, 'getServerEnv').mockReturnValue({
      ...env,
      NODE_ENV: mode,
      isProduction: mode === 'production',
    });
    const google = createGoogleLogin({
      authorizationUrl: (input) =>
        `https://accounts.google.com/o/oauth2/v2/auth?state=${input.state}`,
      exchange: async () => {
        throw new Error('cancellation must not exchange');
      },
    })!;
    const app = Fastify();
    apps.push(app);
    registerAuthRoutes(app, { google });
    const payload = {
      client: 'desktop',
      returnUrl: 'pressay://auth/google',
      codeChallenge: randomSecret(),
      flowId: randomSecret(),
      legalAcceptance: {
        termsVersion: LEGAL_VERSION,
        privacyVersion: LEGAL_VERSION,
        locale: 'en-US',
      },
    };
    for (const returnUrl of [
      'pressay://auth/other',
      'pressay://auth/google?next=evil',
      'pressay://auth/google#ticket=evil',
      'https://evil.example',
      ...(mode === 'production' ? ['pressay-dev://auth/google'] : []),
    ]) {
      expect(
        (
          await app.inject({
            method: 'POST',
            url: '/v1/auth/oauth/google/start',
            payload: { ...payload, returnUrl },
          })
        ).statusCode,
      ).toBe(400);
    }

    const response = await app.inject({
      method: 'POST',
      url: '/v1/auth/oauth/google/start',
      headers: { origin: 'http://127.0.0.1:10041' },
      payload,
    });

    expect(response.statusCode).toBe(400);

    const start = await app.inject({ method: 'POST', url: '/v1/auth/oauth/google/start', payload });

    expect(start.statusCode).toBe(200);
    const state = new URL(start.json().authorizationUrl).searchParams.get('state');
    const callback = await app.inject({
      method: 'GET',
      url: `/v1/auth/oauth/google/callback?state=${state}&error=access_denied`,
    });

    expect(callback.statusCode).toBe(302);
    const returned = new URL(callback.headers.location!);

    expect(returned.origin).toBe(
      mode === 'production' ? 'https://pressay.ai' : 'http://127.0.0.1:10041',
    );
    expect(returned.searchParams.get('app')).toBe('production');
    expect(new URLSearchParams(returned.hash.slice(1)).get('oauth_error')).toBe('cancelled');
  },
);
