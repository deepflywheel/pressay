import Fastify from 'fastify';
import { vi } from 'vitest';
import { registerMeRoutes } from '../../src/modules/me/route.js';
import { sessionRepository } from '../../src/data-access/session.repository.js';
import { downloadAvatar } from '../../src/data-access/avatar.repository.js';
import { describe, expect, it } from 'vitest';
import { LEGAL_VERSION } from '@pressay/contracts';
import { googlePicture, pkceChallenge, randomSecret } from '@deepflywheel/oauth';
import { createGoogleLogin } from '../../src/modules/auth/google.js';
import { oauthRepository } from '../../src/data-access/oauth.repository.js';
import { userRepository } from '../../src/data-access/user.repository.js';
import { useIsolatedDatabase, type TestPostgresDatabase } from '../helpers/postgres-test-db.js';
process.env['NODE_ENV'] = 'development';
let db: TestPostgresDatabase;
useIsolatedDatabase((value) => {
  db = value;
});
const legalAcceptance = {
  termsVersion: LEGAL_VERSION,
  privacyVersion: LEGAL_VERSION,
  locale: 'en-US' as const,
};
async function authorize(email = 'alice@example.com', subject = 'google-sub', picture?: string) {
  const google = createGoogleLogin({
    authorizationUrl: (input) =>
      `https://accounts.google.com/o/oauth2/v2/auth?state=${input.state}`,
    exchange: async () => ({ email, subject, ...(picture ? { picture } : {}) }),
  })!;
  const verifier = randomSecret();
  const result = await google.start({
    client: 'desktop',
    returnUrl: 'pressay-dev://auth/google',
    codeChallenge: await pkceChallenge(verifier),
    flowId: randomSecret(),
    legalAcceptance,
  });
  const state = new URL(result.authorizationUrl).searchParams.get('state')!;
  const url = new URL(await google.callback({ state, code: 'google-code' }));
  const ticket = new URLSearchParams(url.hash.slice(1)).get('oauth_ticket')!;
  return { google, state, ticket, verifier };
}
describe('Google login transaction', () => {
  it('[auth.google-single-use] 重复使用邮箱账号并消耗票据', async () => {
    const existing = await userRepository.findOrCreateByEmail('alice@example.com');
    const proof = await authorize();
    const session = await oauthRepository.complete(proof.ticket, proof.verifier, 'desktop');

    expect(session.user.id).toBe(existing.id);
    expect(session.session.accessToken).toBeTruthy();
    await expect(
      oauthRepository.complete(proof.ticket, proof.verifier, 'desktop'),
    ).rejects.toThrow();
    expect((await db.pool.query('SELECT * FROM legal_acceptances')).rows).toHaveLength(1);
    await expect(proof.google.callback({ state: proof.state, code: 'replay' })).rejects.toThrow();
  });
  it('[auth.google-pkce] 错误验证器或客户端未消费有效票据', async () => {
    const proof = await authorize();

    await expect(
      oauthRepository.complete(proof.ticket, randomSecret(), 'desktop'),
    ).rejects.toThrow();
    await expect(oauthRepository.complete(proof.ticket, proof.verifier, 'web')).rejects.toThrow();
    expect(
      (await oauthRepository.complete(proof.ticket, proof.verifier, 'desktop')).user.email,
    ).toBe('alice@example.com');
  });
  it('[auth.google-rollback] 会话失败导致账号和票据消耗恢复', async () => {
    const proof = await authorize();
    await db.pool.query('ALTER TABLE sessions RENAME TO sessions_hidden');
    try {
      await expect(
        oauthRepository.complete(proof.ticket, proof.verifier, 'desktop'),
      ).rejects.toThrow();
      expect(await userRepository.findByEmail('alice@example.com')).toBeNull();
    } finally {
      await db.pool.query('ALTER TABLE sessions_hidden RENAME TO sessions');
    }

    expect(
      (await oauthRepository.complete(proof.ticket, proof.verifier, 'desktop')).user.email,
    ).toBe('alice@example.com');
  });
  it('[auth.google-identity] 身份仍有效，另一主体不可替代', async () => {
    const first = await authorize();
    const session = await oauthRepository.complete(first.ticket, first.verifier, 'desktop');
    const changed = await authorize('changed@example.com');

    expect(
      (await oauthRepository.complete(changed.ticket, changed.verifier, 'desktop')).user.id,
    ).toBe(session.user.id);

    const conflict = await authorize('alice@example.com', 'another-sub');

    await expect(
      oauthRepository.complete(conflict.ticket, conflict.verifier, 'desktop'),
    ).rejects.toThrow();
  });
});

const picture = 'https://lh3.googleusercontent.com/a/photo';
const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/lWsAAAAASUVORK5CYII=',
  'base64',
);
it('Google 登录后官网和客户端共用缓存，条件请求返回 304，换号后无法读取原图', async () => {
  const app = Fastify();
  registerMeRoutes(app);
  const upstream = vi
    .spyOn(globalThis, 'fetch')
    .mockImplementation(
      async () => new Response(png, { headers: { 'content-type': 'image/png' } }),
    );
  try {
    const { ticket, verifier } = await authorize('first@example.com', 'first', picture);
    const { user, session } = await oauthRepository.complete(ticket, verifier, 'desktop');
    expect(user.avatarVersion).toBeTruthy();
    expect(JSON.stringify(user)).not.toContain(picture);
    const url = '/v1/me/avatar';
    const website = '/v1/auth/website-sessions/current/avatar';
    const headers = { authorization: 'Bearer ' + session.accessToken };
    const cookie = { cookie: 'pressay_session=' + session.accessToken };
    const result = await app.inject({ url, headers });
    expect(result.statusCode).toBe(200);
    expect(result.rawPayload).toEqual(png);
    expect(result.headers['cache-control']).toContain('private');
    expect((await app.inject({ url: website, headers: cookie })).rawPayload).toEqual(png);
    expect(
      (
        await app.inject({
          url,
          headers: { ...headers, 'if-none-match': String(result.headers.etag) },
        })
      ).statusCode,
    ).toBe(304);
    expect(upstream).toHaveBeenCalledTimes(1);
    expect((await app.inject({ url: website, headers })).statusCode).toBe(401);
    expect((await app.inject({ url, headers: cookie })).statusCode).toBe(401);
    const other = await userRepository.findOrCreateByEmail('other@example.com');
    const next = await sessionRepository.create(other.id, 3600);
    expect(
      (await app.inject({ url, headers: { authorization: 'Bearer ' + next.token } })).statusCode,
    ).toBe(404);
    await db.pool.query("UPDATE users SET avatar_checked_at=now()-interval '2 days' WHERE id=$1", [
      user.id,
    ]);
    upstream.mockRejectedValueOnce(new Error('offline'));
    expect((await app.inject({ url, headers })).rawPayload).toEqual(png);
    expect(upstream).toHaveBeenCalledTimes(2);
  } finally {
    upstream.mockRestore();
    await app.close();
  }
});
it('拒绝非 Google 来源、伪装的图片和超出缓存上限的响应', async () => {
  for (const url of [
    'https://lh3.googleusercontent.com.example.org/a',
    'http://lh3.googleusercontent.com/a',
    'https://localhost/a',
    'invalid',
  ])
    expect(googlePicture(url)).toBeNull();
  const upstream = vi.spyOn(globalThis, 'fetch');
  try {
    for (const body of [Buffer.from('not png'), Buffer.alloc(262145)]) {
      upstream.mockResolvedValueOnce(
        new Response(body, { headers: { 'content-type': 'image/png' } }),
      );
      await expect(downloadAvatar(picture)).rejects.toThrow();
    }
  } finally {
    upstream.mockRestore();
  }
});
