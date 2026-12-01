/**
 * RFC 4122 v4 UUID. Hermes does not have `crypto.randomUUID` by default.
 * Use the existing one if available, otherwise return to `Math.random`: The uuid here only serves as an idempotent key and does not handle security randomness.
 */
export function makeUuid(): string {
  const native = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto?.randomUUID;
  if (typeof native === 'function') return native.call(globalThis.crypto);
  const hex: string[] = [];
  for (let index = 0; index < 32; index += 1) {
    let nibble = Math.floor(Math.random() * 16);
    if (index === 12) nibble = 4;
    if (index === 16) nibble = (nibble & 0x3) | 0x8;
    hex.push(nibble.toString(16));
  }
  const raw = hex.join('');
  return `${raw.slice(0, 8)}-${raw.slice(8, 12)}-${raw.slice(12, 16)}-${raw.slice(16, 20)}-${raw.slice(20)}`;
}
