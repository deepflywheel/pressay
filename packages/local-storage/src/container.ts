import type { z } from 'zod';

/**
 * Container-level reading of local files.
 *
 * There are only two types of container-level corruption: either the JSON is invalid, or the top-level types are incorrect. Everything else can be handled at the field-level / line-level fault tolerance level.
 * The incoming schema must handle field errors itself (field-level `.catch`, line-level discarding). If it still fails here...
 * It's a structural error. `catch` is not allowed at the top level: it will read "the top level is an object" as "an empty array". Next time when writing...
 * Write an empty array back to the disk, and thousands of user words will disappear silently.
 *
 * The JS store with three endpoints only uses this function to determine 'read succeeded / not found / container damaged'; isolation actions are attributed to the writer.
 */

export type LocalContainerKind = 'object' | 'array';

export type LocalFileRead<T> =
  | { readonly kind: 'ok'; readonly value: T }
  | { readonly kind: 'absent' }
  | { readonly kind: 'corrupt' };

function topLevelKind(value: unknown): LocalContainerKind | null {
  if (Array.isArray(value)) return 'array';
  if (typeof value === 'object' && value !== null) return 'object';
  return null;
}

/** `text` indicates that the file does not exist. */
export function readLocalContainer<TSchema extends z.ZodTypeAny>(
  text: string | null | undefined,
  kind: LocalContainerKind,
  schema: TSchema,
): LocalFileRead<z.infer<TSchema>> {
  if (text === null || text === undefined) return { kind: 'absent' };
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return { kind: 'corrupt' };
  }
  if (topLevelKind(json) !== kind) return { kind: 'corrupt' };
  const parsed = schema.safeParse(json);
  if (!parsed.success) return { kind: 'corrupt' };
  return { kind: 'ok', value: parsed.data as z.infer<TSchema> };
}

/** Name of the damaged isolated copy: `<name>.corrupt-<timestamp>`, the three terminals have the same spelling. */
export function corruptFileName(name: string, now: Date = new Date()): string {
  return `${name}.corrupt-${now.toISOString().replace(/[:.]/g, '-')}`;
}

/** Temporary files are fixed as `.<name>.tmp`. */
export function temporaryFileName(name: string): string {
  return `.${name}.tmp`;
}
