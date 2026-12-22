import {
  contractDocumentPath,
  hasContractDocuments,
} from '../../packages/contracts/testing/documentation.mjs';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

import { beforeAll, describe, expect, it } from 'vitest';

import {
  checkInvariantReferences,
  collectInvariants,
  parseApiDocument,
  parseEntityDocument,
} from '../../scripts/toolchain/scripts/contracts/grammar.mjs';
import { collectRunnableTestTitles } from '../../apps/server/tests/helpers/runnable-tests.js';
import { loadContractDocuments } from './contract-documents.js';

/**
 * Invariant row reconciliation (the contract format "Invariants", the contract verification rules "Projection Registration").
 *
 * Each `[<test-id>]` in the document must appear only once in the registered test source code (unverified behaviors must be explicitly noted);
 * The id appearing in the test title but not in the documentation is an orphan, which also constitutes a violation. The `[未判定]` lines are explicit exemptions, and the number is subject to the budget assertion in the registration form.
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = join(HERE, '../..');
const PRODUCT_ROOT = REPO_ROOT;
const REGISTRY_PATH = join(PRODUCT_ROOT, 'contracts.conformance.json');

// Pods and build are generated in-place by the build toolchain, including symbolic links left behind by the Hermes replacement script. They are not the source of test files.
const SKIPPED_DIRS = new Set(['node_modules', '.turbo', '.git', 'Pods', 'build', 'DerivedData']);

function listTestFiles(root: string): string[] {
  const files: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (SKIPPED_DIRS.has(entry.name) || entry.name === 'dist' || entry.name.startsWith('dist-'))
        continue;
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (
          /^packages\/[^/]+\/(?:code|releases)$/u.test(relative(root, path).replaceAll('\\', '/'))
        )
          continue;
        walk(path);
      } else if (entry.isFile() && /\.test\.tsx?$/u.test(entry.name)) files.push(path);
    }
  };
  for (const directory of ['apps', 'packages', 'scripts', 'tests']) walk(join(root, directory));
  return files.sort();
}

const TITLE_ID = /^\[([a-z0-9-]+\.[a-z0-9-]+)\]/u;

function collectTitleIds(): Map<string, string[]> {
  const occurrences = new Map<string, string[]>();
  for (const file of listTestFiles(PRODUCT_ROOT)) {
    const source = readFileSync(file, 'utf8');
    for (const title of collectRunnableTestTitles(source, file)) {
      const id = TITLE_ID.exec(title)?.[1];
      if (!id) continue;
      const list = occurrences.get(id) ?? [];
      list.push(relative(REPO_ROOT, file));
      occurrences.set(id, list);
    }
  }
  return occurrences;
}

let titles: ReturnType<typeof collectTitleIds>;
beforeAll(() => {
  titles = collectTitleIds();
});

function loadInvariants() {
  const apiDocs = loadContractDocuments('api', parseApiDocument);
  const entityDocs = loadContractDocuments('entities', parseEntityDocument);
  const api = apiDocs.documents.map(({ document }) => document);
  const entities = entityDocs.documents.map(({ document }) => document);
  const invariants = collectInvariants(api, entities) as {
    bound: { file: string; lineNumber: number; testId: string; text: string }[];
    undecided: { file: string; lineNumber: number; text: string }[];
  };
  return { apiDocs, entityDocs, api, entities, invariants, titles };
}

it('扫描可执行测试标题时每个契约不变量只能由一条用例声明', () => {
  expect(titles.size).toBeGreaterThan(0);
  for (const [id, files] of titles) expect(files, id).toHaveLength(1);
});

describe.skipIf(!hasContractDocuments)('不变量对账', () => {
  let context: ReturnType<typeof loadInvariants>;

  beforeAll(() => {
    context = loadInvariants();
  });

  it('全部契约文档都能被语法解析器读取', () => {
    const { apiDocs, entityDocs } = context;
    const errors = [...apiDocs.parseErrors, ...entityDocs.parseErrors];

    expect(errors, errors.join('\n')).toEqual([]);
  });

  it('文档里每个 test-id 在测试标题中出现且仅出现一次', () => {
    const { invariants, titles } = context;
    const problems: string[] = [];
    const seen = new Map<string, string>();
    for (const item of invariants.bound) {
      const previous = seen.get(item.testId);
      if (previous)
        problems.push(`${item.file}:${item.lineNumber} [${item.testId}] 与 ${previous} 重复声明`);
      seen.set(item.testId, `${item.file}:${item.lineNumber}`);
      const files = titles.get(item.testId) ?? [];
      if (files.length === 0)
        problems.push(`${item.file}:${item.lineNumber} [${item.testId}] 没有任何测试标题实现它`);
      else if (files.length > 1)
        problems.push(
          `${item.file}:${item.lineNumber} [${item.testId}] 在测试标题中出现 ${files.length} 次：${files.join(', ')}`,
        );
    }

    expect(problems, problems.join('\n')).toEqual([]);
    expect(invariants.bound.length).toBeGreaterThan(0);
  });

  it('测试标题里的 test-id 都在文档中声明（无孤儿）', () => {
    const { invariants, titles } = context;
    const declared = new Set(invariants.bound.map((item) => item.testId));
    const orphans = [...titles.entries()]
      .filter(([id]) => !declared.has(id))
      .map(([id, files]) => `[${id}] 出现在 ${files.join(', ')}，文档未声明`);

    expect(orphans, orphans.join('\n')).toEqual([]);
  });

  it('OTP 数据库时钟不变量与 repository 共用精确 statement wall-clock primitive', () => {
    const { invariants } = context;
    const invariant = invariants.bound.find((item) => item.testId === 'auth.otp-database-clock');

    expect(invariant).toBeDefined();
    const contract = readFileSync(
      contractDocumentPath('api', 'auth-email-otp-challenges.md'),
      'utf8',
    );

    expect(contract).toContain('statement wall clock `clock_timestamp()`');
    expect(contract).not.toContain('CURRENT_TIMESTAMP');

    const repository = readFileSync(
      join(PRODUCT_ROOT, 'apps/server/src/data-access/otp.repository.ts'),
      'utf8',
    );

    expect(repository).toContain('clock_timestamp()');
    expect(repository).not.toContain('CURRENT_TIMESTAMP');
  });

  it('不变量行引用的标识符都能解析到本目录 Surface（散文不得替 Surface 另立名字）', () => {
    const { api, entities } = context;
    const violations = checkInvariantReferences(api, entities) as {
      file: string;
      lineNumber: number;
      identifier: string;
      text: string;
    }[];
    const listing = violations.map(
      (item) => `${item.file}:${item.lineNumber} \`${item.identifier}\` —— ${item.text}`,
    );

    expect(listing, listing.join('\n')).toEqual([]);
  });

  it('未判定数量不超过登记表预算', () => {
    const { invariants } = context;
    const registry = JSON.parse(readFileSync(REGISTRY_PATH, 'utf8')) as { undecidedBudget: number };

    expect(typeof registry.undecidedBudget).toBe('number');
    const listing = invariants.undecided
      .map((item) => `${item.file}:${item.lineNumber} ${item.text}`)
      .join('\n');

    expect(
      invariants.undecided.length,
      `未判定 ${invariants.undecided.length} 条，预算 ${registry.undecidedBudget}：\n${listing}`,
    ).toBeLessThanOrEqual(registry.undecidedBudget);
  });
});
