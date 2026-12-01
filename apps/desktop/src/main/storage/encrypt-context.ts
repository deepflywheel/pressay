import { constants, createCipheriv, publicEncrypt, randomBytes } from 'node:crypto';
import type { DictationContext, EncryptedContext } from '@pressay/contracts';

/** The all-zero IV is only paired with the newly generated AES key this time; retrying encryption also requires re-seeding with a random key. */
export function encryptContext(
  context: DictationContext,
  publicKey?: string,
): EncryptedContext | null {
  if (!publicKey) return null;
  try {
    const key = randomBytes(32);
    const wrapped = publicEncrypt(
      { key: publicKey, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' },
      key,
    );
    if (wrapped.length !== 384) return null;
    const cipher = createCipheriv('aes-256-gcm', key, Buffer.alloc(12));
    const data = Buffer.concat([
      cipher.update(JSON.stringify(context), 'utf8'),
      cipher.final(),
      cipher.getAuthTag(),
    ]);
    return {
      _encrypted: true,
      _v: 1,
      _type: 'json',
      _key: wrapped.toString('base64'),
      _data: data.toString('base64'),
    };
  } catch {
    return null;
  }
}
