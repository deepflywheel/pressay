import { Buffer } from 'node:buffer';

import { describe, expect, it } from 'vitest';

import { decodeOrderCursor, encodeOrderCursor, InvalidOrderCursorError } from '../src/index.js';

const PAID_AT = new Date('2026-08-26T12:34:56.789Z');
const ORDER_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

function encoded(payload: unknown): string {
  return Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
}

describe('versioned order cursor', () => {
  it('encodes a strict versioned object and restores its anchor', () => {
    const cursor = encodeOrderCursor({ paidAt: PAID_AT, orderId: ORDER_ID });
    expect(JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'))).toEqual({
      v: 1,
      paidAt: PAID_AT.toISOString(),
      orderId: ORDER_ID,
    });
    expect(decodeOrderCursor(cursor)).toEqual({
      paidAt: PAID_AT,
      orderId: ORDER_ID,
    });
  });

  it('reads both product legacy encodings during migration', () => {
    expect(decodeOrderCursor(encoded([PAID_AT.toISOString(), ORDER_ID]))).toEqual({
      paidAt: PAID_AT,
      orderId: ORDER_ID,
    });
    expect(
      decodeOrderCursor(
        encoded({
          paidAt: PAID_AT.toISOString(),
          orderId: ORDER_ID,
        }),
      ),
    ).toEqual({ paidAt: PAID_AT, orderId: ORDER_ID });
  });

  it.each([
    { v: 1, paidAt: PAID_AT.toISOString(), orderId: ORDER_ID, extra: true },
    { v: 2, paidAt: PAID_AT.toISOString(), orderId: ORDER_ID },
    { v: 1, paidAt: '2026-08-26T12:34:56Z', orderId: ORDER_ID },
    { v: 1, paidAt: PAID_AT.toISOString(), orderId: ORDER_ID.toUpperCase() },
    [PAID_AT.toISOString(), ORDER_ID, 'extra'],
  ])('rejects a non-canonical payload: %j', (payload) => {
    expect(() => decodeOrderCursor(encoded(payload))).toThrow(InvalidOrderCursorError);
  });

  it('rejects non-canonical Base64URL and invalid encoder input', () => {
    const cursor = encodeOrderCursor({ paidAt: PAID_AT, orderId: ORDER_ID });
    expect(() => decodeOrderCursor(`${cursor}=`)).toThrow(InvalidOrderCursorError);
    expect(() =>
      encodeOrderCursor({
        paidAt: PAID_AT,
        orderId: ORDER_ID.toUpperCase(),
      }),
    ).toThrow(InvalidOrderCursorError);
  });
});
