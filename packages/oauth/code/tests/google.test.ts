import { describe, expect, it } from 'vitest';
import { generateKeyPair, SignJWT } from 'jose';
import { createGoogleOAuth, pkceChallenge, randomSecret } from '../src/index.js';

describe('Google OIDC', () => {
  it('uses the RFC 7636 S256 vector and unpredictable URL-safe secrets', async () => {
    expect(await pkceChallenge('dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk')).toBe(
      'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM',
    );
    expect(randomSecret()).toMatch(/^[A-Za-z0-9_-]{43}$/u);
    expect(randomSecret()).not.toBe(randomSecret());
  });
  it('binds authorization to nonce, state, redirect and PKCE without requesting offline access', () => {
    const oauth = createGoogleOAuth({
      clientId: 'client',
      clientSecret: 'secret',
      redirectUri: 'https://api.example.com/callback',
    });
    const url = new URL(
      oauth.authorizationUrl({ state: 'state', nonce: 'nonce', codeChallenge: 'challenge' }),
    );
    expect(url.origin).toBe('https://accounts.google.com');
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      response_type: 'code',
      scope: 'openid email',
      state: 'state',
      nonce: 'nonce',
      code_challenge: 'challenge',
      code_challenge_method: 'S256',
    });
    expect(url.searchParams.has('access_type')).toBe(false);
  });
  it('verifies signed identity and rejects wrong nonce, audience, issuer, expiry, azp and unverified email', async () => {
    const { privateKey, publicKey } = await generateKeyPair('RS256');
    const sign = (override: Record<string, unknown> = {}) =>
      new SignJWT({ email: 'Alice@Example.com', email_verified: true, nonce: 'nonce', ...override })
        .setProtectedHeader({ alg: 'RS256' })
        .setSubject('subject')
        .setIssuer('https://accounts.google.com')
        .setAudience('client')
        .setIssuedAt()
        .setExpirationTime('5m')
        .sign(privateKey);
    let token = await sign();
    const oauth = createGoogleOAuth(
      {
        clientId: 'client',
        clientSecret: 'secret',
        redirectUri: 'https://api.example.com/callback',
      },
      {
        key: publicKey,
        fetch: async () => new Response(JSON.stringify({ id_token: token }), { status: 200 }),
      },
    );
    expect(
      await oauth.exchange({ code: 'code', codeVerifier: randomSecret(), nonce: 'nonce' }),
    ).toEqual({ subject: 'subject', email: 'alice@example.com' });
    for (const override of [
      { nonce: 'other' },
      { email_verified: false },
      { azp: 'other' },
      { email: '' },
    ]) {
      token = await sign(override);
      await expect(
        oauth.exchange({ code: 'code', codeVerifier: randomSecret(), nonce: 'nonce' }),
      ).rejects.toThrow('Google authentication failed');
    }
    for (const claim of ['aud', 'iss', 'exp']) {
      token = await new SignJWT({
        sub: 'subject',
        email: 'a@example.com',
        email_verified: true,
        nonce: 'nonce',
        aud: 'client',
        iss: 'https://accounts.google.com',
        iat: Math.floor(Date.now() / 1000),
        exp: Math.floor(Date.now() / 1000) + 300,
        [claim]: claim === 'exp' ? 1 : 'other',
      })
        .setProtectedHeader({ alg: 'RS256' })
        .sign(privateKey);
      await expect(
        oauth.exchange({ code: 'code', codeVerifier: randomSecret(), nonce: 'nonce' }),
      ).rejects.toThrow('Google authentication failed');
    }
  });
});

it('consumes state before exchange, binds the return URL and stores only a ticket hash', async () => {
  const { createOAuthHandshake } = await import('../src/index.js');
  let flow: any;
  let authorization: any;
  let exchanged = 0;
  const handshake = createOAuthHandshake({
    google: {
      authorizationUrl: (input) => JSON.stringify(input),
      exchange: async () => {
        exchanged++;
        return { subject: 'sub', email: 'a@example.com' };
      },
    },
    allowedReturnUrls: ['https://example.com/login'],
    store: {
      create: async (value) => {
        flow = value;
      },
      takeState: async () => {
        const value = flow;
        flow = null;
        return value;
      },
      authorize: async (_, value) => {
        authorization = value;
      },
    },
  });
  const request = {
    clientChallenge: await pkceChallenge(randomSecret()),
    returnUrl: 'https://example.com/login',
    client: 'web' as const,
    metadata: {},
  };
  await expect(
    handshake.start({ ...request, returnUrl: 'https://evil.example/login' }),
  ).rejects.toThrow();
  const started = JSON.parse((await handshake.start(request)).authorizationUrl);
  const url = new URL(await handshake.callback({ state: started.state, code: 'code' }));
  expect(url.search).toBe('');
  expect(url.hash).toContain('oauth_ticket=');
  expect(authorization.ticketHash).toMatch(/^[a-f0-9]{64}$/u);
  expect(JSON.stringify(authorization)).not.toContain(
    new URLSearchParams(url.hash.slice(1)).get('oauth_ticket'),
  );
  await expect(handshake.callback({ state: started.state, code: 'code' })).rejects.toThrow();
  expect(exchanged).toBe(1);
});
