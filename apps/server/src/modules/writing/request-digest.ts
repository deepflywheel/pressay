import { createHash } from 'node:crypto';

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.entries(value as Record<string, unknown>)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, item]) => `${JSON.stringify(key)}:${stableJson(item)}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
}

/** requestId is merely an idempotent key; the summary only describes the actual intent of the command, and is not affected by the order of object keys. */
export function commandRequestDigest<TBody extends object>(body: TBody): string {
  const { requestId: _idempotencyKey, ...businessFields } = body as TBody & {
    readonly requestId?: unknown;
  };
  return createHash('sha256').update(stableJson(businessFields)).digest('hex');
}
