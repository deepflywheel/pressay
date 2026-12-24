import {
  contractDocumentPath,
  hasContractDocuments,
} from '../../packages/contracts/testing/documentation.mjs';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';
import ts from 'typescript';

import { containsRunnableTestSource } from '../../apps/server/tests/helpers/runnable-tests.js';

/**
 * Integrity assertion for the reconciliation register (the contract verification rules "Projection Register").
 *
 * The projected set represents the answer to the question “Who has encoded the wire or persistent facts”? This answer must be registered, and the completeness of such registrations is subject to verification.
 * Each known projection type either has an entry or has no reason for not to exist; the test file pointed to by each entry must exist.
 * And read the contract document through grammar.mjs—retest of hard-coded expectations is not eligible for reconciliation.
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = join(HERE, '../..');
const REGISTRY_PATH = join(REPO_ROOT, 'contracts.conformance.json');

/** the contract verification rules "Answer Types for 'Projection Registration'; new types should be updated after synchronizing the registration description." */
const KNOWN_KINDS = [
  'contract-package',
  'server-routes',
  'database-schema',
  'client',
  'recorded-sample',
] as const;

/** Mechanical criterion for test case eligibility: Source code reference syntax parser module. */
const GRAMMAR_IMPORT = 'contracts/grammar.mjs';

interface Projection {
  readonly kind: string;
  readonly location: string;
  readonly test: string | readonly string[];
}

interface Absent {
  readonly kind: string;
  readonly reason: string;
}

interface Registry {
  readonly product: string;
  readonly docs: string;
  readonly undecidedBudget: number;
  readonly projections: readonly Projection[];
  readonly absent: readonly Absent[];
}

const registry = JSON.parse(readFileSync(REGISTRY_PATH, 'utf8')) as Registry;

function discoveredProjectionLocations(): Array<{ kind: string; location: string }> {
  const pressay = join(REPO_ROOT);
  const apps = join(pressay, 'apps');
  const discovered: Array<{ kind: string; location: string }> = [
    {
      kind: 'contract-package',
      location: relative(REPO_ROOT, join(pressay, 'packages/contracts')),
    },
    { kind: 'server-routes', location: relative(REPO_ROOT, join(apps, 'server/src')) },
    {
      kind: 'database-schema',
      location: relative(REPO_ROOT, join(apps, 'server/src/platform/db/migrations.ts')),
    },
  ];
  for (const app of readdirSync(apps, { withFileTypes: true })) {
    if (!app.isDirectory() || app.name === 'server' || app.name.startsWith('.')) continue;
    discovered.push({ kind: 'client', location: relative(REPO_ROOT, join(apps, app.name)) });
  }
  for (const native of ['android', 'harmony', 'ios']) {
    const location = join(apps, 'mobile', native);
    if (existsSync(location)) {
      discovered.push({ kind: 'recorded-sample', location: relative(REPO_ROOT, location) });
    }
  }
  // The HarmonyOS ArkTS layer is a separate client implementation of the wire (IME, voice session, native modules);
  // the RN code it bundles is `apps/mobile/src`, already covered by the mobile client entry.
  const harmony = join(apps, 'mobile', 'harmony');
  if (existsSync(harmony))
    discovered.push({ kind: 'client', location: relative(REPO_ROOT, harmony) });
  return discovered
    .map(({ kind, location }) => ({ kind, location: location.split(sep).join('/') }))
    .sort((left, right) =>
      `${left.kind}:${left.location}`.localeCompare(`${right.kind}:${right.location}`),
    );
}

function testFilesOf(projection: Projection): readonly string[] {
  return typeof projection.test === 'string' ? [projection.test] : projection.test;
}

function importsOf(file: string): string[] {
  const source = readFileSync(file, 'utf8');
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  return tree.statements.flatMap((statement) => {
    if (
      (ts.isImportDeclaration(statement) || ts.isExportDeclaration(statement)) &&
      statement.moduleSpecifier &&
      ts.isStringLiteral(statement.moduleSpecifier)
    )
      return [statement.moduleSpecifier.text];
    return [];
  });
}

/**
 * The test file itself or the modules it references via relative paths (shared harnesses) are eligible if they contain a syntax parser.
 * Only follow relative imports, not package names—contract packages and vitest are not parsers.
 */
function readsContractDocs(file: string, seen = new Set<string>()): boolean {
  if (seen.has(file) || !existsSync(file)) return false;
  seen.add(file);
  for (const imported of importsOf(file)) {
    if (imported.endsWith(GRAMMAR_IMPORT)) return true;
    if (!imported.startsWith('.')) continue;
    const specifier = imported.replace(/\.js$/u, '.ts');
    if (readsContractDocs(join(dirname(file), specifier), seen)) return true;
  }
  return false;
}

function containsRunnableTest(file: string, seen = new Set<string>()): boolean {
  if (seen.has(file) || !existsSync(file)) return false;
  seen.add(file);
  const source = readFileSync(file, 'utf8');
  if (containsRunnableTestSource(source, file)) return true;
  for (const imported of importsOf(file)) {
    if (!imported.startsWith('.')) continue;
    const specifier = imported.replace(/\.js$/u, '.ts');
    if (containsRunnableTest(join(dirname(file), specifier), seen)) return true;
  }
  return false;
}

describe('对账登记表', () => {
  it('登记表指向本产品及其契约目录，预算是数字', () => {
    expect(registry.product).toBe('pressay');
    expect(registry.docs).toBe('contracts');
    expect(Number.isInteger(registry.undecidedBudget) && registry.undecidedBudget >= 0).toBe(true);
  });

  it.skipIf(!hasContractDocuments)(
    'API and entity specifications exist in the supplied contract documents',
    () => {
      expect(existsSync(contractDocumentPath('api'))).toBe(true);
      expect(existsSync(contractDocumentPath('entities'))).toBe(true);
    },
  );

  it('只使用已知投影类型', () => {
    const unknown = [...registry.projections, ...registry.absent]
      .map((entry) => entry.kind)
      .filter((kind) => !(KNOWN_KINDS as readonly string[]).includes(kind));

    expect(unknown, `未知投影类型：${unknown.join(', ')}`).toEqual([]);
  });

  it('每个已知类型要么有投影条目，要么有不存在原因，且不能两者皆是', () => {
    const present = new Set(registry.projections.map((entry) => entry.kind));
    const absent = new Set(registry.absent.map((entry) => entry.kind));
    for (const kind of KNOWN_KINDS) {
      expect(present.has(kind) || absent.has(kind), `投影类型 ${kind} 既未登记也未声明不存在`).toBe(
        true,
      );
      expect(
        present.has(kind) && absent.has(kind),
        `投影类型 ${kind} 不能同时登记与声明不存在`,
      ).toBe(false);
    }
    for (const entry of registry.absent) {
      expect(
        typeof entry.reason === 'string' && entry.reason.trim().length > 0,
        `${entry.kind} 的不存在原因为空`,
      ).toBe(true);
    }
  });

  it('登记位置存在且与仓库自动发现的投影恰好相等', () => {
    const missing = registry.projections
      .filter((entry) => !existsSync(join(REPO_ROOT, entry.location)))
      .map((entry) => `${entry.kind} → ${entry.location}`);

    expect(missing, `投影位置不存在：\n${missing.join('\n')}`).toEqual([]);

    const registered = registry.projections
      .map(({ kind, location }) => ({ kind, location }))
      .sort((left, right) =>
        `${left.kind}:${left.location}`.localeCompare(`${right.kind}:${right.location}`),
      );

    expect(registered).toEqual(discoveredProjectionLocations());
    expect(new Set(registered.map((entry) => `${entry.kind}:${entry.location}`)).size).toBe(
      registered.length,
    );
  });

  it('每个条目指向的对账测试文件存在，并通过语法解析器读取契约文档', () => {
    const problems: string[] = [];
    for (const entry of registry.projections) {
      const files = testFilesOf(entry);
      if (files.length === 0) problems.push(`${entry.kind}（${entry.location}）没有登记测试文件`);
      for (const file of files) {
        const path = join(REPO_ROOT, file);
        if (!existsSync(path)) {
          problems.push(`${entry.kind}（${entry.location}）：测试文件不存在 ${file}`);
          continue;
        }
        if (!readsContractDocs(path)) {
          problems.push(
            `${entry.kind}（${entry.location}）：${file} 未引用 ${GRAMMAR_IMPORT}，不具备对账资格`,
          );
        }
        if (!/\.(?:test|spec)\.ts$/u.test(file)) {
          problems.push(`${entry.kind}（${entry.location}）：${file} 不会被 Vitest include 收集`);
        }
        if (!containsRunnableTest(path)) {
          problems.push(`${entry.kind}（${entry.location}）：${file} 没有可运行的 it/test 用例`);
        }
      }
    }

    expect(problems, problems.join('\n')).toEqual([]);
  });
});
