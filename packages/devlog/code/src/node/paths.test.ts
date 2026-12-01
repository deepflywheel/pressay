import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { resolveDevlogPath, resolveNodeDevlogDir } from './paths.js';

function repositoryFixture(t: TestContext): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'devlog-paths-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, '.git'));
  return root;
}

function productFixture(root: string, relative: string, id: string): string {
  const productRoot = path.join(root, relative);
  const start = path.join(productRoot, 'apps', 'server');
  fs.mkdirSync(start, { recursive: true });
  fs.writeFileSync(path.join(productRoot, '.product-root'), `${id}\n`);
  return start;
}

test('uses marker content, not the directory name, as the product id', (t) => {
  const root = repositoryFixture(t);
  const start = productFixture(root, 'products/arbitrary-folder/code', 'example-product');
  assert.deepEqual(resolveDevlogPath({ startDir: start }), {
    dir: path.join(root, 'products', 'example-product', 'artifacts', 'devlogs'),
    productId: 'example-product',
    repositoryRoot: root,
    source: 'product',
  });
});

test('resolves a marker in a self-owned product-first layout', (t) => {
  const root = repositoryFixture(t);
  const start = productFixture(root, 'products/sample-product/code', 'sample-product');
  assert.equal(
    resolveNodeDevlogDir(undefined, start),
    path.join(root, 'products', 'sample-product', 'artifacts', 'devlogs'),
  );
});

test('shared packages use the explicit shared fallback', (t) => {
  const root = repositoryFixture(t);
  const start = path.join(root, 'packages', 'devlog', 'code');
  fs.mkdirSync(start, { recursive: true });
  assert.equal(
    resolveNodeDevlogDir(undefined, start),
    path.join(root, 'packages', 'devlog', 'artifacts', 'devlogs'),
  );
});

test('explicit directories override marker resolution', (t) => {
  const root = repositoryFixture(t);
  const start = productFixture(root, 'products/sample-product/code', 'sample-product');
  assert.equal(
    resolveNodeDevlogDir('../explicit-devlogs', start),
    path.resolve(start, '../explicit-devlogs'),
  );
});

test('invalid and escaping markers fail closed to shared artifacts', (t) => {
  for (const productId of ['../other-product', 'SampleProduct', 'sample-product/other', '']) {
    const root = repositoryFixture(t);
    const start = productFixture(root, 'products/sample-product/code', productId);
    assert.equal(
      resolveNodeDevlogDir(undefined, start),
      path.join(root, 'packages', 'devlog', 'artifacts', 'devlogs'),
      productId,
    );
  }
});

for (const gitMarker of ['file', 'absent']) {
  test(`resolves an isolated owner layout with ${gitMarker} Git metadata`, (t) => {
    const root = repositoryFixture(t);
    fs.rmSync(path.join(root, '.git'), { recursive: true });
    if (gitMarker === 'file')
      fs.writeFileSync(path.join(root, '.git'), 'gitdir: /unused/worktree\n');
    const start = productFixture(root, 'products/sample-product/code', 'sample-product');
    assert.equal(
      resolveNodeDevlogDir(undefined, start),
      path.join(root, 'products/sample-product/artifacts/devlogs'),
    );
    const library = path.join(root, 'packages/devlog/code');
    fs.mkdirSync(library, { recursive: true });
    assert.equal(
      resolveNodeDevlogDir(undefined, library),
      path.join(root, 'packages/devlog/artifacts/devlogs'),
    );
  });
}
