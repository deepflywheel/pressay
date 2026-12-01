import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';

import { getServerEnv } from '../config/env.js';

/**
 * Server-side issuance, readable by any instance, but not visible in plain text for short-term loads.
 * The voice runs the channel ticket itself, as well as restoring the full text of the files stored with the ticket.
 *
 * The key is derived from the deployment session signature key using HKDF: no additional deployment Secret is added, and the old and new containers naturally share the same key.
 * `info` Perform domain separation, ensuring that the derived sub-key and signature have no overlapping purposes. The payload remains valid for no more than 10 minutes after the ticket is issued.
 * Signature key rotation allows for the invalidation of pending tickets at most once.
 *
 * `purpose` Bound as an AAD to ciphertext: A type of ciphertext that cannot be deciphered from one use case to another.
 */
const VERSION = 'v1';
const IV_BYTES = 12;
const TAG_BYTES = 16;

let cached: { readonly secret: string; readonly key: Buffer } | null = null;

function sealingKey(): Buffer {
  const secret = getServerEnv().authSecret;
  if (cached?.secret !== secret) {
    cached = {
      secret,
      key: Buffer.from(
        hkdfSync('sha256', secret, Buffer.alloc(0), 'pressay sealed-payload v1', 32),
      ),
    };
  }
  return cached.key;
}

export function sealPayload(purpose: string, value: unknown): string {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv('aes-256-gcm', sealingKey(), iv);
  cipher.setAAD(Buffer.from(purpose));
  const body = Buffer.concat([cipher.update(JSON.stringify(value), 'utf8'), cipher.final()]);
  return `${VERSION}.${Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64url')}`;
}

/** Thrown when the ciphertext is tampered with, used for purposes other than intended, or the key has been rotated; the caller handles it as invalid according to the ticket. */
export function openPayload<T>(purpose: string, sealed: string): T {
  const [version, encoded] = sealed.split('.');
  if (version !== VERSION || !encoded) throw new Error('sealed payload version mismatch');
  const raw = Buffer.from(encoded, 'base64url');
  const decipher = createDecipheriv('aes-256-gcm', sealingKey(), raw.subarray(0, IV_BYTES));
  decipher.setAAD(Buffer.from(purpose));
  decipher.setAuthTag(raw.subarray(IV_BYTES, IV_BYTES + TAG_BYTES));
  const body = Buffer.concat([
    decipher.update(raw.subarray(IV_BYTES + TAG_BYTES)),
    decipher.final(),
  ]);
  return JSON.parse(body.toString('utf8')) as T;
}
