import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';
import ts from 'typescript';

import { contractDocumentPath, hasContractDocuments } from './documentation.mjs';

// Reconciliation test eligibility (the contract verification rules "Test Identification"): Only available for reading the contract document through the format line grammar parser.
import { parseApiDocument } from '../../../scripts/toolchain/scripts/contracts/grammar.mjs';

/**
 * Common framework for client projection reconciliation (consistent projection, unified syntax, fact attribution, and registration integrity).
 *
 * Projection shall not include wire facts: The path can only come from the `*_ENDPOINT` metadata of the contract package, error code, and message type.
 * Only from the closed document set can be taken. What is done here is a comparison between "static scanning of client source code ↔ parsed contract documents".
 */

const HERE = dirname(fileURLToPath(import.meta.url));
export const PRESSAY_IMPL_ROOT = join(HERE, '../../..');

/* ------------------------------- Analyzed Contractual Aspects ------------------------------- */

interface ParsedType {
  kind: 'scalar' | 'enum' | 'literal' | 'array' | 'union' | 'ref';
  name?: string;
  value?: string;
  values?: string[];
}

interface ParsedField {
  name: string;
  type: ParsedType;
  children: ParsedField[];
}

interface ParsedMessage {
  type: string;
  fields: ParsedField[];
  closeReason?: boolean;
}

interface ParsedEndpoint {
  method: string;
  path: string;
  delivery: 'WS' | 'SSE' | null;
  request: { body: ParsedField[] | { type: ParsedType } | null };
  upstream: ParsedMessage[];
  downstream: ParsedMessage[];
}

interface ParsedApiDocument {
  file: string;
  namedSchemas: Map<string, { scalar: { type: ParsedType } | null }>;
  authForms: Array<{ name: string }>;
  endpoints: ParsedEndpoint[];
}

interface DocumentedSurface {
  /** `METHOD /api/v1/...`, isomorphic to the contract package meta. */
  readonly endpoints: ReadonlySet<string>;
  /** Set of complete paths (excluding methods) in the document anchor points, used to determine whether the handwritten surface quantity "exactly equals the registered path". */
  readonly paths: ReadonlySet<string>;
  /** Endpoint path for delivery in WS format. */
  readonly wsPaths: ReadonlySet<string>;
  readonly wsUpstreamTypes: ReadonlySet<string>;
  readonly wsDownstreamTypes: ReadonlySet<string>;
  /** Endpoint downstream event type for SSE delivery. */
  readonly sseEventTypes: ReadonlySet<string>;
  /** `shared` closed enumeration of `API_ERROR_CODE`. */
  readonly errorCodes: ReadonlySet<string>;
  readonly authForms: ReadonlySet<string>;
  /**
   * `METHOD /api/v1/...` → The signature when the request body container directly writes a named reference (or its combination), such as `A_BODY | B_BODY`;
   * Null when the fields are expanded or there is no request body. The two endpoint signatures are the same, indicating that the documents assert that they share the same request body.
   */
  readonly requestBodyRefs: ReadonlyMap<string, string | null>;
}

function bodyRefSignature(body: ParsedEndpoint['request']['body']): string | null {
  if (!body || Array.isArray(body)) return null;
  const { type } = body;
  if (type.kind === 'ref') return type.name ?? null;
  if (type.kind === 'union') {
    const members = (type as ParsedType & { members?: ParsedType[] }).members ?? [];
    if (members.every((member) => member.kind === 'ref'))
      return members.map((member) => member.name).join(' | ');
  }
  return null;
}

function apiDocFiles(directory: string): string[] {
  return readdirSync(directory)
    .filter((file) => file.endsWith('.md') && file !== 'README.md')
    .sort();
}

/**
 * Read all API contract documents using a unique valid parser. If any file cannot be parsed, the entire process will fail.
 * Summary of error messages for each file's `file:line: reason`——This is the root cause of syntax migration issues in the documentation.
 */
export function loadDocumentedSurface(): DocumentedSurface {
  const directory = contractDocumentPath('api');
  const failures: string[] = [];
  const documents: ParsedApiDocument[] = [];
  for (const file of apiDocFiles(directory)) {
    try {
      documents.push(
        parseApiDocument(readFileSync(join(directory, file), 'utf8'), file) as ParsedApiDocument,
      );
    } catch (error) {
      failures.push(error instanceof Error ? error.message : String(error));
    }
  }
  if (failures.length > 0) {
    throw new Error(
      `契约文档格式无效，无法对账（${failures.length} 个文件）：\n  ${failures.join('\n  ')}`,
    );
  }

  const endpoints = new Set<string>();
  const paths = new Set<string>();
  const wsPaths = new Set<string>();
  const wsUpstreamTypes = new Set<string>();
  const wsDownstreamTypes = new Set<string>();
  const sseEventTypes = new Set<string>();
  const errorCodes = new Set<string>();
  const authForms = new Set<string>();
  const requestBodyRefs = new Map<string, string | null>();

  for (const document of documents) {
    for (const form of document.authForms) authForms.add(form.name);
    const errorCode = document.namedSchemas.get('API_ERROR_CODE');
    if (errorCode?.scalar?.type.kind === 'enum') {
      for (const value of errorCode.scalar.type.values ?? []) errorCodes.add(value);
    }
    for (const endpoint of document.endpoints) {
      endpoints.add(`${endpoint.method} ${endpoint.path}`);
      paths.add(endpoint.path);
      requestBodyRefs.set(
        `${endpoint.method} ${endpoint.path}`,
        bodyRefSignature(endpoint.request.body),
      );
      if (endpoint.delivery === 'WS') {
        wsPaths.add(endpoint.path);
        for (const message of endpoint.upstream) wsUpstreamTypes.add(message.type);
        for (const message of endpoint.downstream) wsDownstreamTypes.add(message.type);
      }
      if (endpoint.delivery === 'SSE') {
        for (const message of endpoint.downstream) sseEventTypes.add(message.type);
      }
    }
  }

  return {
    endpoints,
    paths,
    wsPaths,
    wsUpstreamTypes,
    wsDownstreamTypes,
    sseEventTypes,
    errorCodes,
    authForms,
    requestBodyRefs,
  };
}

/* ------------------------------- Client Source Code Scan ------------------------------- */

const SOURCE_EXTENSIONS = new Set(['.ts', '.tsx', '.astro', '.mjs']);
const EXCLUDED_DIRS = new Set(['node_modules', 'android', 'ios']);

interface SourceFile {
  /** Relative to the path of `code`, for easier location of failure information. */
  readonly path: string;
  readonly source: string;
  readonly lines: readonly string[];
}

function listSourceFiles(root: string): SourceFile[] {
  const files: SourceFile[] = [];
  const walk = (directory: string): void => {
    for (const entry of readdirSync(directory).sort()) {
      const absolute = join(directory, entry);
      if (statSync(absolute).isDirectory()) {
        if (EXCLUDED_DIRS.has(entry) || entry.startsWith('dist')) continue;
        walk(absolute);
        continue;
      }
      const dot = entry.lastIndexOf('.');
      if (dot === -1 || !SOURCE_EXTENSIONS.has(entry.slice(dot))) continue;
      if (/\.test\.[a-z]+$/u.test(entry)) continue;
      const source = readFileSync(absolute, 'utf8');
      files.push({
        path: relative(PRESSAY_IMPL_ROOT, absolute),
        source,
        lines: source.split(/\r?\n/u),
      });
    }
  };
  walk(root);
  return files;
}

interface Finding {
  readonly file: string;
  readonly line: number;
  readonly value: string;
}

const formatFinding = (finding: Finding): string =>
  `${finding.file}:${finding.line}  ${finding.value}`;

function lineAt(source: string, position: number): number {
  return source.slice(0, position).split(/\r?\n/u).length;
}

interface ScriptSegment {
  readonly source: string;
  readonly offset: number;
  readonly kind: ts.ScriptKind;
}

/**
 * Astro files mix HTML and copy with JavaScript, so scan only the JavaScript portions of a `.astro` file with the TS scanner.
 * Only the frontmatter and `<script>` content are processed; TS/TSX/MJS are parsed according to the actual ScriptKind.
 */
function scriptSegments(file: SourceFile): ScriptSegment[] {
  if (!file.path.endsWith('.astro')) {
    const kind = file.path.endsWith('.tsx')
      ? ts.ScriptKind.TSX
      : file.path.endsWith('.mjs')
        ? ts.ScriptKind.JS
        : ts.ScriptKind.TS;
    return [{ source: file.source, offset: 0, kind }];
  }

  const segments: ScriptSegment[] = [];
  const frontmatter = /^(?:\uFEFF)?---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/u.exec(file.source);
  if (frontmatter?.[1] !== undefined) {
    const offset = frontmatter.index + frontmatter[0].indexOf(frontmatter[1]);
    segments.push({ source: frontmatter[1], offset, kind: ts.ScriptKind.TS });
  }
  for (const match of file.source.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/giu)) {
    const source = match[1];
    if (source === undefined || match.index === undefined) continue;
    const offset = match.index + match[0].indexOf(source);
    segments.push({ source, offset, kind: ts.ScriptKind.JS });
  }
  return segments;
}

/** Skip AST comments, JSX markup, and Astro HTML, and preserve the original line numbers of cross-line template literals. */
function stringLiteralsOf(file: SourceFile): Array<{ value: string; line: number }> {
  const literals: Array<{ value: string; line: number }> = [];
  for (const segment of scriptSegments(file)) {
    const source = ts.createSourceFile(
      file.path,
      segment.source,
      ts.ScriptTarget.Latest,
      true,
      segment.kind,
    );
    const record = (value: string, position: number): void => {
      literals.push({ value, line: lineAt(file.source, segment.offset + position) });
    };
    const visit = (node: ts.Node): void => {
      if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
        record(node.text, node.getStart(source));
      } else if (ts.isTemplateExpression(node)) {
        record(node.head.text, node.head.getStart(source));
        for (const span of node.templateSpans) {
          record(span.literal.text, span.literal.getStart(source));
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  return literals;
}

/** Segments related to the wire path in literals; starting with any of `/api/v1`, `/v1/`, `/ws/speech/runs`, `/health`, or `/readyz`. */
const PATH_FRAGMENT =
  /(\/api\/v1[^\s'"`$?#]*|\/v1\/[^\s'"`$?#]*|\/ws\/speech\/runs[^\s'"`$?#]*|\/api\/health[^\s'"`$?#]*|\/health[^\s'"`$?#]*|\/readyz[^\s'"`$?#]*)/gu;

interface PathLiteralFinding extends Finding {
  /** Normalized full path: `/v1/...` supplemented with `/api` prefix. The template string only retains the path segments. */
  readonly path: string;
}

/**
 * Path derivation requirement: The path must be derived from the `*_ENDPOINT` metadata. Any manually written wire path literals in the client source code are considered a violation.
 * Here, all candidates are collected, and the caller then determines based on the documentation whether the condition is "exactly equal to the registered path" or "not registered at all".
 */
export function scanPathLiterals(files: readonly SourceFile[]): PathLiteralFinding[] {
  const findings: PathLiteralFinding[] = [];
  files.forEach((file) => {
    for (const literal of stringLiteralsOf(file)) {
      for (const match of literal.value.matchAll(PATH_FRAGMENT)) {
        const fragment = match[1] as string;
        const path = fragment.startsWith('/v1/') ? `/api${fragment}` : fragment;
        findings.push({ file: file.path, line: literal.line, value: literal.value, path });
      }
    }
  });
  return findings;
}

/**
 * Error code literal: Located on the same line as `code` and adjacent to (`code === 'x'`, `code: 'x'`, `'x' === …code`)
 * Quotation marks, snake_case string. `code` also often refers to language codes (`code: 'en'`, `code === 'auto'`), so only
 * Words with underscores or those that are the same as document enumerations are considered candidates for error codes; `typeof code === 'string'` is not counted.
 * Candidates are extracted by AST; only the code that points to the actual Speech Package declaration is processed outside the HTTP domain.
 */
export function scanErrorCodeLiterals(
  files: readonly SourceFile[],
  knownCodes: ReadonlySet<string>,
): Finding[] {
  const absolutePath = (file: SourceFile): string => resolve(PRESSAY_IMPL_ROOT, file.path);
  const sources = new Map(
    files.map((file) => [
      absolutePath(file),
      ts.createSourceFile(absolutePath(file), file.source, ts.ScriptTarget.Latest, true),
    ]),
  );
  const candidates: Array<{
    file: SourceFile;
    source: ts.SourceFile;
    literal: ts.StringLiteral | ts.NoSubstitutionTemplateLiteral;
    code: ts.Expression | undefined;
  }> = [];
  const nameOf = (node: ts.Node): string | null => {
    if (ts.isIdentifier(node)) return node.text;
    if (ts.isPropertyAccessExpression(node)) return node.name.text;
    if (
      ts.isElementAccessExpression(node) &&
      node.argumentExpression &&
      ts.isStringLiteral(node.argumentExpression)
    ) {
      return node.argumentExpression.text;
    }
    if (ts.isStringLiteral(node)) return node.text;
    if (ts.isComputedPropertyName(node) && ts.isStringLiteral(node.expression))
      return node.expression.text;
    return null;
  };
  const literalOf = (node: ts.Node): ts.StringLiteral | ts.NoSubstitutionTemplateLiteral | null =>
    ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) ? node : null;
  for (const file of files) {
    const source = sources.get(absolutePath(file))!;
    const record = (
      literal: ts.StringLiteral | ts.NoSubstitutionTemplateLiteral,
      code?: ts.Expression,
    ): void => {
      if (!literal.text.includes('_') && !knownCodes.has(literal.text)) return;
      candidates.push({ file, source, literal, code });
    };
    const visit = (node: ts.Node): void => {
      if (ts.isPropertyAssignment(node) && nameOf(node.name) === 'code') {
        const literal = literalOf(node.initializer);
        if (literal) record(literal);
      }
      if (ts.isBinaryExpression(node)) {
        if (nameOf(node.left) === 'code') {
          const literal = literalOf(node.right);
          if (literal) record(literal, node.left);
        } else if (nameOf(node.right) === 'code') {
          const literal = literalOf(node.left);
          if (literal) record(literal, node.right);
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  if (candidates.length === 0) return [];

  // No type diagram is created when there are no candidates; all root files are still loaded, preserving global declarations from indirect imports and module extensions.
  // Reuse the parsed SourceFile to avoid duplicate parsing, which could consume the budget of parallel coverage testing.
  const options: ts.CompilerOptions = {
    target: ts.ScriptTarget.ESNext,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    jsx: ts.JsxEmit.Preserve,
    skipLibCheck: true,
    noEmit: true,
    allowJs: true,
    // The root code and its import/reference constitute the client type graph, without implicitly loading all @types packages of the test host.
    // The global declarations and module extensions in the explicit root file are still fully considered in the judgment.
    types: [],
  };
  const host = ts.createCompilerHost(options);
  const readFile = host.readFile.bind(host),
    fileExists = host.fileExists.bind(host);
  const getSourceFile = host.getSourceFile.bind(host);
  host.readFile = (path) => sources.get(resolve(path))?.text ?? readFile(path);
  host.fileExists = (path) => sources.has(resolve(path)) || fileExists(path);
  host.getSourceFile = (path, ...args) =>
    sources.get(resolve(path)) ?? getSourceFile(path, ...args);
  const program = ts.createProgram([...sources.keys()], options, host);
  const checker = program.getTypeChecker();
  const isSpeechCode = (type: ts.Type | undefined): boolean => {
    const symbol = type?.aliasSymbol;
    return (
      symbol?.name === 'SpeechErrorCode' &&
      Boolean(
        symbol.declarations?.some((declaration) =>
          declaration
            .getSourceFile()
            .fileName.replaceAll('\\', '/')
            .includes('/@deepflywheel/speech/'),
        ),
      )
    );
  };
  const findings: Finding[] = [];
  for (const { file, source, literal, code } of candidates) {
    // Only SpeechErrorCode declared in the real shared package belongs to the vendor domain; identical strings do not constitute an exemption from inspection.
    if (
      program.getSourceFile(source.fileName) &&
      isSpeechCode(code ? checker.getTypeAtLocation(code) : checker.getContextualType(literal))
    )
      continue;
    findings.push({
      file: file.path,
      line: source.getLineAndCharacterOfPosition(literal.getStart(source)).line + 1,
      value: literal.text,
    });
  }
  return findings;
}

/** Files holding Pressay real-time channels: Support global, property access, and `ws` default/alias import. */
export function websocketFiles(files: readonly SourceFile[]): SourceFile[] {
  return files.filter((file) => {
    const source = ts.createSourceFile(file.path, file.source, ts.ScriptTarget.Latest, true);
    const aliases = new Set(['WebSocket']);
    for (const statement of source.statements) {
      if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier))
        continue;
      if (statement.moduleSpecifier.text !== 'ws') continue;
      const clause = statement.importClause;
      if (clause?.name) aliases.add(clause.name.text);
      if (clause?.namedBindings && ts.isNamedImports(clause.namedBindings)) {
        for (const element of clause.namedBindings.elements) {
          if ((element.propertyName?.text ?? element.name.text) === 'WebSocket')
            aliases.add(element.name.text);
        }
      }
    }
    let found = false;
    const visit = (node: ts.Node): void => {
      if (ts.isNewExpression(node)) {
        const expression = node.expression;
        if (
          (ts.isIdentifier(expression) && aliases.has(expression.text)) ||
          (ts.isPropertyAccessExpression(expression) && expression.name.text === 'WebSocket')
        )
          found = true;
      }
      if (!found) ts.forEachChild(node, visit);
    };
    visit(source);
    return found;
  });
}

function importedWireSymbols(source: ts.SourceFile): {
  readonly messageTypes: ReadonlySet<string>;
  readonly schemas: ReadonlySet<string>;
} {
  const messageTypes = new Set<string>();
  const schemas = new Set<string>();
  for (const statement of source.statements) {
    if (
      !ts.isImportDeclaration(statement) ||
      !ts.isStringLiteral(statement.moduleSpecifier) ||
      statement.moduleSpecifier.text !== '@pressay/contracts' ||
      !statement.importClause?.namedBindings ||
      !ts.isNamedImports(statement.importClause.namedBindings)
    )
      continue;
    for (const element of statement.importClause.namedBindings.elements) {
      const imported = element.propertyName?.text ?? element.name.text;
      if (imported === 'SpeechFlowServerMessage') messageTypes.add(element.name.text);
      if (imported === 'SPEECH_FLOW_SERVER_MESSAGE_SCHEMA') schemas.add(element.name.text);
    }
  }
  return { messageTypes, schemas };
}

function typeReferencesWireMessage(
  type: ts.TypeNode | undefined,
  wireTypes: ReadonlySet<string>,
): boolean {
  if (!type) return false;
  let found = false;
  const visit = (node: ts.Node): void => {
    if (
      ts.isTypeReferenceNode(node) &&
      ts.isIdentifier(node.typeName) &&
      wireTypes.has(node.typeName.text)
    )
      found = true;
    if (!found) ts.forEachChild(node, visit);
  };
  visit(type);
  return found;
}

function calledName(call: ts.CallExpression): string | null {
  if (ts.isIdentifier(call.expression)) return call.expression.text;
  if (ts.isPropertyAccessExpression(call.expression)) return call.expression.name.text;
  return null;
}

function isSchemaParseCall(
  call: ts.CallExpression,
  schemas: ReadonlySet<string>,
  methods: ReadonlySet<string>,
): boolean {
  if (!ts.isPropertyAccessExpression(call.expression)) return false;
  return (
    ts.isIdentifier(call.expression.expression) &&
    schemas.has(call.expression.expression.text) &&
    methods.has(call.expression.name.text)
  );
}

function functionName(node: ts.FunctionLikeDeclaration): string | null {
  if (
    (ts.isFunctionDeclaration(node) || ts.isMethodDeclaration(node)) &&
    node.name &&
    (ts.isIdentifier(node.name) || ts.isStringLiteral(node.name))
  )
    return node.name.text;
  if (
    (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) &&
    ts.isVariableDeclaration(node.parent) &&
    ts.isIdentifier(node.parent.name)
  )
    return node.parent.name.text;
  return null;
}

function containsWireSchemaParse(
  body: ts.ConciseBody | undefined,
  schemas: ReadonlySet<string>,
): boolean {
  if (!body) return false;
  let found = false;
  const visit = (node: ts.Node): void => {
    if (
      ts.isCallExpression(node) &&
      isSchemaParseCall(node, schemas, new Set(['parse', 'safeParse']))
    )
      found = true;
    if (!found) ts.forEachChild(node, visit);
  };
  visit(body);
  return found;
}

function unwrapExpression(expression: ts.Expression): ts.Expression {
  if (
    ts.isAsExpression(expression) ||
    ts.isTypeAssertionExpression(expression) ||
    ts.isNonNullExpression(expression) ||
    ts.isParenthesizedExpression(expression)
  )
    return unwrapExpression(expression.expression);
  return expression;
}

function expressionProducesWireMessage(
  expression: ts.Expression,
  wireValues: ReadonlySet<string>,
  wireTypes: ReadonlySet<string>,
  schemas: ReadonlySet<string>,
  decoders: ReadonlySet<string>,
): boolean {
  if (
    (ts.isAsExpression(expression) || ts.isTypeAssertionExpression(expression)) &&
    typeReferencesWireMessage(expression.type, wireTypes)
  )
    return true;
  const unwrapped = unwrapExpression(expression);
  if (ts.isIdentifier(unwrapped)) return wireValues.has(unwrapped.text);
  if (ts.isCallExpression(unwrapped)) {
    return (
      isSchemaParseCall(unwrapped, schemas, new Set(['parse'])) ||
      (calledName(unwrapped) !== null && decoders.has(calledName(unwrapped)!))
    );
  }
  return (
    ts.isPropertyAccessExpression(unwrapped) &&
    unwrapped.name.text === 'data' &&
    ts.isCallExpression(unwrapExpression(unwrapped.expression)) &&
    isSchemaParseCall(
      unwrapExpression(unwrapped.expression) as ts.CallExpression,
      schemas,
      new Set(['safeParse']),
    )
  );
}

function typeAccessRoot(node: ts.Expression): string | null {
  const expression = unwrapExpression(node);
  if (ts.isIdentifier(expression)) return expression.text;
  if (ts.isPropertyAccessExpression(expression)) return typeAccessRoot(expression.expression);
  if (ts.isElementAccessExpression(expression)) return typeAccessRoot(expression.expression);
  return null;
}

/**
 * The literal value of the message type emitted or processed in the channel file. The `type` property of the upstream object is used for direct counting; downstream.
 * Discriminant is derived from contract types, contract schema parsing, or local schema decoder, and does not depend on variable names.
 */
export function scanMessageTypeLiterals(files: readonly SourceFile[]): Finding[] {
  const findings: Finding[] = [];
  const literalOf = (node: ts.Node): ts.StringLiteral | ts.NoSubstitutionTemplateLiteral | null =>
    ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) ? node : null;
  for (const file of files) {
    const source = ts.createSourceFile(file.path, file.source, ts.ScriptTarget.Latest, true);
    const symbols = importedWireSymbols(source);
    const decoders = new Set<string>();
    const wireValues = new Set<string>();
    const wireDiscriminants = new Set<string>();
    const discoverFunctions = (node: ts.Node): void => {
      if (
        ts.isFunctionDeclaration(node) ||
        ts.isMethodDeclaration(node) ||
        ts.isArrowFunction(node) ||
        ts.isFunctionExpression(node)
      ) {
        const name = functionName(node);
        if (name && containsWireSchemaParse(node.body, symbols.schemas)) decoders.add(name);
        for (const parameter of node.parameters) {
          if (
            ts.isIdentifier(parameter.name) &&
            typeReferencesWireMessage(parameter.type, symbols.messageTypes)
          )
            wireValues.add(parameter.name.text);
        }
      }
      ts.forEachChild(node, discoverFunctions);
    };
    discoverFunctions(source);

    let changed = true;
    while (changed) {
      changed = false;
      const discoverValues = (node: ts.Node): void => {
        if (
          ts.isVariableDeclaration(node) &&
          ts.isIdentifier(node.name) &&
          (typeReferencesWireMessage(node.type, symbols.messageTypes) ||
            (node.initializer &&
              expressionProducesWireMessage(
                node.initializer,
                wireValues,
                symbols.messageTypes,
                symbols.schemas,
                decoders,
              ))) &&
          !wireValues.has(node.name.text)
        ) {
          wireValues.add(node.name.text);
          changed = true;
        }
        if (
          ts.isVariableDeclaration(node) &&
          ts.isIdentifier(node.name) &&
          node.initializer &&
          ((ts.isPropertyAccessExpression(unwrapExpression(node.initializer)) &&
            (unwrapExpression(node.initializer) as ts.PropertyAccessExpression).name.text ===
              'type') ||
            (ts.isElementAccessExpression(unwrapExpression(node.initializer)) &&
              ts.isStringLiteral(
                (unwrapExpression(node.initializer) as ts.ElementAccessExpression)
                  .argumentExpression,
              ) &&
              (
                (unwrapExpression(node.initializer) as ts.ElementAccessExpression)
                  .argumentExpression as ts.StringLiteral
              ).text === 'type')) &&
          typeAccessRoot(unwrapExpression(node.initializer)) !== null &&
          wireValues.has(typeAccessRoot(unwrapExpression(node.initializer))!) &&
          !wireDiscriminants.has(node.name.text)
        ) {
          wireDiscriminants.add(node.name.text);
          changed = true;
        }
        ts.forEachChild(node, discoverValues);
      };
      discoverValues(source);
    }

    const isWireTypeAccess = (node: ts.Node): boolean => {
      if (ts.isIdentifier(node)) return wireDiscriminants.has(node.text);
      const isTypeProperty =
        (ts.isPropertyAccessExpression(node) && node.name.text === 'type') ||
        (ts.isElementAccessExpression(node) &&
          node.argumentExpression !== undefined &&
          ts.isStringLiteral(node.argumentExpression) &&
          node.argumentExpression.text === 'type');
      if (!isTypeProperty) return false;
      const root = typeAccessRoot(node.expression);
      return root !== null && wireValues.has(root);
    };
    const record = (literal: ts.StringLiteral | ts.NoSubstitutionTemplateLiteral): void => {
      if (!/^[a-z_]+$/u.test(literal.text)) return;
      findings.push({
        file: file.path,
        line: source.getLineAndCharacterOfPosition(literal.getStart(source)).line + 1,
        value: literal.text,
      });
    };
    const visit = (node: ts.Node): void => {
      if (ts.isPropertyAssignment(node)) {
        const name =
          ts.isIdentifier(node.name) || ts.isStringLiteral(node.name)
            ? node.name.text
            : ts.isComputedPropertyName(node.name) && ts.isStringLiteral(node.name.expression)
              ? node.name.expression.text
              : null;
        const literal = literalOf(node.initializer);
        if (name === 'type' && literal) record(literal);
      } else if (
        ts.isCaseClause(node) &&
        ts.isCaseBlock(node.parent) &&
        ts.isSwitchStatement(node.parent.parent) &&
        isWireTypeAccess(node.parent.parent.expression)
      ) {
        const literal = literalOf(node.expression);
        if (literal) record(literal);
      } else if (ts.isBinaryExpression(node)) {
        if (isWireTypeAccess(node.left)) {
          const literal = literalOf(node.right);
          if (literal) record(literal);
        } else if (isWireTypeAccess(node.right)) {
          const literal = literalOf(node.left);
          if (literal) record(literal);
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  return findings;
}

export const sorted = (values: Iterable<string>): string[] => [...values].sort();

/* Projection Reconciliation Suite */

interface ProjectionSuiteOptions {
  /** Client identifier, used for testing titles. */
  readonly client: string;
  /** Relative to the source code root of `code`. */
  readonly sourceRoot: string;
  /** Whether real-time channel is available (desktop/mobile): Enable WS message type reconciliation. */
  readonly realtime: boolean;
}

/**
 * One suite per client, with four clients sharing the same set of assertions; the only difference lies in the source code root and whether a real-time channel is held.
 * The failure information for each assertion includes `file:line`, and distinguishes between "documentation unrecoverable" and "actual client violations".
 */
export function defineProjectionSuite(options: ProjectionSuiteOptions): void {
  const files = listSourceFiles(join(PRESSAY_IMPL_ROOT, options.sourceRoot));
  let cachedSurface: DocumentedSurface | null = null;
  const surface = (): DocumentedSurface => {
    cachedSurface ??= loadDocumentedSurface();
    return cachedSurface;
  };

  describe(`${options.client} 投影对账（${options.sourceRoot}）`, () => {
    it('源码树非空且只扫描 .ts/.tsx/.astro/.mjs', () => {
      expect(files.length, `${options.sourceRoot} 下没有可扫描的源码`).toBeGreaterThan(0);
    });

    it.skipIf(!hasContractDocuments)('契约文档可被 grammar.md 解析器读取', () => {
      const parsed = surface();
      expect(parsed.endpoints.size, '契约文档没有解析出任何端点').toBeGreaterThan(0);
      expect(parsed.errorCodes.size, '_shared.md 没有解析出 API_ERROR_CODE 枚举').toBeGreaterThan(
        0,
      );
    });

    it('客户端源码不手写 wire 路径字面量（路径派生要求：路径只来自 *_ENDPOINT 元数据）', () => {
      const findings = scanPathLiterals(files);
      const documented = hasContractDocuments ? surface().paths : null;
      const lines = findings.map((finding) => {
        const status =
          documented === null
            ? '（契约文档暂不可解析，无法判定是否已登记）'
            : documented.has(finding.path)
              ? '（恰好等于已登记路径，仍是手写）'
              : '（未登记路径）';
        return `${formatFinding(finding)} ${status}`;
      });
      expect(
        lines,
        `${options.client} 有 ${findings.length} 处手写 wire 路径字面量：\n  ${lines.join('\n  ')}`,
      ).toEqual([]);
    });

    it.skipIf(!hasContractDocuments)(
      '手写的路径字面量至少必须是文档已登记的路径（投影一致：投影无新事实）',
      () => {
        const documented = surface().paths;
        const undocumented = scanPathLiterals(files).filter(
          (finding) => !documented.has(finding.path),
        );
        expect(
          undocumented.map(formatFinding),
          `${options.client} 引用了契约文档未登记的路径：\n  ${undocumented.map(formatFinding).join('\n  ')}`,
        ).toEqual([]);
      },
    );

    // To build a type checking program for the entire client source code: It takes about 8 seconds to run alone, and over 30 seconds in parallel processing.
    it.skipIf(!hasContractDocuments)(
      '客户端源码不按错误码字面量分支：行动只从契约包 API_ERROR_ACTION 派生（grammar.md「错误行动行」）',
      () => {
        const { errorCodes } = surface();
        const findings = scanErrorCodeLiterals(files, errorCodes);
        expect(
          findings.map(formatFinding),
          `${options.client} 有 ${findings.length} 处按 code 字面量分支或构造（改用 clientActionFor / API_ERROR_ACTION）：\n  ${findings.map(formatFinding).join('\n  ')}`,
        ).toEqual([]);
      },
      120_000,
    );

    if (options.realtime) {
      it.skipIf(!hasContractDocuments)('实时通道消息类型 ⊆ 文档上行 ∪ 下行集合（集合闭合）', () => {
        const parsed = surface();
        const documented = new Set([...parsed.wsUpstreamTypes, ...parsed.wsDownstreamTypes]);
        expect(documented.size, '文档没有解析出任何 WS 消息类型').toBeGreaterThan(0);
        const channelFiles = websocketFiles(files);
        expect(
          channelFiles.length,
          `${options.client} 没有找到持有 WebSocket 的源码文件`,
        ).toBeGreaterThan(0);
        const unknown = scanMessageTypeLiterals(channelFiles).filter(
          (finding) => !documented.has(finding.value),
        );
        expect(
          unknown.map(formatFinding),
          `${options.client} 处理或发送了文档未定义的消息类型：\n  ${unknown.map(formatFinding).join('\n  ')}\n文档集合：${sorted(documented).join(', ')}`,
        ).toEqual([]);
      });
    }
  });
}
