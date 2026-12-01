import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from 'jose';

export { randomSecret, pkceChallenge } from './client.js';

export interface GoogleIdentity {
  readonly subject: string;
  readonly email: string;
}

export interface GoogleOAuthConfig {
  readonly clientId: string;
  readonly clientSecret: string;
  readonly redirectUri: string;
}

export interface OAuthProvider {
  authorizationUrl(input: { state: string; nonce: string; codeChallenge: string }): string;
  exchange(input: { code: string; codeVerifier: string; nonce: string }): Promise<GoogleIdentity>;
}

export type GoogleOAuth = OAuthProvider;

export { createAppleOAuth, type AppleOAuthConfig } from './apple.js';

export function createGoogleOAuth(config: GoogleOAuthConfig, dependencies: {
  readonly key?: CryptoKey | JWTVerifyGetKey;
  readonly fetch?: typeof fetch;
} = {}): GoogleOAuth {
  const key = dependencies.key ?? createRemoteJWKSet(new URL('https://www.googleapis.com/oauth2/v3/certs'), { timeoutDuration: 10_000 });
  const request = dependencies.fetch ?? fetch;
  return {
    authorizationUrl(input) {
      const url = new URL('https://accounts.google.com/o/oauth2/v2/auth');
      url.search = new URLSearchParams({ client_id: config.clientId, redirect_uri: config.redirectUri,
        response_type: 'code', scope: 'openid email', state: input.state, nonce: input.nonce,
        code_challenge: input.codeChallenge, code_challenge_method: 'S256', prompt: 'select_account' }).toString();
      return url.toString();
    },
    async exchange(input) {
      try {
        const response = await request('https://oauth2.googleapis.com/token', {
          method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10_000),
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({ client_id: config.clientId, client_secret: config.clientSecret,
            redirect_uri: config.redirectUri, grant_type: 'authorization_code', code: input.code, code_verifier: input.codeVerifier }),
        });
        if (!response.ok) throw new Error();
        const body: unknown = await response.json();
        if (!body || typeof body !== 'object' || !('id_token' in body) || typeof body.id_token !== 'string') throw new Error();
        const options = { algorithms: ['RS256'], issuer: ['https://accounts.google.com', 'accounts.google.com'],
          audience: config.clientId, requiredClaims: ['sub', 'iat', 'exp', 'nonce'], maxTokenAge: '10m' };
        // Keep the branches separate so TypeScript can narrow the key union for jwtVerify's overloads.
        const { payload } = typeof key === 'function'
          ? await jwtVerify(body.id_token, key, options)
          : await jwtVerify(body.id_token, key, options);
        if (payload.nonce !== input.nonce || !payload.sub || payload.sub.length > 255 ||
            payload.email_verified !== true || typeof payload.email !== 'string' ||
            !/^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(payload.email) || payload.email.length > 320 ||
            (payload.azp !== undefined && payload.azp !== config.clientId) ||
            (Array.isArray(payload.aud) && payload.aud.length > 1 && payload.azp !== config.clientId)) throw new Error();
        return { subject: payload.sub, email: payload.email.trim().toLowerCase() };
      } catch {
        throw new Error('Google authentication failed');
      }
    },
  };
}

export { createOAuthHandshake, secretHash, type OAuthFlow, type OAuthFlowStore } from './handshake.js';

export { createDesktopOAuth } from './desktop.js';
