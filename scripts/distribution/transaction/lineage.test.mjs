import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, test } from 'vitest';
import { historicalPathspecs, productionLineage } from './lineage.mjs';
import { assertClientOnlyCompatible } from './state.mjs';

const roots = [];
function repository() {
  const repo = mkdtempSync(path.join(tmpdir(), 'pressay-lineage-'));
  roots.push(repo);
  const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
  git('init', '-q');
  const commit = (file, content = file) => {
    mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
    writeFileSync(path.join(repo, file), content);
    git('add', '-A');
    git('-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-qm', file);
    return git('rev-parse', 'HEAD');
  };
  return { repo, git, commit };
}

// The earlier repository holds production and the split commit; this repository starts afterwards.
const earlier = {};
const current = {};
beforeAll(() => {
  const before = repository();
  earlier.repo = before.repo;
  earlier.production = before.commit('products/pressay/code/packages/contracts/src/index.ts', 'v1');
  earlier.split = before.commit('products/pressay/code/apps/desktop/main.ts');
  before.git('checkout', '-q', '-b', 'side', earlier.production);
  earlier.unrelated = before.commit('other/file.ts');
  earlier.contractChange = before.commit('products/pressay/contracts/api/commands.md');
  const after = repository();
  current.repo = after.repo;
  current.root = after.commit('packages/contracts/src/index.ts', 'v1');
  current.head = after.commit('apps/mobile/index.ts');
});
afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});
const environment = (overrides = {}) => ({
  DF_PRESSAY_BASELINE_ROOT: earlier.repo,
  DF_PRESSAY_HISTORICAL_PATHS: JSON.stringify({
    codeRoots: ['_impl/products/pressay', 'products/pressay/code'],
    documentRoot: 'products/pressay',
    splitRef: earlier.split,
    splitRoot: current.root,
    ...overrides,
  }),
});

test('现网提交在本仓库时按本仓库祖先关系判定', () => {
  assert.deepEqual(
    productionLineage(current.root, current.head, { cwd: current.repo, environment: {} }),
    { kind: 'direct' },
  );
  assert.equal(
    productionLineage(current.head, current.root, { cwd: current.repo, environment: {} }),
    null,
  );
});

test('现网提交只在拆仓前的仓库时，须是声明的拆分提交的祖先，且候选承接本仓库首个提交', () => {
  assert.deepEqual(
    productionLineage(earlier.production, current.head, {
      cwd: current.repo,
      environment: environment(),
    }),
    { kind: 'split', baselineRoot: earlier.repo, splitRef: earlier.split, splitRoot: current.root },
  );
  // Without the parent repository's declaration the earlier history is unknown.
  assert.equal(
    productionLineage(earlier.production, current.head, { cwd: current.repo, environment: {} }),
    null,
  );
  // A production commit on a branch that never reached the split commit is not an ancestor.
  assert.equal(
    productionLineage(earlier.unrelated, current.head, {
      cwd: current.repo,
      environment: environment(),
    }),
    null,
  );
  // The declared first commit must belong to this repository's history.
  assert.equal(
    productionLineage(earlier.production, current.head, {
      cwd: current.repo,
      environment: environment({ splitRoot: 'f'.repeat(40) }),
    }),
    null,
  );
});

test('历史路径按拆仓前的产品根目录展开', () => {
  assert.deepEqual(historicalPathspecs(['contracts', 'deploy'], environment()), [
    'products/pressay/contracts',
    'products/pressay/deploy',
    '_impl/products/pressay/contracts',
    '_impl/products/pressay/deploy',
    'products/pressay/code/contracts',
    'products/pressay/code/deploy',
  ]);
});

test('跨拆仓的仅客户端发布分段比较契约与部署配置', () => {
  assert.doesNotThrow(() =>
    assertClientOnlyCompatible(earlier.production, current.head, {
      cwd: current.repo,
      environment: environment(),
    }),
  );
  // A contract change between production and the split commit requires the backend.
  assert.throws(
    () =>
      assertClientOnlyCompatible(earlier.production, current.head, {
        cwd: current.repo,
        environment: environment({ splitRef: earlier.contractChange }),
      }),
    /backend[^]*products\/pressay\/contracts\/api\/commands\.md/u,
  );
  assert.throws(
    () =>
      assertClientOnlyCompatible(earlier.unrelated, current.head, {
        cwd: current.repo,
        environment: environment(),
      }),
    /祖先/u,
  );
});
