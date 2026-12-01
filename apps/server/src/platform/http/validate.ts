import type { z } from 'zod';

import { failure, type ServiceFailure } from './service-result.js';

/**
 * Request body validation.
 *
 * The request schema in contracts is written as `{ body: {...} }`. Here, it refers to the parsed body of Fastify.
 * Adding a layer of validation means that "path parameters, query strings, and request bodies" can all be described using the same schema in the future.
 */
export function parseBody<TSchema extends z.ZodType<{ body: unknown }>>(
  schema: TSchema,
  body: unknown,
): { ok: true; body: z.infer<TSchema>['body'] } | ServiceFailure {
  const parsed = schema.safeParse({ body: body ?? {} });
  if (parsed.success) {
    return { ok: true, body: (parsed.data as { body: z.infer<TSchema>['body'] }).body };
  }

  const detail = parsed.error.issues
    .map(
      (issue) =>
        `${issue.path.filter((part) => part !== 'body').join('.') || 'body'}: ${issue.message}`,
    )
    .join('; ');
  return failure('invalid_request', `请求参数不合法（${detail}）`);
}
