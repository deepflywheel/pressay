import Fastify from 'fastify';
import { afterEach, expect, it } from 'vitest';
import { LEGAL_VERSION, PRIVACY_VERSION } from '@pressay/contracts';
import { pkceChallenge, randomSecret } from '@deepflywheel/oauth';
import { createGoogleLogin } from '../../src/modules/auth/google.js';
import { createAppleLogin } from '../../src/modules/auth/apple.js';
import { registerAuthRoutes } from '../../src/modules/auth/route.js';
import { issueDeliveredChallengeToken } from '../helpers/issue-otp.js';
import { useIsolatedDatabase, type TestPostgresDatabase } from '../helpers/postgres-test-db.js';

process.env['NODE_ENV'] = 'development';
let database: TestPostgresDatabase;
useIsolatedDatabase((value) => {
  database = value;
});
const apps: ReturnType<typeof Fastify>[] = [];
afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.close()));
});
const origin = 'http://127.0.0.1:10041';

it.each([
  ['google', '2026-09-17', '2026-09-17'],
  ['google', LEGAL_VERSION, LEGAL_VERSION],
  ['google', LEGAL_VERSION, PRIVACY_VERSION],
  ['apple', '2026-09-17', '2026-09-17'],
  ['apple', LEGAL_VERSION, LEGAL_VERSION],
  ['apple', LEGAL_VERSION, PRIVACY_VERSION],
  ['email', '2026-09-17', '2026-09-17'],
  ['email', LEGAL_VERSION, LEGAL_VERSION],
  ['email', LEGAL_VERSION, PRIVACY_VERSION],
] as const)(
  '[auth.legal-version-preserved] %s 登录同意条款 %s 和隐私政策 %s 时原样保存展示的版本',
  async (provider, version, privacyVersion) => {
    const app = Fastify();
    apps.push(app);
    registerAuthRoutes(app, {
      google: createGoogleLogin({
        authorizationUrl: (input) =>
          `https://accounts.google.com/o/oauth2/v2/auth?state=${input.state}`,
        exchange: async () => ({ subject: 'legal-google', email: 'legal-google@example.test' }),
      }),
      apple: createAppleLogin({
        authorizationUrl: (input) =>
          `https://appleid.apple.com/auth/authorize?state=${input.state}`,
        exchange: async () => ({ subject: 'legal-apple', email: 'legal-apple@example.test' }),
      }),
    });
    const legalAcceptance = { termsVersion: version, privacyVersion, locale: 'en-US' };
    let grant: Record<string, unknown>;
    if (provider === 'email') {
      const challenge = await issueDeliveredChallengeToken('legal-email@example.test');
      grant = {
        grantType: 'email_otp',
        challengeToken: challenge.challengeToken,
        emailOtpCode: challenge.code,
        legalAcceptance,
      };
    } else {
      const verifier = randomSecret();
      const start = await app.inject({
        method: 'POST',
        url: `/v1/auth/oauth/${provider}/start`,
        headers: { origin },
        payload: {
          client: 'web',
          returnUrl: `${origin}/en/login/`,
          codeChallenge: await pkceChallenge(verifier),
          flowId: randomSecret(),
          legalAcceptance,
        },
      });
      expect(start.statusCode).toBe(200);
      const state = new URL(
        start.json<{ authorizationUrl: string }>().authorizationUrl,
      ).searchParams.get('state')!;
      const callback =
        provider === 'google'
          ? await app.inject({
              method: 'GET',
              url: `/v1/auth/oauth/google/callback?state=${state}&code=fixture`,
            })
          : await app.inject({
              method: 'POST',
              url: '/v1/auth/oauth/apple/callback',
              headers: { 'content-type': 'application/x-www-form-urlencoded' },
              payload: new URLSearchParams({ state, code: 'fixture' }).toString(),
            });
      expect(callback.statusCode).toBe(provider === 'google' ? 302 : 303);
      const ticket = new URLSearchParams(new URL(callback.headers.location!).hash.slice(1)).get(
        'oauth_ticket',
      );
      grant = { grantType: `${provider}_oauth`, ticket, codeVerifier: verifier };
    }
    const session = await app.inject({
      method: 'POST',
      url: '/v1/auth/website-sessions',
      headers: { origin },
      payload: grant,
    });

    expect(session.statusCode).toBe(204);
    expect(String(session.headers['set-cookie'])).toContain('HttpOnly');
    expect(
      (
        await database.pool.query(
          'SELECT terms_version, privacy_version, locale FROM legal_acceptances',
        )
      ).rows,
    ).toEqual([{ terms_version: version, privacy_version: privacyVersion, locale: 'en-US' }]);
  },
);

it('遗留原生邮件登录无法律证据仍有效，不发明接受', async () => {
  const app = Fastify();
  apps.push(app);
  registerAuthRoutes(app, { google: null, apple: null });
  const challenge = await issueDeliveredChallengeToken('legacy-mobile@example.test');
  const session = await app.inject({
    method: 'POST',
    url: '/v1/auth/sessions',
    payload: {
      grantType: 'email_otp',
      challengeToken: challenge.challengeToken,
      emailOtpCode: challenge.code,
    },
  });

  expect(session.statusCode).toBe(200);
  expect(session.json<{ session: { accessToken: string } }>().session.accessToken).toBeTruthy();
  expect((await database.pool.query('SELECT id FROM legal_acceptances')).rows).toEqual([]);
});
