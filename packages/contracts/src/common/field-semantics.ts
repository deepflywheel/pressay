import type { z } from 'zod';

const TEST_ID = /^[a-z0-9]+(?:-[a-z0-9]+)*\.[a-z0-9]+(?:-[a-z0-9]+)*$/u;
const FIELD_INVARIANTS = new WeakMap<z.ZodTypeAny, readonly string[]>();

/**
 * Bind the invariant contract for Zod refine/preprocess/transform, which cannot be normalized to a common field operator.
 *
 * WeakMap does not change the runtime shape of the schema; field reconciliation reads these IDs along the wrapper chain and requires documentation.
 * `语义 invariant([<test-id>])` and invariant declarations are present together with behavioral tests.
 */
export function withContractFieldInvariant<TSchema extends z.ZodTypeAny>(
  schema: TSchema,
  ...testIds: readonly string[]
): TSchema {
  if (testIds.length === 0) throw new Error('字段语义至少需要一个契约不变量 id');
  for (const testId of testIds) {
    if (!TEST_ID.test(testId)) throw new Error(`字段语义 test-id 不合法：${testId}`);
  }
  FIELD_INVARIANTS.set(schema, Object.freeze([...new Set(testIds)]));
  return schema;
}

/** For reading only by contract fields reconciliation; business code does not follow this metadata branch. */
export function contractFieldInvariantIds(schema: z.ZodTypeAny): readonly string[] {
  return FIELD_INVARIANTS.get(schema) ?? [];
}
