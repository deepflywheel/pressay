import { createDecipheriv, generateKeyPairSync, privateDecrypt } from 'node:crypto';
import { ENCRYPTED_CONTEXT_SCHEMA, DICTATION_CONTEXT_SCHEMA } from '@pressay/contracts';

const keys = generateKeyPairSync('rsa', { modulusLength: 3072 });
export const publicKey = keys.publicKey.export({ type: 'spki', format: 'pem' }).toString();

export function readContext(value: unknown) {
  if (value == null) return null;
  const envelope = ENCRYPTED_CONTEXT_SCHEMA.parse(value);
  const key = privateDecrypt(
    { key: keys.privateKey, oaepHash: 'sha256' },
    Buffer.from(envelope._key, 'base64'),
  );
  const data = Buffer.from(envelope._data, 'base64');
  const aes = createDecipheriv('aes-256-gcm', key, Buffer.alloc(12));
  aes.setAuthTag(data.subarray(-16));
  return DICTATION_CONTEXT_SCHEMA.parse(
    JSON.parse(Buffer.concat([aes.update(data.subarray(0, -16)), aes.final()]).toString('utf8')),
  );
}
