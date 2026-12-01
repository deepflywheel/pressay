import type { Duplex } from 'node:stream';

/**
 * Parsing the RFC 6455 masked text frame sent by the browser.
 *
 * The fixture no longer relies on the schedule to guess when the client stops; only the actual `stop` frame arrives.
 * The final draft has just been released. Only the single-frame JSON generated during testing is implemented here; other opcodes are explicitly ignored.
 */
export function observeWebSocketJson(
  socket: Duplex,
  initialData: Buffer,
  onMessage: (message: Record<string, unknown>) => void,
): void {
  let pending = initialData;
  const consume = (chunk: Buffer): void => {
    pending = pending.length === 0 ? chunk : Buffer.concat([pending, chunk]);
    while (pending.length >= 2) {
      const first = pending[0]!;
      const second = pending[1]!;
      const opcode = first & 0x0f;
      const masked = (second & 0x80) !== 0;
      let payloadLength = second & 0x7f;
      let offset = 2;
      if (payloadLength === 126) {
        if (pending.length < offset + 2) return;
        payloadLength = pending.readUInt16BE(offset);
        offset += 2;
      } else if (payloadLength === 127) {
        if (pending.length < offset + 8) return;
        const longLength = pending.readBigUInt64BE(offset);
        if (longLength > BigInt(Number.MAX_SAFE_INTEGER)) {
          socket.destroy(new Error('WebSocket fixture frame 过大'));
          return;
        }
        payloadLength = Number(longLength);
        offset += 8;
      }
      const maskBytes = masked ? 4 : 0;
      if (pending.length < offset + maskBytes + payloadLength) return;
      const mask = masked ? pending.subarray(offset, offset + 4) : null;
      offset += maskBytes;
      const payload = Buffer.from(pending.subarray(offset, offset + payloadLength));
      pending = pending.subarray(offset + payloadLength);
      if (mask) {
        for (let index = 0; index < payload.length; index += 1) {
          payload[index] = payload[index]! ^ mask[index % 4]!;
        }
      }
      if (opcode !== 0x1) continue;
      try {
        const parsed = JSON.parse(payload.toString('utf8')) as unknown;
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          onMessage(parsed as Record<string, unknown>);
        }
      } catch {
        // Invalid fixture input should not cause the HTTP Server process to crash; the product side will still fail with protocol timeout.
      }
    }
  };
  if (initialData.length > 0) consume(Buffer.alloc(0));
  socket.on('data', consume);
}
