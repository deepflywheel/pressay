import { describe, expect, it } from 'vitest';
import { LEGAL_VERSION } from '@pressay/contracts';
import { pkceChallenge, randomSecret } from '@deepflywheel/oauth';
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
async function authorize(email = 'alice@example.com', subject = 'google-sub') {
  const google = createGoogleLogin({
    authorizationUrl: (input) =>
      `https://accounts.google.com/o/oauth2/v2/auth?state=${input.state}`,
    exchange: async () => ({ email, subject }),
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
