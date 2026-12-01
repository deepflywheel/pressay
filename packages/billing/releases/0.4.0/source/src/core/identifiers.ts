const CROCKFORD_BASE32 = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

export function createCrockfordIdentifier(
  prefix: string,
  randomBytes: Uint8Array,
): string {
  if (!/^[A-Z0-9]+$/u.test(prefix)) {
    throw new TypeError('identifier prefix must be uppercase ASCII');
  }
  if (randomBytes.length === 0) {
    throw new TypeError('identifier randomness must not be empty');
  }
  let encoded = '';
  for (const byte of randomBytes) {
    encoded += CROCKFORD_BASE32[byte & 31];
  }
  return `${prefix}${encoded}`;
}
