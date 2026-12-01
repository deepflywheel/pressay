import { Buffer } from 'node:buffer';

const CANONICAL_UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const BASE64URL = /^[A-Za-z0-9_-]+$/u;

export const ORDER_CURSOR_VERSION = 1 as const;

export interface OrderCursorAnchor {
  readonly paidAt: Date;
  readonly orderId: string;
}

export class InvalidOrderCursorError extends TypeError {
  constructor() {
    super('invalid order cursor');
    this.name = 'InvalidOrderCursorError';
  }
}

function invalid(): never {
  throw new InvalidOrderCursorError();
}

function exactKeys(
  value: Record<string, unknown>,
  expected: readonly string[],
): boolean {
  const keys = Object.keys(value);
  return keys.length === expected.length &&
    expected.every((key) => Object.hasOwn(value, key));
}

function parseAnchor(paidAtValue: unknown, orderId: unknown): OrderCursorAnchor {
  if (
    typeof paidAtValue !== 'string' ||
    typeof orderId !== 'string' ||
    !CANONICAL_UUID.test(orderId)
  ) {
    return invalid();
  }
  const paidAt = new Date(paidAtValue);
  if (
    !Number.isFinite(paidAt.getTime()) ||
    paidAt.toISOString() !== paidAtValue
  ) {
    return invalid();
  }
  return { paidAt, orderId };
}

function decodePayload(payload: unknown): OrderCursorAnchor {
  if (Array.isArray(payload)) {
    if (payload.length !== 2) return invalid();
    return parseAnchor(payload[0], payload[1]);
  }
  if (typeof payload !== 'object' || payload === null) return invalid();
  const record = payload as Record<string, unknown>;
  if (exactKeys(record, ['v', 'paidAt', 'orderId'])) {
    if (record.v !== ORDER_CURSOR_VERSION) return invalid();
    return parseAnchor(record.paidAt, record.orderId);
  }
  if (exactKeys(record, ['paidAt', 'orderId'])) {
    return parseAnchor(record.paidAt, record.orderId);
  }
  return invalid();
}

export function encodeOrderCursor(anchor: OrderCursorAnchor): string {
  if (
    !(anchor.paidAt instanceof Date) ||
    !Number.isFinite(anchor.paidAt.getTime()) ||
    !CANONICAL_UUID.test(anchor.orderId)
  ) {
    return invalid();
  }
  const payload = JSON.stringify({
    v: ORDER_CURSOR_VERSION,
    paidAt: anchor.paidAt.toISOString(),
    orderId: anchor.orderId,
  });
  return Buffer.from(payload, 'utf8').toString('base64url');
}

export function decodeOrderCursor(value: string): OrderCursorAnchor {
  try {
    if (!BASE64URL.test(value)) return invalid();
    const bytes = Buffer.from(value, 'base64url');
    if (bytes.toString('base64url') !== value) return invalid();
    return decodePayload(JSON.parse(bytes.toString('utf8')) as unknown);
  } catch (error) {
    if (error instanceof InvalidOrderCursorError) throw error;
    return invalid();
  }
}
