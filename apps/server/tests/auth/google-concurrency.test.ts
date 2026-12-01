import { afterAll, beforeAll, expect, it } from 'vitest';
import { pkceChallenge, randomSecret } from '@deepflywheel/oauth';
import { LEGAL_VERSION } from '@pressay/contracts';
import { __setPoolForTests } from '../../src/platform/db/database.js';
import { createGoogleLogin } from '../../src/modules/auth/google.js';
import { oauthRepository } from '../../src/data-access/oauth.repository.js';
import { userRepository } from '../../src/data-access/user.repository.js';
import {
  startEmbeddedPostgres,
  type EmbeddedPostgresDatabase,
} from '../helpers/embedded-postgres.js';
process.env['NODE_ENV'] = 'development';
let db: EmbeddedPostgresDatabase;
beforeAll(async () => {
  db = await startEmbeddedPostgres();
  __setPoolForTests(db.pool);
});
afterAll(async () => {
  __setPoolForTests(null);
  await db?.stop();
});
it('PostgreSQL 接受最多一个并发的赎回、删除和撤销有效证明', async () => {
  const google = createGoogleLogin({
    authorizationUrl: (input) => input.state,
    exchange: async () => ({ subject: 'concurrent-sub', email: 'parallel@example.com' }),
  })!;
  async function proof() {
    const verifier = randomSecret();
    const start = await google.start({
      client: 'desktop',
      returnUrl: 'pressay-dev://auth/google',
      codeChallenge: await pkceChallenge(verifier),
      flowId: randomSecret(),
      legalAcceptance: {
        termsVersion: LEGAL_VERSION,
        privacyVersion: LEGAL_VERSION,
        locale: 'en-US',
      },
    });
    const returned = new URL(
      await google.callback({ state: start.authorizationUrl, code: 'code' }),
    );
    return { ticket: new URLSearchParams(returned.hash.slice(1)).get('oauth_ticket')!, verifier };
  }
  const p = await proof();
  const results = await Promise.allSettled([
    oauthRepository.complete(p.ticket, p.verifier, 'desktop'),
    oauthRepository.complete(p.ticket, p.verifier, 'desktop'),
  ]);

  expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
  expect((await db.pool.query('SELECT * FROM sessions')).rows).toHaveLength(1);
  const pending = await proof();
  const user = await userRepository.findByEmail('parallel@example.com');
  await userRepository.deleteAccount(user!.id);

  await expect(
    oauthRepository.complete(pending.ticket, pending.verifier, 'desktop'),
  ).rejects.toThrow();
  expect((await db.pool.query('SELECT * FROM auth_identities')).rows).toHaveLength(0);
  expect((await db.pool.query('SELECT * FROM legal_acceptances')).rows).toHaveLength(0);
});
