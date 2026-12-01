import { z } from 'zod';

/**
 * Asymmetric direction of the contract.
 *
 * Request and upstream messages strict: Unknown fields are rejected directly, privacy assertions (server only accepts full text in the editing area, etc.)
 * Executed by schema rather than code review. Response and downstream messages are stripped: client-side release stripped out.
 * Ignoring unknown fields, the addition of new response fields on the server does not constitute a destructive change.
 *
 * The server's own sending side still needs to exhaust each field—excluding internal facts such as keys and models. This half sentence is from this document.
 * Support: Test and non-production environments use `deepStrict` to tighten the response schema layer by layer and verify the actual response.
 * No additional costs for producing hot paths.
 */

type FirstPartyDef = { readonly typeName: z.ZodFirstPartyTypeKind };

function typeNameOf(schema: z.ZodTypeAny): z.ZodFirstPartyTypeKind {
  return (schema._def as FirstPartyDef).typeName;
}

/** Leaf types that do not contain object layers and do not require recursion. */
const LEAF_TYPES = new Set<z.ZodFirstPartyTypeKind>([
  z.ZodFirstPartyTypeKind.ZodString,
  z.ZodFirstPartyTypeKind.ZodNumber,
  z.ZodFirstPartyTypeKind.ZodBoolean,
  z.ZodFirstPartyTypeKind.ZodLiteral,
  z.ZodFirstPartyTypeKind.ZodEnum,
  z.ZodFirstPartyTypeKind.ZodNativeEnum,
  z.ZodFirstPartyTypeKind.ZodNull,
  z.ZodFirstPartyTypeKind.ZodUndefined,
  z.ZodFirstPartyTypeKind.ZodUnknown,
  z.ZodFirstPartyTypeKind.ZodAny,
  z.ZodFirstPartyTypeKind.ZodDate,
]);

/**
 * Reconstruct the schema layer by layer, tighten each object layer to strict; perform remaining verifications (min/max, regex, refine).
 * Leave it as default. Throw an error if encountering an unoverridden composite type—silent tolerance may lead to "send exhaustion".
 * This guarantee will quietly expire, and new types must be explicitly integrated.
 */
export function deepStrict(schema: z.ZodTypeAny): z.ZodTypeAny {
  const typeName = typeNameOf(schema);
  if (LEAF_TYPES.has(typeName)) return schema;

  switch (typeName) {
    case z.ZodFirstPartyTypeKind.ZodObject: {
      const object = schema as z.AnyZodObject;
      const shape = Object.fromEntries(
        Object.entries(object.shape).map(([key, value]) => [
          key,
          deepStrict(value as z.ZodTypeAny),
        ]),
      );
      return new z.ZodObject({ ...object._def, shape: () => shape, unknownKeys: 'strict' });
    }
    case z.ZodFirstPartyTypeKind.ZodArray: {
      const def = schema._def as z.ZodArrayDef;
      return new z.ZodArray({ ...def, type: deepStrict(def.type) });
    }
    case z.ZodFirstPartyTypeKind.ZodRecord: {
      // Key set not closed mapping: Only the object layer of values is tightened, keys are not affected by strict mode.
      const def = schema._def as z.ZodRecordDef;
      return new z.ZodRecord({ ...def, valueType: deepStrict(def.valueType) });
    }
    case z.ZodFirstPartyTypeKind.ZodOptional: {
      const def = schema._def as z.ZodOptionalDef;
      return new z.ZodOptional({ ...def, innerType: deepStrict(def.innerType) });
    }
    case z.ZodFirstPartyTypeKind.ZodNullable: {
      const def = schema._def as z.ZodNullableDef;
      return new z.ZodNullable({ ...def, innerType: deepStrict(def.innerType) });
    }
    case z.ZodFirstPartyTypeKind.ZodDefault: {
      const def = schema._def as z.ZodDefaultDef;
      return new z.ZodDefault({ ...def, innerType: deepStrict(def.innerType) });
    }
    case z.ZodFirstPartyTypeKind.ZodCatch: {
      const def = schema._def as z.ZodCatchDef;
      return new z.ZodCatch({ ...def, innerType: deepStrict(def.innerType) });
    }
    case z.ZodFirstPartyTypeKind.ZodEffects: {
      const def = schema._def as z.ZodEffectsDef;
      return new z.ZodEffects({ ...def, schema: deepStrict(def.schema) });
    }
    case z.ZodFirstPartyTypeKind.ZodUnion: {
      const def = schema._def as z.ZodUnionDef;
      const options = def.options.map((option) => deepStrict(option));
      return new z.ZodUnion({ ...def, options: options as unknown as typeof def.options });
    }
    case z.ZodFirstPartyTypeKind.ZodDiscriminatedUnion: {
      const def = schema._def as z.ZodDiscriminatedUnionDef<string>;
      const options = def.options.map((option) => deepStrict(option) as z.AnyZodObject);
      return z.discriminatedUnion(
        def.discriminator,
        options as unknown as [
          z.ZodDiscriminatedUnionOption<string>,
          ...z.ZodDiscriminatedUnionOption<string>[],
        ],
      );
    }
    default:
      throw new Error(`deepStrict 未覆盖的 schema 类型：${typeName}`);
  }
}

export type ObjectUnknownKeysPolicy = 'strict' | 'strip' | 'passthrough';

/**
 * Collect the unknown field policies for each object layer in the schema, for use in direction guard test assertions:
 * The request side is strictly defined, while the response side does not contain strict definitions. The traversal scope is consistent with `deepStrict`.
 * Uncovered types also throw errors.
 */
export function collectObjectPolicies(schema: z.ZodTypeAny): ObjectUnknownKeysPolicy[] {
  const typeName = typeNameOf(schema);
  if (LEAF_TYPES.has(typeName)) return [];

  switch (typeName) {
    case z.ZodFirstPartyTypeKind.ZodObject: {
      const object = schema as z.AnyZodObject;
      const own = (object._def.unknownKeys as z.ZodTypeAny | ObjectUnknownKeysPolicy) ?? 'strip';
      const policy: ObjectUnknownKeysPolicy = typeof own === 'string' ? own : 'strip';
      return [
        policy,
        ...Object.values(object.shape).flatMap((value) =>
          collectObjectPolicies(value as z.ZodTypeAny),
        ),
      ];
    }
    case z.ZodFirstPartyTypeKind.ZodArray:
      return collectObjectPolicies((schema._def as z.ZodArrayDef).type);
    case z.ZodFirstPartyTypeKind.ZodRecord:
      return collectObjectPolicies((schema._def as z.ZodRecordDef).valueType);
    case z.ZodFirstPartyTypeKind.ZodOptional:
      return collectObjectPolicies((schema._def as z.ZodOptionalDef).innerType);
    case z.ZodFirstPartyTypeKind.ZodNullable:
      return collectObjectPolicies((schema._def as z.ZodNullableDef).innerType);
    case z.ZodFirstPartyTypeKind.ZodDefault:
      return collectObjectPolicies((schema._def as z.ZodDefaultDef).innerType);
    case z.ZodFirstPartyTypeKind.ZodCatch:
      return collectObjectPolicies((schema._def as z.ZodCatchDef).innerType);
    case z.ZodFirstPartyTypeKind.ZodEffects:
      return collectObjectPolicies((schema._def as z.ZodEffectsDef).schema);
    case z.ZodFirstPartyTypeKind.ZodUnion:
      return (schema._def as z.ZodUnionDef).options.flatMap((option) =>
        collectObjectPolicies(option),
      );
    case z.ZodFirstPartyTypeKind.ZodDiscriminatedUnion:
      return (schema._def as z.ZodDiscriminatedUnionDef<string>).options.flatMap((option) =>
        collectObjectPolicies(option),
      );
    default:
      throw new Error(`collectObjectPolicies 未覆盖的 schema 类型：${typeName}`);
  }
}
