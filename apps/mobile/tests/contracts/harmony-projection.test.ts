import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath, URL } from 'node:url';

import ts from 'typescript';
import { describe, expect, it } from 'vitest';

import {
  API_ERROR_ACTION,
  RUN_PHASE_TRANSITIONS,
  RUN_PHASES,
  SPEECH_FALLBACK,
  SPEECH_FLOW_MAX_RUN_MS,
  SPEECH_FLOW_URGENT_COUNTDOWN_MS,
  SPEECH_FLOW_WARNING_AT_MS,
  SPEECH_TICKET,
} from '@pressay/contracts';

import { hasContractDocuments } from '../../../../packages/contracts/testing/documentation.mjs';
import {
  loadDocumentedSurface,
  PRESSAY_IMPL_ROOT,
  scanPathLiterals,
  sorted,
} from '../../../../packages/contracts/testing/client-projection.js';

import * as generatedAction from '../../harmony/entry/src/main/ets/generated/PressayClientAction.generated';
import * as generatedPhase from '../../harmony/entry/src/main/ets/generated/PressayRunPhase.generated';

/**
 * Contract reconciliation for the HarmonyOS ArkTS layer (`apps/mobile/harmony`).
 *
 * The RN code bundled for HarmonyOS is `apps/mobile/src`, already covered by contract-projection.test.ts. The ArkTS
 * layer (IME controller, voice session, recorder, native modules) is a third native client, like the Android IME and
 * the iOS keyboard, but it cannot import `@pressay/contracts`. It therefore:
 * - reads contract values only from the generated copy in `ets/generated/` (generate-native-sources.mjs), and never
 *   redeclares them by hand;
 * - may only name wire paths, WS message types and error codes the contract documents define.
 * See docs/mobile-platforms.md for the code-sharing boundary.
 */

const HARMONY_ROOT = 'apps/mobile/harmony/entry/src/main/ets';
const GENERATED_DIR = `${HARMONY_ROOT}/generated`;
/**
 * Vendor protocols, not the Pressay wire: realtime provider adapters (own provider-conformance fixture) and the
 * direct file upload to the provider, whose local failure codes are not API error codes.
 */
const VENDOR_FILES = new Set([
  `${HARMONY_ROOT}/ime/ProviderAdapters.ts`,
  `${HARMONY_ROOT}/pressay/FileTranscription.ts`,
]);

interface SourceFile {
  readonly path: string;
  readonly source: string;
  readonly lines: readonly string[];
}

function harmonySources(): SourceFile[] {
  const files: SourceFile[] = [];
  const walk = (directory: string): void => {
    for (const entry of readdirSync(directory).sort()) {
      const absolute = join(directory, entry);
      if (statSync(absolute).isDirectory()) {
        walk(absolute);
        continue;
      }
      if (!/\.(?:ts|ets)$/u.test(entry)) continue;
      const source = readFileSync(absolute, 'utf8');
      files.push({
        path: relative(PRESSAY_IMPL_ROOT, absolute).replaceAll('\\', '/'),
        source,
        lines: source.split(/\r?\n/u),
      });
    }
  };
  walk(join(PRESSAY_IMPL_ROOT, HARMONY_ROOT));
  return files;
}

const files = harmonySources();
const handWritten = files.filter((file) => !file.path.startsWith(`${GENERATED_DIR}/`));
const pressayWireFiles = handWritten.filter((file) => !VENDOR_FILES.has(file.path));

const parse = (file: SourceFile): ts.SourceFile =>
  ts.createSourceFile(file.path, file.source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);

const lineOf = (tree: ts.SourceFile, node: ts.Node): number =>
  tree.getLineAndCharacterOfPosition(node.getStart(tree)).line + 1;

const stringLiteral = (node: ts.Node | undefined): string | null =>
  node && (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) ? node.text : null;

const propertyName = (node: ts.Node): string | null => {
  if (ts.isIdentifier(node) || ts.isStringLiteral(node)) return node.text;
  if (ts.isPropertyAccessExpression(node)) return node.name.text;
  return null;
};

interface Finding {
  readonly file: string;
  readonly line: number;
  readonly value: string;
}

const format = (finding: Finding): string => `${finding.file}:${finding.line}  ${finding.value}`;

/** Top-level declarations (const, function, class, enum) across the hand-written ArkTS layer. */
function topLevelDeclarations(): Finding[] {
  const findings: Finding[] = [];
  for (const file of handWritten) {
    const tree = parse(file);
    for (const statement of tree.statements) {
      const names: ts.Node[] = [];
      if (ts.isVariableStatement(statement))
        for (const declaration of statement.declarationList.declarations)
          names.push(declaration.name);
      if (
        (ts.isFunctionDeclaration(statement) ||
          ts.isClassDeclaration(statement) ||
          ts.isEnumDeclaration(statement) ||
          ts.isTypeAliasDeclaration(statement)) &&
        statement.name
      )
        names.push(statement.name);
      for (const name of names)
        if (ts.isIdentifier(name))
          findings.push({ file: file.path, line: lineOf(tree, name), value: name.text });
    }
  }
  return findings;
}

/** Upstream: `{ type: '...' }` objects serialized with JSON.stringify and sent on a socket. */
function sentMessageTypes(): Finding[] {
  const findings: Finding[] = [];
  for (const file of pressayWireFiles) {
    const tree = parse(file);
    const visit = (node: ts.Node): void => {
      if (
        ts.isCallExpression(node) &&
        propertyName(node.expression) === 'send' &&
        node.arguments[0] &&
        ts.isCallExpression(node.arguments[0]) &&
        propertyName(node.arguments[0].expression) === 'stringify'
      ) {
        const payload = node.arguments[0].arguments[0];
        if (payload && ts.isObjectLiteralExpression(payload)) {
          for (const property of payload.properties) {
            if (!ts.isPropertyAssignment(property) || propertyName(property.name) !== 'type')
              continue;
            const value = stringLiteral(property.initializer);
            if (value) findings.push({ file: file.path, line: lineOf(tree, property), value });
          }
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(tree);
  }
  return findings;
}

/** Downstream: `case` labels of `switch (x.type)` inside methods that handle Pressay channel messages. */
function handledMessageTypes(): Finding[] {
  const findings: Finding[] = [];
  for (const file of pressayWireFiles) {
    const tree = parse(file);
    const visit = (node: ts.Node, inHandler: boolean): void => {
      const handler =
        inHandler ||
        ((ts.isMethodDeclaration(node) || ts.isFunctionDeclaration(node)) &&
          node.name !== undefined &&
          /^onPressay[A-Z]?\w*Message$/u.test(node.name.getText(tree)));
      if (
        handler &&
        ts.isSwitchStatement(node) &&
        ts.isPropertyAccessExpression(node.expression) &&
        node.expression.name.text === 'type'
      ) {
        for (const clause of node.caseBlock.clauses) {
          if (!ts.isCaseClause(clause)) continue;
          const value = stringLiteral(clause.expression);
          if (value) findings.push({ file: file.path, line: lineOf(tree, clause), value });
        }
      }
      ts.forEachChild(node, (child) => visit(child, handler));
    };
    visit(tree, false);
  }
  return findings;
}

/**
 * Error code literals: compared with, or assigned to, something named `code` / `failureCode`
 * (`payload.code === 'x'`, `code: 'x'`). Only snake_case words count, as in the shared client scanner.
 */
function errorCodeLiterals(): Finding[] {
  const codeNames = new Set(['code', 'failureCode']);
  const findings: Finding[] = [];
  const equality = new Set([
    ts.SyntaxKind.EqualsEqualsEqualsToken,
    ts.SyntaxKind.ExclamationEqualsEqualsToken,
    ts.SyntaxKind.EqualsEqualsToken,
    ts.SyntaxKind.ExclamationEqualsToken,
  ]);
  for (const file of pressayWireFiles) {
    const tree = parse(file);
    const record = (node: ts.Node | undefined): void => {
      const value = stringLiteral(node);
      if (node && value && /^[a-z]+(?:_[a-z]+)+$/u.test(value))
        findings.push({ file: file.path, line: lineOf(tree, node), value });
    };
    const visit = (node: ts.Node): void => {
      if (ts.isBinaryExpression(node) && equality.has(node.operatorToken.kind)) {
        if (codeNames.has(propertyName(node.left) ?? '')) record(node.right);
        if (codeNames.has(propertyName(node.right) ?? '')) record(node.left);
      }
      if (ts.isPropertyAssignment(node) && codeNames.has(propertyName(node.name) ?? ''))
        record(node.initializer);
      ts.forEachChild(node, visit);
    };
    visit(tree);
  }
  return findings;
}

let cachedSurface: ReturnType<typeof loadDocumentedSurface> | null = null;
const surface = (): ReturnType<typeof loadDocumentedSurface> => {
  cachedSurface ??= loadDocumentedSurface();
  return cachedSurface;
};

describe('HarmonyOS ArkTS layer: generated contract copy', () => {
  it('the committed ArkTS copy matches the generator', () => {
    const generator = fileURLToPath(
      new URL('../../scripts/generate-native-sources.mjs', import.meta.url),
    );
    execFileSync(process.execPath, [generator, '--check', '--skip-colors']);
  });

  it('run phases, transitions and budgets equal the contracts package', () => {
    expect([...generatedPhase.RUN_PHASES]).toEqual([...RUN_PHASES]);
    for (const phase of RUN_PHASES)
      expect([...generatedPhase.RUN_PHASE_TRANSITIONS[phase]]).toEqual([
        ...RUN_PHASE_TRANSITIONS[phase],
      ]);
    expect(generatedPhase.SPEECH_TICKET).toEqual(SPEECH_TICKET);
    expect(generatedPhase.SPEECH_FALLBACK).toEqual(SPEECH_FALLBACK);
    expect(generatedPhase.SPEECH_TIMING).toEqual({
      warningAtMs: SPEECH_FLOW_WARNING_AT_MS,
      urgentCountdownMs: SPEECH_FLOW_URGENT_COUNTDOWN_MS,
      maxRunMs: SPEECH_FLOW_MAX_RUN_MS,
    });
  });

  it('error code → client action equals API_ERROR_ACTION, unknown codes report a defect', () => {
    for (const [code, action] of Object.entries(API_ERROR_ACTION))
      expect(generatedAction.clientActionForCode(code), code).toBe(action);
    expect(generatedAction.clientActionForCode('not_a_contract_code')).toBe('report_defect');
    expect(generatedAction.clientActionForCode(undefined)).toBe('report_defect');
  });

  it('hand-written ArkTS never redeclares a generated contract name', () => {
    const generatedNames = new Set([
      ...Object.keys(generatedPhase),
      ...Object.keys(generatedAction),
      'RunPhase',
      'ClientAction',
    ]);
    const redeclared = topLevelDeclarations().filter((finding) =>
      generatedNames.has(finding.value),
    );
    expect(
      redeclared.map(format),
      `Import these from ${GENERATED_DIR} instead of redeclaring them:\n  ${redeclared.map(format).join('\n  ')}`,
    ).toEqual([]);
  });

  it('recording duration limits are not hand-written numbers', () => {
    const literal = /^(?:MAX_(?:RUN|DURATION|RECORDING)\w*|\w*HARD_STOP\w*)$/u;
    const findings: Finding[] = [];
    for (const file of handWritten) {
      const tree = parse(file);
      const visit = (node: ts.Node): void => {
        if (
          ts.isVariableDeclaration(node) &&
          ts.isIdentifier(node.name) &&
          literal.test(node.name.text) &&
          node.initializer &&
          /^[\d_\s*+()]+$/u.test(node.initializer.getText(tree))
        )
          findings.push({
            file: file.path,
            line: lineOf(tree, node),
            value: `${node.name.text} = ${node.initializer.getText(tree)}`,
          });
        ts.forEachChild(node, visit);
      };
      visit(tree);
    }
    expect(
      findings.map(format),
      `Use SPEECH_TIMING / RECORDING_LIMITS from ${GENERATED_DIR}:\n  ${findings.map(format).join('\n  ')}`,
    ).toEqual([]);
  });
});

describe.skipIf(!hasContractDocuments)(
  'HarmonyOS ArkTS layer: wire facts ⊆ contract documents',
  () => {
    it('every wire path literal is a documented path', () => {
      const findings = scanPathLiterals(pressayWireFiles);
      expect(findings.length, 'no wire path found in the HarmonyOS ArkTS layer').toBeGreaterThan(0);
      const undocumented = findings.filter((finding) => !surface().paths.has(finding.path));
      expect(
        undocumented.map(format),
        `HarmonyOS names paths the contract documents do not define:\n  ${undocumented.map(format).join('\n  ')}`,
      ).toEqual([]);
    });

    it('WS message types sent upstream ⊆ documented upstream set', () => {
      const sent = sentMessageTypes();
      expect(sent.length, 'no upstream WS message found').toBeGreaterThan(0);
      const unknown = sent.filter((finding) => !surface().wsUpstreamTypes.has(finding.value));
      expect(
        unknown.map(format),
        `Undocumented upstream types:\n  ${unknown.map(format).join('\n  ')}\nDocumented: ${sorted(surface().wsUpstreamTypes).join(', ')}`,
      ).toEqual([]);
    });

    it('WS message types handled downstream ⊆ documented downstream set', () => {
      const handled = handledMessageTypes();
      expect(handled.length, 'no onPressay*Message switch on message.type found').toBeGreaterThan(
        0,
      );
      const unknown = handled.filter((finding) => !surface().wsDownstreamTypes.has(finding.value));
      expect(
        unknown.map(format),
        `Undocumented downstream types:\n  ${unknown.map(format).join('\n  ')}\nDocumented: ${sorted(surface().wsDownstreamTypes).join(', ')}`,
      ).toEqual([]);
    });

    it('error codes the ArkTS layer branches on ⊆ documented API_ERROR_CODE', () => {
      const unknown = errorCodeLiterals().filter(
        (finding) => !surface().errorCodes.has(finding.value),
      );
      expect(
        unknown.map(format),
        `Undocumented error codes:\n  ${unknown.map(format).join('\n  ')}\nDocumented: ${sorted(surface().errorCodes).join(', ')}`,
      ).toEqual([]);
    });
  },
);

it('keeps omitted words while ignoring an exact timed preview replay', async () => {
  const { TranscriptCoverage } =
    await import('../../harmony/entry/src/main/ets/generated/TranscriptCoverage.generated');
  const c = new TranscriptCoverage(200);
  c.transcript(true, '不要发', 1200, 200);
  c.transcript(false, '不要发', 1200, 200);
  expect(c.unsafe(false)).toBe(false);
  c.transcript(false, '不要发', 2200, 1200);
  expect(c.unsafe(false)).toBe(true);
  for (const [preview, final] of [
    ['去不去', '去'],
    ['不要发', '要发'],
    ['他没来', '他来。'],
    ['转账5000', '转账500'],
    ['下午三点半', '下午三点'],
    ['发给张三和李四', '发给张三'],
  ] as const) {
    const run = new TranscriptCoverage(200);
    run.transcript(false, preview, 1200, 200);
    run.transcript(true, final, 1200, 200);
    expect(run.rejectionReason(false)).toBe('pending_preview');
  }
});
