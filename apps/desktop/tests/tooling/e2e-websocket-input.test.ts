import { PassThrough } from 'node:stream';

import { describe, expect, it } from 'vitest';

import { observeWebSocketJson } from '../../e2e/websocket-input.js';

function maskedTextFrame(payload: unknown): Buffer {
  const data = Buffer.from(JSON.stringify(payload));
  const mask = Buffer.from([0x13, 0x37, 0x42, 0x99]);
  const length =
    data.length < 126
      ? Buffer.from([0x81, 0x80 | data.length])
      : Buffer.from([0x81, 0x80 | 126, data.length >> 8, data.length & 0xff]);
  const masked = Buffer.from(data);
  for (let index = 0; index < masked.length; index += 1) {
    masked[index] = masked[index]! ^ mask[index % mask.length]!;
  }
  return Buffer.concat([length, mask, masked]);
}

describe('E2E WebSocket client input', () => {
  it('解析分割掩码的 JSON 帧，包括 16 位负载长度格式', () => {
    const socket = new PassThrough();
    const received: Record<string, unknown>[] = [];
    const start = maskedTextFrame({ type: 'start', padding: 'x'.repeat(160) });
    const stop = maskedTextFrame({ type: 'stop' });

    observeWebSocketJson(socket, start.subarray(0, 3), (message) => received.push(message));
    socket.write(start.subarray(3, 19));
    socket.write(Buffer.concat([start.subarray(19), stop.subarray(0, 5)]));
    socket.write(stop.subarray(5));

    expect(received).toEqual([{ type: 'start', padding: 'x'.repeat(160) }, { type: 'stop' }]);
  });
});
