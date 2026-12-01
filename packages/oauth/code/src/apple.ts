import { createRemoteJWKSet, importPKCS8, jwtVerify, SignJWT, type JWTVerifyGetKey } from 'jose';
import type { OAuthProvider } from './provider.js';

export interface AppleOAuthConfig {
  readonly clientId: string;
  readonly teamId: string;
  readonly keyId: string;
  readonly privateKey: string;
  readonly redirectUri: string;
}

export function createAppleOAuth(
  config: AppleOAuthConfig,
  dependencies: {
    readonly key?: CryptoKey | JWTVerifyGetKey;
    readonly fetch?: typeof fetch;
  } = {},
): OAuthProvider {
  const key =
    dependencies.key ??
    createRemoteJWKSet(new URL('https://appleid.apple.com/auth/keys'), { timeoutDuration: 10_000 });
  const request = dependencies.fetch ?? fetch;
  // Parse only when exchanging: rejected imports remain within the sanitized provider error boundary.
  return {
    authorizationUrl(input) {
      const url = new URL('https://appleid.apple.com/auth/authorize');
      url.search = new URLSearchParams({
        client_id: config.clientId,
        redirect_uri: config.redirectUri,
        response_type: 'code',
        response_mode: 'form_post',
        scope: 'email',
        state: input.state,
        nonce: input.nonce,
      }).toString();
      return url.toString();
    },
    async exchange(input) {
      try {
        const signingKey = await importPKCS8(config.privateKey.replaceAll('\\n', '\n'), 'ES256');
        const secret = await new SignJWT({})
          .setProtectedHeader({ alg: 'ES256', kid: config.keyId })
          .setIssuer(config.teamId)
          .setSubject(config.clientId)
          .setAudience('https://appleid.apple.com')
          .setIssuedAt()
          .setExpirationTime('5m')
          .sign(signingKey);
        const response = await request('https://appleid.apple.com/auth/token', {
          method: 'POST',
          redirect: 'error',
          signal: AbortSignal.timeout(10_000),
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({
            client_id: config.clientId,
            client_secret: secret,
            redirect_uri: config.redirectUri,
            grant_type: 'authorization_code',
            code: input.code,
          }),
        });
        if (!response.ok) throw new Error();
        const body: unknown = await response.json();
        if (
          !body ||
          typeof body !== 'object' ||
          !('id_token' in body) ||
          typeof body.id_token !== 'string'
        )
          throw new Error();
        const options = {
          algorithms: ['RS256'],
          issuer: 'https://appleid.apple.com',
          audience: config.clientId,
          requiredClaims: ['sub', 'iat', 'exp', 'nonce'],
          maxTokenAge: '10m',
        };
        const { payload } =
          typeof key === 'function'
            ? await jwtVerify(body.id_token, key, options)
            : await jwtVerify(body.id_token, key, options);
        if (
          payload.nonce !== input.nonce ||
          !payload.sub ||
          payload.sub.length > 255 ||
          (payload.email_verified !== true && payload.email_verified !== 'true') ||
          typeof payload.email !== 'string' ||
          !/^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(payload.email) ||
          payload.email.length > 320
        )
          throw new Error();
        return { subject: payload.sub, email: payload.email.trim().toLowerCase() };
      } catch {
        throw new Error('Apple authentication failed');
      }
    },
  };
}
