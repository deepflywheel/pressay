import { generateKeyPair } from 'node:crypto';
import { promisify } from 'node:util';

import type { PoolClient } from 'pg';
import { getPool, withTransaction } from '../platform/db/database.js';

const generate = promisify(generateKeyPair);

/** Rebuild for the first retrieval of old accounts; perform coverage checks and generation of row locks, ensuring concurrent retrievals use the same pair of keys. */
export async function accountPublicKey(userId: string, client?: PoolClient): Promise<string> {
  if (!client) {
    const cached = await getPool().query<{ encryption_public_key: string | null }>(
      'SELECT encryption_public_key FROM users WHERE id = $1',
      [userId],
    );
    if (cached.rows[0]?.encryption_public_key) return cached.rows[0].encryption_public_key;
    return withTransaction((transaction) => accountPublicKey(userId, transaction));
  }
  const locked = await client.query<{ encryption_public_key: string | null }>(
    'SELECT encryption_public_key FROM users WHERE id = $1 FOR UPDATE',
    [userId],
  );
  if (!locked.rows[0]) throw new Error('密钥所属账户不存在');
  if (locked.rows[0].encryption_public_key) return locked.rows[0].encryption_public_key;
  const { publicKey, privateKey } = await generate('rsa', {
    modulusLength: 3072,
    publicExponent: 65537,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
  await client.query(
    'UPDATE users SET encryption_public_key = $2, encryption_private_key = $3 WHERE id = $1',
    [userId, publicKey, privateKey],
  );
  return publicKey;
}

export async function accountPrivateKey(userId: string): Promise<string | null> {
  const row = await getPool().query<{ encryption_private_key: string | null }>(
    'SELECT encryption_private_key FROM users WHERE id = $1',
    [userId],
  );
  return row.rows[0]?.encryption_private_key ?? null;
}
