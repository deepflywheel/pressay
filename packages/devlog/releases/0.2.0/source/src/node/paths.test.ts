import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { resolveDevlogPath, resolveNodeDevlogDir } from './paths.js';

function repositoryFixture(t: TestContext): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'devlog-paths-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, '_impl'), { recursive: true });
  fs.writeFileSync(path.join(root, '_impl', 'pnpm-workspace.yaml'), 'packages: []\n');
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
  const start = productFixture(root, '_impl/products/arbitrary-folder', 'example-product');
  assert.deepEqual(resolveDevlogPath({ startDir: start }), {
    dir: path.join(root, '_artifacts', 'example-product', 'devlogs'),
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
    path.join(root, '_artifacts', 'sample-product', 'devlogs')
  );
});

test('shared packages use the explicit shared fallback', (t) => {
  const root = repositoryFixture(t);
  const start = path.join(root, '_impl', 'packages', 'devlog-node');
  fs.mkdirSync(start, { recursive: true });
  assert.equal(
    resolveNodeDevlogDir(undefined, start),
    path.join(root, '_artifacts', 'shared', 'devlogs')
  );
});

test('explicit directories override marker resolution', (t) => {
  const root = repositoryFixture(t);
  const start = productFixture(root, '_impl/products/sample-product', 'sample-product');
  assert.equal(
    resolveNodeDevlogDir('../explicit-devlogs', start),
    path.resolve(start, '../explicit-devlogs')
  );
});

test('invalid and escaping markers fail closed to shared artifacts', (t) => {
  for (const productId of ['../other-product', 'SampleProduct', 'sample-product/other', '']) {
    const root = repositoryFixture(t);
    const start = productFixture(root, '_impl/products/sample-product', productId);
    assert.equal(
      resolveNodeDevlogDir(undefined, start),
      path.join(root, '_artifacts', 'shared', 'devlogs'),
      productId
    );
  }
});
