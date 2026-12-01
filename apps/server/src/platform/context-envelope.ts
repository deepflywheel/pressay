import { constants, createDecipheriv, privateDecrypt } from 'node:crypto';
import {
  DICTATION_CONTEXT_SCHEMA,
  ENCRYPTED_CONTEXT_SCHEMA,
  type DictationContext,
  type EncryptedContext,
} from '@pressay/contracts';

/** Only bad envelopes marked with ciphertext are processed; other fields continue to undergo full request validation. */
export function discardMalformedContext(
  container: unknown,
  fallback: null | undefined | DictationContext,
): void {
  if (!container || typeof container !== 'object' || !('context' in container)) return;
  const value = container.context;
  if (
    value &&
    typeof value === 'object' &&
    '_encrypted' in value &&
    !ENCRYPTED_CONTEXT_SCHEMA.safeParse(value).success
  ) {
    container.context = fallback;
  }
}

/** The private key is only obtained from the self-authenticated account; the authentication tag verification and plaintext check must both pass before it is handed over to the business. */
export function openContext(
  context: DictationContext | EncryptedContext | null | undefined,
  privateKey?: string | null,
): DictationContext | undefined {
  if (!context) return undefined;
  if (!('_encrypted' in context)) return context;
  if (!privateKey) return undefined;
  try {
    const key = privateDecrypt(
      { key: privateKey, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' },
      Buffer.from(context._key, 'base64'),
    );
    const data = Buffer.from(context._data, 'base64');
    const decipher = createDecipheriv('aes-256-gcm', key, Buffer.alloc(12), { authTagLength: 16 });
    decipher.setAuthTag(data.subarray(-16));
    const plain = Buffer.concat([decipher.update(data.subarray(0, -16)), decipher.final()]);
    return DICTATION_CONTEXT_SCHEMA.parse(JSON.parse(plain.toString('utf8')));
  } catch {
    return undefined;
  }
}
