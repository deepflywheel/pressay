/**
 * `grammar.mjs` type declaration.
 *
 * The parser itself is JS (it needs to be able to run directly with node --test and various product test cases, without the need for building).
 * In the absence of this declaration, every TypeScript consumer can only `implicitly any` it.
 * Once a product incorporates the test directory into typecheck, those consumers will collectively report TS7016.
 * Worse still, before that, they each copied the structure declaration, and no one stopped them even if they made mistakes.
 *
 * The following document describes the consumption aspects: field trees, endpoints, entity documents, and several summary functions.
 */

export interface GrammarContext {
  readonly file: string;
  readonly lineNumber: number;
  readonly entity: boolean;
  readonly engine?: string;
}

export class GrammarError extends Error {
  readonly file: string;
  readonly lineNumber: number;
}

export type TypeNode =
  | {
      kind: 'scalar';
      name: string;
      min?: number | null;
      max?: number | null;
      format?: string | null;
    }
  | { kind: 'literal'; value: string }
  | { kind: 'enum'; values: string[] }
  | { kind: 'array'; item: TypeNode; min?: number | null; max?: number | null }
  | { kind: 'union'; members: TypeNode[] }
  | { kind: 'ref'; name: string };

export interface DocField {
  name: string;
  type: TypeNode;
  optional: boolean;
  nullable: boolean;
  default: string | null;
  description: string;
  children: DocField[];
}

/** Container line: `不适用` → null; write the named reference directly → `{ type }`; otherwise, field tree. */
export type DocContainer = null | DocField[] | { type: TypeNode; description: string };

export interface DocError {
  status: number;
  code: string;
  lineNumber: number;
}

export interface DocMessage {
  type: string;
  description: string;
  fields: DocField[];
  closeReason?: boolean;
}

export interface DocEndpoint {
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
}

export interface NamedSchema {
  name: string;
  lineNumber: number;
  fields: DocField[];
  scalar: { type: TypeNode; description: string } | null;
}

export interface ApiDocument {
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
}

export interface DocEntity {
  name: string;
  lineNumber: number;
  identity: {
    primaryKey: string[];
    persistence: { engine: string; table: string };
  };
  fields: DocField[];
  constraints: {
    unique: string[][];
    foreignKeys: { column: string; table: string; referencedColumn: string; onDelete: string }[];
    checks: string[];
    [key: string]: unknown;
  };
  [key: string]: unknown;
}

export interface EntityDocument {
  file: string;
  entities: DocEntity[];
}

export function parseType(text: string, context?: GrammarContext): TypeNode;
export function parseFieldLine(rawLine: string, context: GrammarContext): DocField;
export function parseApiDocument(text: string, file?: string): ApiDocument;
export function parseEntityDocument(text: string, file?: string): EntityDocument;
export function flattenFields(fields: readonly DocField[], prefix?: string): DocField[];
export function collectInvariants(
  apiDocuments: readonly ApiDocument[],
  entityDocuments: readonly EntityDocument[],
): unknown;
export function collectSurfaceVocabulary(
  apiDocuments: readonly ApiDocument[],
  entityDocuments: readonly EntityDocument[],
): unknown;
export function checkInvariantReferences(
  apiDocuments: readonly ApiDocument[],
  entityDocuments: readonly EntityDocument[],
): unknown;
