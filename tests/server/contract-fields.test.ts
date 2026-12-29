import { hasContractDocuments } from '../../packages/contracts/testing/documentation.mjs';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { beforeAll, describe, expect, it } from 'vitest';
import type { z } from 'zod';

import * as contracts from '../../artifacts/shared/packages/contracts/dist/index.js';
import {
  API_ERROR_ACTION,
  API_ERROR_CODE_SCHEMA,
  API_ERROR_STATUS,
  CLIENT_ACTIONS,
  contractFieldInvariantIds,
  contractUtf16MaxLength,
  NO_CONTENT_RESPONSE_SCHEMA,
  SPEECH_FLOW_CLIENT_MESSAGE_SCHEMA,
  SPEECH_FLOW_ERROR_REASON_SCHEMA,
  SPEECH_FLOW_SERVER_MESSAGE_SCHEMA,
  SPEECH_RUN_CHANNEL_ROUTE,
} from '../../artifacts/shared/packages/contracts/dist/index.js';

import { parseApiDocument } from '../../scripts/toolchain/scripts/contracts/grammar.mjs';

import { API_PREFIX } from '../../apps/server/src/app.js';
import { loadContractDocuments } from './contract-documents.js';

/**
 * Field-level reconciliation: Contract document ↔ Machine Contract Package (the first projection of the contract verification rules "Projection Registration").
 *
 * The document is read only from grammar.mjs (uniform syntax: invented by the tester for regular expression validation); zod schema is processed via `_zod.def`
 * Group into the same structure, then compare each field individually. If there is one more field on either side, or if the value range is changed, or if an enumeration member is missing, it will be marked in red here.
 */

const HERE = dirname(fileURLToPath(import.meta.url));

/* -------------------------------------------------------------------------- */
/* Document nodes returned by grammar.mjs (recorded according to the morphological declarations in grammar.test.mjs, no additional syntax provided)        */
/* -------------------------------------------------------------------------- */

type TypeNode =
  | { kind: 'scalar'; name: string; min?: number | null; max?: number | null }
  | { kind: 'enum'; values: string[] }
  | { kind: 'literal'; value: string }
  | { kind: 'array'; item: TypeNode; min?: number | null; max?: number | null }
  | { kind: 'union'; members: TypeNode[] }
  | { kind: 'ref'; name: string };

type FieldSemantic =
  | { kind: 'trim' | 'lowercase' | 'email' | 'url' | 'datetime-offset' | 'coerce' }
  | { kind: 'regex'; source: string; flags: string }
  | { kind: 'invariant'; testId: string };

interface DocField {
  name: string;
  type: TypeNode;
  optional: boolean;
  nullable: boolean;
  default: string | null;
  semantics: FieldSemantic[];
  description: string;
  lineNumber: number;
  children: DocField[];
}

/** Container line: `不适用` → null; can also use named reference directly → { type }; otherwise, use field tree. */
type DocContainer = null | DocField[] | { type: TypeNode; description: string };

interface DocError {
  status: number;
  code: string;
  lineNumber: number;
}
interface DocMessage {
  type: string;
  description: string;
  fields: DocField[];
  closeReason?: boolean;
}

interface DocEndpoint {
  method: string;
  path: string;
  lineNumber: number;
  delivery: 'WS' | 'SSE' | null;
  request: {
    auth: string;
    idempotent: boolean;
    headers: DocField[];
    pathParams: DocContainer;
    queryParams: DocContainer;
    body: DocContainer;
  };
  response: { statuses: number[]; headers: DocField[]; body: DocContainer };
  errors: DocError[];
  handshakeErrors: DocError[];
  upstream: DocMessage[];
  downstream: DocMessage[];
  invariants: { testId: string | null; undecided: boolean; text: string; lineNumber: number }[];
}

interface NamedSchema {
  name: string;
  lineNumber: number;
  fields: DocField[];
  scalar: {
    type: TypeNode;
    semantics: FieldSemantic[];
    description: string;
    lineNumber: number;
  } | null;
}

interface ApiDocument {
  file: string;
  namedSchemas: Map<string, NamedSchema>;
  authForms: { name: string }[];
  exitTable: {
    status: number;
    code: string;
    layer: string;
    condition: string;
    lineNumber: number;
  }[];
  errorActions: { code: string; action: string; description: string; lineNumber: number }[];
  endpoints: DocEndpoint[];
  invariants: { testId: string | null; undecided: boolean; text: string; lineNumber: number }[];
}

interface LoadedDocs {
  documents: ApiDocument[];
  parseErrors: string[];
  /** Named schema after full directory merging; duplicate definitions of the same name will fail (unique ownership of facts). */
  named: Map<string, NamedSchema & { file: string }>;
  duplicateNames: string[];
  authForms: Set<string>;
  exitTable: ApiDocument['exitTable'];
  errorActions: ApiDocument['errorActions'];
}

function loadApiDocs(): LoadedDocs {
  const { documents, parseErrors } = loadContractDocuments('api', parseApiDocument);
  const loaded: LoadedDocs = {
    documents: [],
    parseErrors,
    named: new Map(),
    duplicateNames: [],
    authForms: new Set(),
    exitTable: [],
    errorActions: [],
  };
  for (const { file, document: parsed } of documents) {
    const document = parsed as unknown as ApiDocument;
    loaded.documents.push(document);
    for (const [name, schema] of document.namedSchemas) {
      if (loaded.named.has(name))
        loaded.duplicateNames.push(`${name}（${loaded.named.get(name)?.file} 与 ${file}）`);
      else loaded.named.set(name, { ...schema, file });
    }
    for (const form of document.authForms) loaded.authForms.add(form.name);
    loaded.exitTable.push(...document.exitTable);
    loaded.errorActions.push(...document.errorActions);
  }
  return loaded;
}

let DOCS: LoadedDocs;

/* -------------------------------------------------------------------------- */
/* Normalized Shape: Both the document type node and zod schema are placed here, and then a structural comparison is performed.                        */
/* -------------------------------------------------------------------------- */

type Shape = (
  | {
      kind: 'string';
      min?: number;
      max?: number;
      format?: 'datetime' | 'uuid';
    }
  | { kind: 'number'; int: boolean; min?: number; max?: number }
  | { kind: 'boolean' }
  | { kind: 'null' }
  | { kind: 'unknown' }
  | { kind: 'literal'; value: string }
  | { kind: 'enum'; values: string[] }
  | { kind: 'array'; item: Shape; min?: number; max?: number }
  | { kind: 'object'; fields: Record<string, FieldShape> }
  | { kind: 'union'; members: Shape[] }
  | { kind: 'record'; value: Shape }
  | { kind: 'tuple'; items: Shape[] }
) & { semantics?: FieldSemantic[] };

interface FieldShape {
  shape: Shape;
  optional: boolean;
  default?: string;
}

function canonical(shape: Shape): string {
  return JSON.stringify(shape, (_key, value: unknown) => {
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      return Object.fromEntries(
        Object.entries(value as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b)),
      );
    }
    return value;
  });
}

/** Union flattening, deduplication, sorting; a single member union degenerates to that member. */
function union(members: Shape[]): Shape {
  const flat: Shape[] = [];
  for (const member of members) {
    if (member.kind === 'union') flat.push(...member.members);
    else flat.push(member);
  }
  const unique = new Map<string, Shape>();
  for (const member of flat) unique.set(canonical(member), member);
  const sorted = [...unique.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([, member]) => member);
  if (sorted.length === 1) return sorted[0] as Shape;
  return { kind: 'union', members: sorted };
}

function withBounds<T extends Shape>(
  shape: T,
  min: number | null | undefined,
  max: number | null | undefined,
): T {
  // Only strings/numbers/arrays have boundaries; generics are stored on the Shape.
  // `{min?; max?}` Above——The latter will cause TS to infer the input parameters as that anonymous object type, thus
  // `kind` becomes an unnecessary attribute, losing all information about the shape of the entire chain.
  const bounded = shape as T & { min?: number; max?: number };
  if (typeof min === 'number') bounded.min = min;
  if (typeof max === 'number') bounded.max = max;
  return bounded;
}

function withSemantics<T extends Shape>(shape: T, semantics: readonly FieldSemantic[]): T {
  if (semantics.length === 0) return shape;
  return { ...shape, semantics: [...(shape.semantics ?? []), ...semantics] } as T;
}

/** Nullable is container semantics; the field operator acts on actual non-null values, isomorphic to Zod `.nullable()`. */
function withFieldSemantics(shape: Shape, semantics: readonly FieldSemantic[]): Shape {
  if (shape.kind !== 'union' || !shape.members.some((member) => member.kind === 'null')) {
    return withSemantics(shape, semantics);
  }
  return union(
    shape.members.map((member) =>
      member.kind === 'null' ? member : withSemantics(member, semantics),
    ),
  );
}

/* ------------------------------- Document → Shape ------------------------------- */

function docTypeToShape(node: TypeNode, stack: string[]): Shape {
  switch (node.kind) {
    case 'scalar':
      switch (node.name) {
        case 'string':
          return withBounds({ kind: 'string' }, node.min, node.max);
        case 'int':
          return withBounds({ kind: 'number', int: true }, node.min, node.max);
        case 'number':
          return withBounds({ kind: 'number', int: false }, node.min, node.max);
        case 'boolean':
          return { kind: 'boolean' };
        case 'null':
          return { kind: 'null' };
        case 'uuid':
          return { kind: 'string', format: 'uuid' };
        case 'datetime':
          return { kind: 'string', format: 'datetime' };
        case 'jsonObject':
          return { kind: 'record', value: { kind: 'unknown' } };
        case 'object':
          // When writing an object in the parent line, the child fields are located on children, processed by docFieldToShape; a bare object is an empty object.
          return { kind: 'object', fields: {} };
        default:
          throw new Error(`未知标量记号：${node.name}`);
      }
    case 'enum':
      return { kind: 'enum', values: [...node.values].sort() };
    case 'literal':
      return { kind: 'literal', value: node.value };
    case 'array':
      return withBounds(
        { kind: 'array', item: docTypeToShape(node.item, stack) },
        node.min,
        node.max,
      );
    case 'union':
      return union(node.members.map((member) => docTypeToShape(member, stack)));
    case 'ref':
      return docRefToShape(node.name, stack);
  }
}

function docRefToShape(name: string, stack: string[]): Shape {
  const schema = DOCS.named.get(name);
  if (!schema)
    throw new Error(`具名引用 ${name} 没有定义（同文件 Schema 章节或 _shared.md 均未找到）`);
  if (stack.includes(name)) throw new Error(`具名引用成环：${[...stack, name].join(' → ')}`);
  const next = [...stack, name];
  if (schema.scalar) {
    return withFieldSemantics(docTypeToShape(schema.scalar.type, next), schema.scalar.semantics);
  }
  return docFieldsToShape(schema.fields, next);
}

/** Subfields of `object` and `object[]` (as well as deeper nested arrays) are listed in a sub-list indented under the parent line. */
function docTypeWithChildren(node: TypeNode, children: DocField[], stack: string[]): Shape {
  if (node.kind === 'scalar' && node.name === 'object') return docFieldsToShape(children, stack);
  if (node.kind === 'array') {
    return withBounds(
      { kind: 'array', item: docTypeWithChildren(node.item, children, stack) },
      node.min,
      node.max,
    );
  }
  return docTypeToShape(node, stack);
}

function docFieldToShape(field: DocField, stack: string[]): FieldShape {
  const shape = withFieldSemantics(
    docTypeWithChildren(field.type, field.children, stack),
    field.semantics,
  );
  const result: FieldShape = { shape, optional: field.optional };
  if (field.default !== null) result.default = field.default;
  return result;
}

function docFieldsToShape(fields: DocField[], stack: string[] = []): Shape {
  const result: Record<string, FieldShape> = {};
  for (const field of fields) result[field.name] = docFieldToShape(field, stack);
  return { kind: 'object', fields: result };
}

function docContainerToShape(container: Exclude<DocContainer, null>): Shape {
  if (Array.isArray(container)) return docFieldsToShape(container);
  return docTypeToShape(container.type, []);
}

/* -------------------------------- zod → Shape -------------------------------- */

type AnyDef = Record<string, unknown> & { type: string; checks?: readonly ZodCheck[] };

interface ZodCheck {
  _zod: { def: ZodCheckDef };
}

/** A check from maxUtf16Length is the contract's `max`, counted in UTF-16 code units. */
interface CheckEntry extends ZodCheckDef {
  utf16Max?: number;
}

interface ZodCheckDef {
  check: string;
  format?: string;
  value?: unknown;
  inclusive?: boolean;
  minimum?: number;
  maximum?: number;
  length?: number;
  offset?: boolean;
  pattern?: RegExp;
  tx?: (value: string) => string;
}

/** Zod 4 keeps a schema's definition at `_zod.def`, tagged by `type`. */
function defOf(schema: z.ZodTypeAny): AnyDef {
  return (schema as unknown as { _zod: { def: AnyDef } })._zod.def;
}

function checksOf(def: AnyDef): CheckEntry[] {
  return (def.checks ?? []).map((check) => ({
    ...check._zod.def,
    utf16Max: contractUtf16MaxLength(check),
  }));
}

/**
 * Zod 4 clones a schema for every `.refine()`/`.check()`/`.min()` and keeps the original as `_zod.parent`,
 * so invariants bound before such a clone are found along the parent chain, outermost first.
 */
function invariantIdsOf(schema: z.ZodTypeAny): string[] {
  const ids: string[] = [];
  for (
    let current: z.ZodTypeAny | undefined = schema;
    current;
    current = (current as unknown as { _zod: { parent?: z.ZodTypeAny } })._zod.parent
  ) {
    for (const id of contractFieldInvariantIds(current)) if (!ids.includes(id)) ids.push(id);
  }
  return ids;
}

function stringifyDefault(value: unknown): string {
  return typeof value === 'string' ? value : JSON.stringify(value);
}

/** Refinements are `custom` checks on the schema itself in Zod 4; they cannot be normalized, so they need a named invariant. */
function assertRefinementsBound(schema: z.ZodTypeAny, def: AnyDef): void {
  if (
    checksOf(def).some((check) => check.check === 'custom' && check.utf16Max === undefined) &&
    invariantIdsOf(schema).length === 0
  ) {
    throw new Error('refine 必须用 withContractFieldInvariant 绑定具名契约不变量，不能静默剥掉');
  }
}

/** Remove the packaging layer, record optional, nullable, and default values; then shape the remaining core. */
function zodToField(schema: z.ZodTypeAny): FieldShape {
  let current = schema;
  let optional = false;
  let nullable = false;
  let defaultValue: string | undefined;
  const wrapperSemantics: FieldSemantic[] = [];
  for (;;) {
    const def = defOf(current);
    const invariantIds = invariantIdsOf(current);
    wrapperSemantics.push(
      ...invariantIds.map((testId): FieldSemantic => ({ kind: 'invariant', testId })),
    );
    assertRefinementsBound(current, def);
    if (def.type === 'optional') {
      optional = true;
      current = def['innerType'] as z.ZodTypeAny;
    } else if (def.type === 'nullable') {
      nullable = true;
      current = def['innerType'] as z.ZodTypeAny;
    } else if (def.type === 'default') {
      defaultValue = stringifyDefault(def['defaultValue']);
      current = def['innerType'] as z.ZodTypeAny;
    } else if (def.type === 'catch' || def.type === 'readonly') {
      current = def['innerType'] as z.ZodTypeAny;
    } else if (def.type === 'lazy') {
      current = (def['getter'] as () => z.ZodTypeAny)();
    } else if (def.type === 'pipe') {
      // `.transform()` and `.pipe()` both become pipes in Zod 4.
      if (invariantIds.length === 0) {
        throw new Error(
          'transform／pipe 必须用 withContractFieldInvariant 绑定具名契约不变量，不能静默剥掉',
        );
      }
      current = def['in'] as z.ZodTypeAny;
    } else {
      break;
    }
  }
  let shape = withSemantics(zodCoreToShape(current), wrapperSemantics);
  if (nullable) shape = union([shape, { kind: 'null' }]);
  const result: FieldShape = { shape, optional };
  if (defaultValue !== undefined) result.default = defaultValue;
  return result;
}

function zodToShape(schema: z.ZodTypeAny): Shape {
  return zodToField(schema).shape;
}

/** `.trim()` and `.toLowerCase()` are both `overwrite` checks in Zod 4; tell them apart by what they do. */
function overwriteSemantic(check: ZodCheckDef): FieldSemantic {
  const probe = ' Ab ';
  const result = check.tx?.(probe);
  if (result === 'Ab') return { kind: 'trim' };
  if (result === ' ab ') return { kind: 'lowercase' };
  throw new Error(`zodToShape 未覆盖的字符串改写：${String(result)}`);
}

function zodCoreToShape(schema: z.ZodTypeAny): Shape {
  const def = defOf(schema);
  switch (def.type) {
    case 'string': {
      const shape: Shape = { kind: 'string' };
      const semantics: FieldSemantic[] = [];
      if (def['coerce'] === true) semantics.push({ kind: 'coerce' });
      // Top-level format schemas such as z.guid() carry their format check in the definition itself.
      const own = def['check'] === 'string_format' ? [def as unknown as CheckEntry] : [];
      for (const check of [...own, ...checksOf(def)]) {
        if (check.check === 'min_length') shape.min = check.minimum;
        else if (check.check === 'max_length') shape.max = check.maximum;
        else if (check.check === 'length_equals') {
          shape.min = check.length;
          shape.max = check.length;
        } else if (check.check === 'overwrite') semantics.push(overwriteSemantic(check));
        else if (check.check === 'custom' && check.utf16Max !== undefined)
          shape.max = check.utf16Max;
        else if (check.check === 'custom') continue;
        else if (check.check === 'string_format' && check.format === 'datetime') {
          shape.format = 'datetime';
          if (check.offset === true) semantics.push({ kind: 'datetime-offset' });
        } else if (
          check.check === 'string_format' &&
          (check.format === 'uuid' || check.format === 'guid')
        ) {
          // z.guid() is Zod 4's form of the lenient UUID check Zod 3's .uuid() performed.
          shape.format = 'uuid';
        } else if (check.check === 'string_format' && check.format === 'email')
          semantics.push({ kind: 'email' });
        else if (check.check === 'string_format' && check.format === 'url')
          semantics.push({ kind: 'url' });
        else if (check.check === 'string_format' && check.format === 'regex' && check.pattern) {
          semantics.push({
            kind: 'regex',
            source: check.pattern.source,
            flags: check.pattern.flags,
          });
        } else {
          throw new Error(`zodToShape 未覆盖的字符串校验：${check.check}/${check.format ?? ''}`);
        }
      }
      return withSemantics(shape, semantics);
    }
    case 'number': {
      const checks = checksOf(def);
      const int = checks.some(
        (check) => check.check === 'number_format' && check.format === 'safeint',
      );
      const shape: Shape = { kind: 'number', int };
      const semantics: FieldSemantic[] = def['coerce'] === true ? [{ kind: 'coerce' }] : [];
      for (const check of checks) {
        // Open intervals have a discrete next value only for integers; open intervals for non-integer values cannot be expressed and are recorded as closed interval endpoints.
        const step = int && !check.inclusive ? 1 : 0;
        if (check.check === 'greater_than') shape.min = (check.value as number) + step;
        else if (check.check === 'less_than') shape.max = (check.value as number) - step;
        else if (check.check === 'custom') continue;
        else if (!(check.check === 'number_format' && check.format === 'safeint')) {
          throw new Error(`zodToShape 未覆盖的数值校验：${check.check}/${check.format ?? ''}`);
        }
      }
      return withSemantics(shape, semantics);
    }
    case 'boolean':
      return { kind: 'boolean' };
    case 'null':
      return { kind: 'null' };
    case 'any':
    case 'unknown':
      return { kind: 'unknown' };
    case 'literal': {
      const values = def['values'] as unknown[];
      if (values.length !== 1) throw new Error('zodToShape 只覆盖单值 literal');
      return { kind: 'literal', value: stringifyDefault(values[0]) };
    }
    case 'enum':
      return {
        kind: 'enum',
        values: Object.values(def['entries'] as Record<string, string | number>)
          .filter((value): value is string => typeof value === 'string')
          .sort(),
      };
    case 'array': {
      const shape: Shape = { kind: 'array', item: zodToShape(def['element'] as z.ZodTypeAny) };
      for (const check of checksOf(def)) {
        if (check.check === 'min_length') shape.min = check.minimum;
        else if (check.check === 'max_length') shape.max = check.maximum;
        else if (check.check === 'length_equals') {
          shape.min = check.length;
          shape.max = check.length;
        } else if (check.check !== 'custom') {
          throw new Error(`zodToShape 未覆盖的数组校验：${check.check}`);
        }
      }
      return shape;
    }
    case 'object': {
      const entries = Object.entries(def['shape'] as Record<string, z.ZodTypeAny>);
      const fields: Record<string, FieldShape> = {};
      for (const [name, value] of entries) fields[name] = zodToField(value);
      return { kind: 'object', fields };
    }
    case 'union':
      return union((def['options'] as z.ZodTypeAny[]).map((option) => zodToShape(option)));
    case 'record':
      return { kind: 'record', value: zodToShape(def['valueType'] as z.ZodTypeAny) };
    case 'tuple':
      return {
        kind: 'tuple',
        items: (def['items'] as z.ZodTypeAny[]).map((item) => zodToShape(item)),
      };
    default:
      throw new Error(`zodToShape 未覆盖的 schema 类型：${def.type}`);
  }
}

/* Structural alignment */

function describeShape(shape: Shape): string {
  const suffix =
    shape.semantics && shape.semantics.length > 0
      ? `，语义 ${shape.semantics
          .map((semantic) => {
            if (semantic.kind === 'regex') {
              return `regex(${semantic.source}/${semantic.flags})`;
            }
            if (semantic.kind === 'invariant') return `invariant([${semantic.testId}])`;
            return semantic.kind;
          })
          .join(' → ')}`
      : '';
  let structure: string;
  switch (shape.kind) {
    case 'string':
      structure = `string${shape.format ? `<${shape.format}>` : ''}${shape.min !== undefined || shape.max !== undefined ? `(${shape.min ?? ''}..${shape.max ?? ''})` : ''}`;
      break;
    case 'number':
      structure = `${shape.int ? 'int' : 'number'}${shape.min !== undefined || shape.max !== undefined ? `(${shape.min ?? ''}..${shape.max ?? ''})` : ''}`;
      break;
    case 'literal':
      structure = `literal(${shape.value})`;
      break;
    case 'enum':
      structure = `enum(${shape.values.join(' | ')})`;
      break;
    case 'array':
      structure = `${describeShape(shape.item)}[]${shape.min !== undefined || shape.max !== undefined ? `(${shape.min ?? ''}..${shape.max ?? ''})` : ''}`;
      break;
    case 'object':
      structure = `object{${Object.keys(shape.fields).join(', ')}}`;
      break;
    case 'union':
      structure = shape.members.map(describeShape).join(' | ');
      break;
    case 'record':
      structure = `record<${describeShape(shape.value)}>`;
      break;
    case 'tuple':
      structure = `tuple[${shape.items.map(describeShape).join(', ')}]`;
      break;
    default:
      structure = shape.kind;
  }
  return `${structure}${suffix}`;
}

/** Object combination judgment: The first field with a literal value. */
function discriminator(shape: Shape): string | null {
  if (shape.kind !== 'object') return null;
  for (const [name, field] of Object.entries(shape.fields)) {
    if (field.shape.kind === 'literal') return `${name}=${field.shape.value}`;
  }
  return null;
}

function compareShapes(
  doc: Shape,
  zod: Shape,
  path: string,
  report: (message: string) => void,
): void {
  if (JSON.stringify(doc.semantics ?? []) !== JSON.stringify(zod.semantics ?? [])) {
    report(`${path}: 字段语义 doc says ${describeShape(doc)}, zod says ${describeShape(zod)}`);
  }
  if (doc.kind !== zod.kind) {
    report(`${path}: doc says ${describeShape(doc)}, zod says ${describeShape(zod)}`);
    return;
  }
  switch (doc.kind) {
    case 'string': {
      const other = zod as typeof doc;
      if (doc.min !== other.min || doc.max !== other.max || doc.format !== other.format) {
        report(`${path}: doc says ${describeShape(doc)}, zod says ${describeShape(other)}`);
      }
      return;
    }
    case 'number': {
      const other = zod as typeof doc;
      if (doc.int !== other.int || doc.min !== other.min || doc.max !== other.max) {
        report(`${path}: doc says ${describeShape(doc)}, zod says ${describeShape(other)}`);
      }
      return;
    }
    case 'literal':
      if (doc.value !== (zod as typeof doc).value) {
        report(`${path}: doc says ${describeShape(doc)}, zod says ${describeShape(zod)}`);
      }
      return;
    case 'enum': {
      const other = zod as typeof doc;
      const missing = doc.values.filter((value) => !other.values.includes(value));
      const extra = other.values.filter((value) => !doc.values.includes(value));
      if (missing.length > 0 || extra.length > 0) {
        report(
          `${path}: enum 取值不一致，doc 独有 [${missing.join(', ')}]，zod 独有 [${extra.join(', ')}]`,
        );
      }
      return;
    }
    case 'array': {
      const other = zod as typeof doc;
      if (doc.min !== other.min || doc.max !== other.max) {
        report(
          `${path}: 数组长度区间 doc says (${doc.min ?? ''}..${doc.max ?? ''}), zod says (${other.min ?? ''}..${other.max ?? ''})`,
        );
      }
      compareShapes(doc.item, other.item, `${path}[]`, report);
      return;
    }
    case 'record':
      compareShapes(doc.value, (zod as typeof doc).value, `${path}{}`, report);
      return;
    case 'tuple': {
      const other = zod as typeof doc;
      if (doc.items.length !== other.items.length) {
        report(`${path}: tuple 长度 doc says ${doc.items.length}, zod says ${other.items.length}`);
        return;
      }
      doc.items.forEach((item, index) =>
        compareShapes(item, other.items[index] as Shape, `${path}[${index}]`, report),
      );
      return;
    }
    case 'object': {
      const other = zod as typeof doc;
      for (const [name, field] of Object.entries(doc.fields)) {
        const counterpart = other.fields[name];
        const fieldPath = path ? `${path}.${name}` : name;
        if (!counterpart) {
          report(`${fieldPath}: doc says ${describeShape(field.shape)}, zod says <absent>`);
          continue;
        }
        if (field.optional !== counterpart.optional) {
          report(
            `${fieldPath}: doc says ${field.optional ? '可选' : '必填'}, zod says ${counterpart.optional ? 'optional' : 'required'}`,
          );
        }
        if (field.default !== counterpart.default) {
          report(
            `${fieldPath}: doc says 默认 ${field.default ?? '<none>'}, zod says default ${counterpart.default ?? '<none>'}`,
          );
        }
        compareShapes(field.shape, counterpart.shape, fieldPath, report);
      }
      for (const [name, field] of Object.entries(other.fields)) {
        if (!(name in doc.fields))
          report(
            `${path ? `${path}.${name}` : name}: doc says <absent>, zod says ${describeShape(field.shape)}`,
          );
      }
      return;
    }
    case 'union': {
      const other = zod as typeof doc;
      const unmatchedZod = new Set(other.members.map((member) => canonical(member)));
      const unmatchedDoc: Shape[] = [];
      for (const member of doc.members) {
        const key = canonical(member);
        if (unmatchedZod.has(key)) {
          unmatchedZod.delete(key);
          continue;
        }
        unmatchedDoc.push(member);
      }
      // Members that fail exact matching are paired based on literal values and then compared in depth, ensuring that errors are pinpointed to specific fields rather than the entire tree structure.
      const remainingZod = other.members.filter((member) => unmatchedZod.has(canonical(member)));
      for (const member of unmatchedDoc) {
        const tag = discriminator(member);
        const index =
          tag === null
            ? -1
            : remainingZod.findIndex((candidate) => discriminator(candidate) === tag);
        if (index === -1) {
          report(
            `${path}: 联合成员 doc says ${describeShape(member)}, zod 无对应成员（zod: ${remainingZod.map(describeShape).join(' | ') || '<none>'}）`,
          );
          continue;
        }
        const [candidate] = remainingZod.splice(index, 1);
        compareShapes(member, candidate as Shape, `${path}<${tag}>`, report);
      }
      for (const member of remainingZod) {
        report(`${path}: 联合成员 doc 无对应成员, zod says ${describeShape(member)}`);
      }
      return;
    }
    default:
      return;
  }
}

function diff(doc: Shape, zod: Shape, root = ''): string[] {
  const messages: string[] = [];
  compareShapes(doc, zod, root, (message) => messages.push(message));
  return messages;
}

/* ------------------------------- Contract Package Side Index ------------------------------- */

interface ContractObject {
  meta: contracts.EndpointMeta;
  request: z.ZodTypeAny;
  response: z.ZodTypeAny;
}

function externalPath(path: string): string {
  return path.startsWith('/v1') ? `${API_PREFIX}${path}` : path;
}

function isMeta(value: unknown): value is contracts.EndpointMeta {
  if (!value || typeof value !== 'object') return false;
  const meta = value as Partial<contracts.EndpointMeta>;
  return (
    typeof meta.key === 'string' &&
    typeof meta.method === 'string' &&
    typeof meta.path === 'string' &&
    typeof meta.auth === 'string'
  );
}

const METAS = new Map<string, contracts.EndpointMeta>();
const CONTRACTS = new Map<string, ContractObject>();
for (const value of Object.values(contracts)) {
  if (isMeta(value)) {
    METAS.set(`${value.method} ${externalPath(value.path)}`, value);
    continue;
  }
  if (!value || typeof value !== 'object') continue;
  const candidate = value as Partial<ContractObject>;
  if (!isMeta(candidate.meta) || !candidate.request || !candidate.response) continue;
  CONTRACTS.set(
    `${candidate.meta.method} ${externalPath(candidate.meta.path)}`,
    candidate as ContractObject,
  );
}

const ZOD_EXPORTS = contracts as unknown as Record<string, unknown>;

function isZodSchema(value: unknown): value is z.ZodTypeAny {
  return (
    !!value &&
    typeof value === 'object' &&
    typeof (value as { safeParse?: unknown }).safeParse === 'function'
  );
}

function surfaceOf(endpoint: DocEndpoint): string {
  return `${endpoint.method} ${endpoint.path}`;
}

function allEndpoints(): { file: string; endpoint: DocEndpoint }[] {
  return DOCS.documents.flatMap((document) =>
    document.endpoints.map((endpoint) => ({ file: document.file, endpoint })),
  );
}

function messageSetOf(schema: z.ZodTypeAny): Map<string, z.ZodTypeAny> {
  const options = defOf(schema)['options'] as z.ZodTypeAny[];
  const result = new Map<string, z.ZodTypeAny>();
  for (const option of options) {
    const type = zodToShape(option);
    if (type.kind !== 'object') throw new Error('消息联合成员必须是对象');
    const literal = type.fields['type']?.shape;
    if (!literal || literal.kind !== 'literal') throw new Error('消息联合成员缺少 type 字面量');
    result.set(literal.value, option);
  }
  return result;
}

function compareMessages(
  label: string,
  documented: DocMessage[],
  options: Map<string, z.ZodTypeAny>,
): string[] {
  const problems: string[] = [];
  const docTypes = new Set(documented.map((message) => message.type));
  for (const type of docTypes)
    if (!options.has(type)) problems.push(`${label}: doc 消息 \`${type}\` 在契约包没有对应 option`);
  for (const type of options.keys())
    if (!docTypes.has(type)) problems.push(`${label}: 契约包 option \`${type}\` 文档未定义`);
  for (const message of documented) {
    const option = options.get(message.type);
    if (!option) continue;
    problems.push(
      ...diff(docFieldsToShape(message.fields), zodToShape(option), `${label} \`${message.type}\``),
    );
  }
  return problems;
}

function fieldInvariantUses(
  fields: readonly DocField[],
  file: string,
): Array<{ testId: string; file: string; lineNumber: number }> {
  return fields.flatMap((field) => [
    ...field.semantics.flatMap((semantic) =>
      semantic.kind === 'invariant'
        ? [{ testId: semantic.testId, file, lineNumber: field.lineNumber }]
        : [],
    ),
    ...fieldInvariantUses(field.children, file),
  ]);
}

function containerFields(container: DocContainer): readonly DocField[] {
  return Array.isArray(container) ? container : [];
}

function documentedFieldInvariantUses(): Array<{
  testId: string;
  file: string;
  lineNumber: number;
}> {
  const uses: Array<{ testId: string; file: string; lineNumber: number }> = [];
  for (const document of DOCS.documents) {
    for (const schema of document.namedSchemas.values()) {
      uses.push(...fieldInvariantUses(schema.fields, document.file));
      for (const semantic of schema.scalar?.semantics ?? []) {
        if (semantic.kind === 'invariant') {
          uses.push({
            testId: semantic.testId,
            file: document.file,
            lineNumber: schema.scalar?.lineNumber ?? schema.lineNumber,
          });
        }
      }
    }
    for (const endpoint of document.endpoints) {
      for (const fields of [
        endpoint.request.headers,
        containerFields(endpoint.request.pathParams),
        containerFields(endpoint.request.queryParams),
        containerFields(endpoint.request.body),
        endpoint.response.headers,
        containerFields(endpoint.response.body),
        ...endpoint.upstream.map((message) => message.fields),
        ...endpoint.downstream.map((message) => message.fields),
      ]) {
        uses.push(...fieldInvariantUses(fields, document.file));
      }
    }
  }
  return uses;
}

/* ----------------------------------- Testing ----------------------------------- */

it('契约包声明的每个错误码都恰有一个状态码和可识别的客户端动作', () => {
  const codes = API_ERROR_CODE_SCHEMA.options.toSorted();
  expect(Object.keys(API_ERROR_ACTION).sort()).toEqual(codes);
  expect(Object.keys(API_ERROR_STATUS).sort()).toEqual(codes);
  for (const action of Object.values(API_ERROR_ACTION)) expect(CLIENT_ACTIONS).toContain(action);
});

describe.skipIf(!hasContractDocuments)('契约文档 ↔ 机器契约包（字段级）', () => {
  beforeAll(() => {
    DOCS = loadApiDocs();
  });

  it('每份 API 文档都能被语法解析器读取，具名 schema 全目录唯一', () => {
    expect(DOCS.parseErrors, DOCS.parseErrors.join('\n')).toEqual([]);
    expect(DOCS.duplicateNames, `具名 schema 重复定义：${DOCS.duplicateNames.join('；')}`).toEqual(
      [],
    );
    expect(DOCS.documents.length).toBeGreaterThan(1);
  });

  it('无法通用表达的字段 effect 都引用已声明、已有行为测试的具名 invariant', () => {
    const declared = new Set(
      DOCS.documents
        .flatMap((document) => [
          ...document.invariants,
          ...document.endpoints.flatMap((endpoint) => endpoint.invariants),
        ])
        .flatMap((invariant) => (invariant.testId ? [invariant.testId] : [])),
    );
    const unbound = documentedFieldInvariantUses()
      .filter((use) => !declared.has(use.testId))
      .map((use) => `${use.file}:${use.lineNumber} [${use.testId}] 没有不变量声明`);

    expect(unbound, unbound.join('\n')).toEqual([]);
  });

  it('每个具名 schema 的定义体与契约包同名 *_SCHEMA 导出结构一致', () => {
    const problems: string[] = [];
    let compared = 0;
    for (const [name, schema] of DOCS.named) {
      const exportName = `${name}_SCHEMA`;
      const exported = ZOD_EXPORTS[exportName];
      if (!isZodSchema(exported)) {
        problems.push(`${schema.file} ${name}: 契约包没有导出 ${exportName}`);
        continue;
      }
      try {
        const docShape = schema.scalar
          ? withFieldSemantics(docTypeToShape(schema.scalar.type, [name]), schema.scalar.semantics)
          : docFieldsToShape(schema.fields, [name]);
        problems.push(...diff(docShape, zodToShape(exported), `${schema.file} ${name}`));
        compared += 1;
      } catch (error) {
        problems.push(
          `${schema.file} ${name}: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }

    expect(problems, problems.join('\n')).toEqual([]);
    expect(compared).toBeGreaterThan(0);
  });

  it('认证形态枚举闭合：契约包与文档端点只用枚举内的形态，枚举成员都有端点在用', () => {
    // The authentication lines for the contract package meta and the documentation endpoint (including the WS handshake without meta) must be within the enumeration of shared;
    // Members that are not used at any endpoint are dead enums, which also violates closure.
    const problems: string[] = [];
    const used = new Set<string>();
    for (const [surface, meta] of METAS) {
      used.add(meta.auth);
      if (!DOCS.authForms.has(meta.auth))
        problems.push(`契约包 ${surface} 的 auth \`${meta.auth}\` 不在 _shared.md 认证形态枚举内`);
    }
    for (const { file, endpoint } of allEndpoints()) {
      used.add(endpoint.request.auth);
      if (!DOCS.authForms.has(endpoint.request.auth)) {
        problems.push(
          `${file} ${surfaceOf(endpoint)} 的认证形态 \`${endpoint.request.auth}\` 不在 _shared.md 认证形态枚举内`,
        );
      }
    }
    for (const form of DOCS.authForms) {
      if (!used.has(form)) problems.push(`认证形态 \`${form}\` 没有任何端点使用`);
    }

    expect(problems, problems.join('\n')).toEqual([]);
    expect(DOCS.authForms.has('public')).toBe(true);
  });

  it('错误行动表：每个 code 恰好一行，行动 ∈ CLIENT_ACTION，契约包 API_ERROR_ACTION 与原生生成副本逐行一致', () => {
    const problems: string[] = [];
    const clientAction = DOCS.named.get('CLIENT_ACTION');
    const documentedActions =
      clientAction?.scalar?.type.kind === 'enum' ? clientAction.scalar.type.values : [];

    expect(documentedActions, '_shared.md 缺少 CLIENT_ACTION 枚举').toEqual([...CLIENT_ACTIONS]);

    const codes = API_ERROR_CODE_SCHEMA.options as readonly string[];
    const documented = new Map<string, string>();
    for (const row of DOCS.errorActions) {
      if (documented.has(row.code))
        problems.push(`错误行动表 \`${row.code}\` 出现两次（第 ${row.lineNumber} 行）`);
      documented.set(row.code, row.action);
      if (!codes.includes(row.code))
        problems.push(`错误行动表 \`${row.code}\` 不在 API_ERROR_CODE 枚举内`);
      if (!documentedActions.includes(row.action))
        problems.push(`错误行动表 \`${row.code}\` 的行动 \`${row.action}\` 不在 CLIENT_ACTION 内`);
    }
    for (const code of codes) {
      const action = documented.get(code);
      if (!action) problems.push(`错误行动表缺少 \`${code}\``);
      else if (API_ERROR_ACTION[code as keyof typeof API_ERROR_ACTION] !== action) {
        problems.push(
          `\`${code}\`: 文档行动 ${action}，契约包 ${API_ERROR_ACTION[code as keyof typeof API_ERROR_ACTION]}`,
        );
      }
    }
    const usedActions = new Set(documented.values());
    for (const action of documentedActions)
      if (!usedActions.has(action)) problems.push(`行动 \`${action}\` 没有任何 code 使用`);

    // Native copy: Kotlin `"code" -> ACTION` and Swift `case "code": return .action` are equivalent to the documentation line by line.
    const native = [
      {
        file: 'apps/mobile/android/app/src/main/java/com/deepflywheel/pressay/PressayClientAction.generated.kt',
        pattern: /^\s*"([a-z_]+)" -> ([A-Z_]+)$/gmu,
        normalize: (value: string) => value.toLowerCase(),
      },
      {
        file: 'apps/mobile/ios/Shared/PressayClientAction.generated.swift',
        pattern: /^\s*case "([a-z_]+)": return \.([a-z_]+)$/gmu,
        normalize: (value: string) => value,
      },
    ];
    for (const { file, pattern, normalize } of native) {
      const source = readFileSync(join(HERE, '../..', file), 'utf8');
      const rows = new Map(
        [...source.matchAll(pattern)].map((match) => [
          match[1] as string,
          normalize(match[2] as string),
        ]),
      );
      for (const code of codes) {
        if (rows.get(code) !== documented.get(code))
          problems.push(
            `${file}: \`${code}\` → ${rows.get(code) ?? '缺失'}，文档 ${documented.get(code)}`,
          );
      }
      for (const code of rows.keys())
        if (!codes.includes(code)) problems.push(`${file}: 多出 \`${code}\``);
    }

    expect(problems, problems.join('\n')).toEqual([]);
  });

  it('每个 HTTP 端点的 Body / Path params / Query params 与契约包 request schema 逐字段一致', () => {
    const problems: string[] = [];
    let compared = 0;
    for (const { file, endpoint } of allEndpoints()) {
      if (endpoint.delivery === 'WS') continue;
      const surface = surfaceOf(endpoint);
      const label = `${file} ${surface}`;
      const contract = CONTRACTS.get(surface);
      if (!contract) {
        problems.push(`${label}: 契约包没有 { meta, request, response } 契约对象`);
        continue;
      }
      const requestShape = zodToShape(contract.request);
      if (requestShape.kind !== 'object') {
        problems.push(`${label}: request schema 不是对象`);
        continue;
      }
      for (const [docKey, zodKey] of [
        ['body', 'body'],
        ['pathParams', 'params'],
        ['queryParams', 'query'],
      ] as const) {
        const documented = endpoint.request[docKey];
        const zodField = requestShape.fields[zodKey];
        if (documented === null) {
          if (zodField)
            problems.push(
              `${label} ${zodKey}: doc says 不适用, zod says ${describeShape(zodField.shape)}`,
            );
          continue;
        }
        if (!zodField && zodKey === 'params') {
          // The contract package does not model path parameters: The `:name` in the path template is the unique owner, and the documentation Path params are checked against each other by name.
          if (!Array.isArray(documented)) {
            // The path parameter can only be a list of fields. Writing it as a named reference results in a lack of "names", which is an error in the document format.
            problems.push(`${label} params: 路径参数必须写成字段列表，不能写成具名引用`);
            continue;
          }
          const tokens = [...contract.meta.path.matchAll(/:([A-Za-z_]+)/gu)].map(
            (match) => match[1],
          );
          const names = documented.map((field) => field.name);
          if (JSON.stringify([...names].sort()) !== JSON.stringify([...tokens].sort())) {
            problems.push(
              `${label} params: doc ${names.join(',')} 与路径模板 ${tokens.join(',')} 不一致`,
            );
          }
          continue;
        }
        if (!zodField) {
          problems.push(`${label} ${zodKey}: doc 有定义, zod request 没有 \`${zodKey}\` 键`);
          continue;
        }
        try {
          problems.push(
            ...diff(docContainerToShape(documented), zodField.shape, `${label} ${zodKey}`),
          );
        } catch (error) {
          problems.push(
            `${label} ${zodKey}: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      }
      compared += 1;
    }

    expect(problems, problems.join('\n')).toEqual([]);
    expect(compared).toBeGreaterThan(10);
  });

  it('每个 HTTP 端点的响应体与契约包 response schema 逐字段一致；204 ↔ z.null()', () => {
    const problems: string[] = [];
    for (const { file, endpoint } of allEndpoints()) {
      if (endpoint.delivery !== null) continue;
      const surface = surfaceOf(endpoint);
      const label = `${file} ${surface}`;
      const contract = CONTRACTS.get(surface);
      if (!contract) continue; // Previous report
      const body = endpoint.response.body;
      if (
        body &&
        !Array.isArray(body) &&
        body.type.kind === 'ref' &&
        body.type.name === 'AVATAR_BYTES'
      ) {
        expect(endpoint.response.statuses, label).toEqual([200, 304]);
        expect(contract.response, label).toBe(contracts.AVATAR_BYTES_SCHEMA);
        expect(contract.response.safeParse(new Uint8Array([1])).success, label).toBe(true);
        expect(contract.response.safeParse('url').success, label).toBe(false);
        continue;
      }
      const redirect = endpoint.response.statuses.some((status) =>
        [301, 302, 303, 307, 308].includes(status),
      );
      if (redirect && !endpoint.response.headers.some((header) => header.name === 'Location'))
        problems.push(`${label}: 重定向必须声明 Location`);
      const noContent =
        endpoint.response.body === null || endpoint.response.statuses.includes(204) || redirect;
      const zodNoContent =
        contract.response === NO_CONTENT_RESPONSE_SCHEMA ||
        zodToShape(contract.response).kind === 'null';
      if (noContent !== zodNoContent) {
        problems.push(
          `${label} response: doc says 成功状态 ${endpoint.response.statuses.join('|')}, zod says ${zodNoContent ? 'z.null()' : describeShape(zodToShape(contract.response))}`,
        );
        continue;
      }
      if (noContent) {
        if (endpoint.response.body !== null)
          problems.push(`${label} response: 无正文端点的 Body 必须写不适用`);
        continue;
      }
      if (endpoint.response.body === null) {
        problems.push(
          `${label} response: doc says Body 不适用, zod says ${describeShape(zodToShape(contract.response))}`,
        );
        continue;
      }
      try {
        problems.push(
          ...diff(
            docContainerToShape(endpoint.response.body),
            zodToShape(contract.response),
            `${label} response`,
          ),
        );
      } catch (error) {
        problems.push(
          `${label} response: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }

    expect(problems, problems.join('\n')).toEqual([]);
  });

  it('邮箱验证邮件的用途头只在两个申请端点可选，枚举与契约包一致', () => {
    const paths: string[] = [];
    for (const { endpoint } of allEndpoints()) {
      for (const field of endpoint.request.headers) {
        if (field.name.toLowerCase() !== contracts.EMAIL_OTP_PURPOSE_HEADER) continue;
        paths.push(surfaceOf(endpoint));
        expect(field.optional).toBe(true);
        expect(field.type).toEqual({
          kind: 'enum',
          values: contracts.EMAIL_OTP_PURPOSE_SCHEMA.options,
        });
      }
    }
    expect(paths.sort()).toEqual(
      [
        contracts.createEmailOtpChallengeContract.meta,
        contracts.createBrowserEmailOtpChallengeContract.meta,
      ]
        .map(({ method, path }) => `${method} ${API_PREFIX}${path}`)
        .sort(),
    );
  });

  it('bearer-session 端点的 Headers 列出 Authorization', () => {
    const problems: string[] = [];
    for (const { file, endpoint } of allEndpoints()) {
      // The persistent channel uses a "handshake" structure. The template does not have Headers lines. The credential carrier is defined by the authentication state.
      if (endpoint.request.auth !== 'bearer-session' || endpoint.delivery !== null) continue;
      const names = endpoint.request.headers.map((header) => header.name);
      if (!names.includes('Authorization'))
        problems.push(`${file} ${surfaceOf(endpoint)}: Headers 未列出 Authorization`);
    }

    expect(problems, problems.join('\n')).toEqual([]);
  });

  it('WebSocket 通道的上行、下行与关闭原因与契约包消息联合一致', () => {
    const channels = allEndpoints().filter(({ endpoint }) => endpoint.delivery === 'WS');

    expect(channels.map(({ endpoint }) => surfaceOf(endpoint))).toEqual([
      `GET ${SPEECH_RUN_CHANNEL_ROUTE}`,
    ]);
    const problems: string[] = [];
    for (const { file, endpoint } of channels) {
      const label = `${file} ${surfaceOf(endpoint)}`;
      problems.push(
        ...compareMessages(
          `${label} 上行`,
          endpoint.upstream,
          messageSetOf(SPEECH_FLOW_CLIENT_MESSAGE_SCHEMA),
        ),
      );
      problems.push(
        ...compareMessages(
          `${label} 下行`,
          endpoint.downstream.filter((message) => !message.closeReason),
          messageSetOf(SPEECH_FLOW_SERVER_MESSAGE_SCHEMA),
        ),
      );
      const reasons = endpoint.downstream
        .filter((message) => message.closeReason)
        .map((message) => message.type)
        .sort();
      const expected = [...SPEECH_FLOW_ERROR_REASON_SCHEMA.options].sort();
      if (JSON.stringify(reasons) !== JSON.stringify(expected)) {
        problems.push(
          `${label} 关闭与错误: doc says [${reasons.join(', ')}], zod says [${expected.join(', ')}]`,
        );
      }
    }

    expect(problems, problems.join('\n')).toEqual([]);
  });

  it('错误行的 code 属于闭合枚举、status 等于 API_ERROR_STATUS', () => {
    const problems: string[] = [];
    const check = (label: string, error: DocError): void => {
      if (!API_ERROR_CODE_SCHEMA.safeParse(error.code).success) {
        problems.push(`${label}: 错误码 ${error.code} 不在闭合枚举内`);
        return;
      }
      const expected = API_ERROR_STATUS[error.code as keyof typeof API_ERROR_STATUS];
      if (error.status !== expected)
        problems.push(
          `${label}: \`${error.status} ${error.code}\` 与 API_ERROR_STATUS（${expected}）不一致`,
        );
    };
    for (const row of DOCS.exitTable) check(`_shared.md 出口表 :${row.lineNumber}`, row);
    let checked = 0;
    for (const { file, endpoint } of allEndpoints()) {
      for (const error of [...endpoint.errors, ...endpoint.handshakeErrors]) {
        const label = `${file} ${surfaceOf(endpoint)} :${error.lineNumber}`;
        // The same (status, code) can appear in both the exit table and the endpoint: the former describes exit layer conditions, while the latter describes processor conditions.
        check(label, error);
        checked += 1;
      }
    }

    expect(problems, problems.join('\n')).toEqual([]);
    expect(DOCS.exitTable.length).toBeGreaterThan(0);
    expect(checked).toBeGreaterThan(20);
  });
});
