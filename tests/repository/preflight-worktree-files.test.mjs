import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  gitFiles,
  pressayPlaywrightConfigPaths,
  pressayTestFilePaths,
  pressayVitestManifestPaths,
} from '../../scripts/verification/preflight/run.mjs';

test('门禁文件全集包含当前已跟踪与未跟踪文件，排除尚未暂存的删除项和忽略文件', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'pressay-preflight-files-'));
  const git = (...args) => execFileSync('git', args, { cwd: root, stdio: 'pipe' });
  try {
    git('init');
    writeFileSync(path.join(root, '.gitignore'), 'ignored.test.ts\n');
    for (const file of ['present.test.ts', 'deleted.test.ts'])
      writeFileSync(path.join(root, file), 'test();');
    git('add', '.');
    rmSync(path.join(root, 'deleted.test.ts'));
    writeFileSync(path.join(root, 'new.test.ts'), 'test();');
    writeFileSync(path.join(root, 'ignored.test.ts'), 'test();');
    assert.deepEqual(gitFiles(root).sort(), ['.gitignore', 'new.test.ts', 'present.test.ts']);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('产品预检收集现行工作区测试，独立包源码和已发布快照使用自己的工具链', () => {
  const paths = [
    'package.json',
    'apps/web/package.json',
    'apps/web/playwright.config.ts',
    'apps/web/tests/routes.test.ts',
    'packages/contracts/package.json',
    'packages/contracts/tests/projection.test.ts',
    'packages/billing/code/package.json',
    'packages/billing/code/playwright.config.ts',
    'packages/billing/code/src/billing.test.ts',
    'packages/billing/releases/0.4.0/source/package.json',
    'packages/billing/releases/0.4.0/source/playwright.config.ts',
    'packages/billing/releases/0.4.0/source/src/billing.test.ts',
  ];
  assert.deepEqual(pressayVitestManifestPaths(paths), [
    'package.json',
    'apps/web/package.json',
    'packages/contracts/package.json',
  ]);
  assert.deepEqual(pressayPlaywrightConfigPaths(paths), ['apps/web/playwright.config.ts']);
  assert.deepEqual(pressayTestFilePaths(paths), [
    'apps/web/tests/routes.test.ts',
    'packages/contracts/tests/projection.test.ts',
  ]);
});
