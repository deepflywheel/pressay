import { z } from 'zod';

export type ObjectUnknownKeysPolicy = 'strict' | 'strip' | 'passthrough';

type ObjectDefinition = z.core.$ZodObjectDef;

/**
 * Traverse the same schema layers for outbound validation and the contract direction tests.
 * Cloning the definitions preserves refinements, bounds, selectors and wrapper behavior.
 */
function mapSchema(
  schema: z.core.$ZodType,
  visitObject: (definition: ObjectDefinition) => Partial<ObjectDefinition>,
): z.core.$ZodType {
  const definition = (schema as z.core.$ZodTypes)._zod.def;
  const visit = (child: z.core.$ZodType) => mapSchema(child, visitObject);
  const clone = <T extends z.core.$ZodTypeDef>(next: T) => z.clone(schema, next);

  switch (definition.type) {
    case 'object':
      return clone({
        ...definition,
        ...visitObject(definition),
        shape: Object.fromEntries(
          Object.entries(definition.shape).map(([key, child]) => [key, visit(child)]),
        ),
      });
    case 'array':
      return clone({ ...definition, element: visit(definition.element) });
    case 'record':
      return clone({ ...definition, valueType: visit(definition.valueType) });
    case 'optional':
    case 'nullable':
    case 'default':
    case 'prefault':
    case 'catch':
      return clone({ ...definition, innerType: visit(definition.innerType) });
    case 'union':
      return clone({ ...definition, options: definition.options.map(visit) });
    case 'pipe':
      return clone({
        ...definition,
        in: visit(definition.in),
        out: visit(definition.out),
      });
    case 'string':
    case 'number':
    case 'boolean':
    case 'literal':
    case 'enum':
    case 'null':
    case 'undefined':
    case 'unknown':
    case 'any':
    case 'custom':
    case 'date':
    case 'transform':
      return schema;
    default:
      throw new Error(`未覆盖的 schema 类型：${definition.type}`);
  }
}

/** Tighten object layers for server-side checks without changing client-side response decoding. */
export function deepStrict(schema: z.ZodType): z.ZodType {
  return mapSchema(schema, () => ({ catchall: z.never() })) as z.ZodType;
}

export function collectObjectPolicies(schema: z.ZodType): ObjectUnknownKeysPolicy[] {
  const policies: ObjectUnknownKeysPolicy[] = [];
  mapSchema(schema, ({ catchall }) => {
    policies.push(
      !catchall ? 'strip' : catchall._zod.def.type === 'never' ? 'strict' : 'passthrough',
    );
    return {};
  });
  return policies;
}
