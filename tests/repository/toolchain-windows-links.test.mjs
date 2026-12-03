import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  dependencyBridgeResolves,
  linkDependencyDirectory,
} from '../../scripts/toolchain/scripts/artifact-layout-links.mjs';
import { compactPath } from '../../scripts/toolchain/scripts/spawn-command.mjs';

test('compactPath drops repeated Windows Path entries but keeps their order', () => {
  const env = {
    Path: 'D:\\repo\\node_modules\\.bin;C:\\Windows;d:\\repo\\node_modules\\.bin\\;C:\\node',
    PATH: 'C:\\windows;C:\\extra',
    HOME: 'x',
  };
  assert.deepEqual(compactPath(env, 'win32'), {
    HOME: 'x',
    Path: 'D:\\repo\\node_modules\\.bin;C:\\Windows;C:\\node;C:\\extra',
  });
  assert.equal(compactPath(env, 'linux'), env);
  assert.deepEqual(compactPath({ HOME: 'x' }, 'win32'), { HOME: 'x' });
});

test('dependency bridges reach pnpm relative links from a deeper directory', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'df-links-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  // pnpm layout: packages/a/node_modules/zod -> ../../../node_modules/.pnpm/zod/node_modules/zod
  const store = path.join(root, 'node_modules/.pnpm/zod/node_modules/zod');
  fs.mkdirSync(store, { recursive: true });
  fs.writeFileSync(path.join(store, 'package.json'), '{}');
  const dependencies = path.join(root, 'packages/a/node_modules');
  fs.mkdirSync(path.join(dependencies, '@scope'), { recursive: true });
  const relativeType = process.platform === 'win32' ? 'dir' : undefined;
  try {
    fs.symlinkSync(
      path.relative(dependencies, store),
      path.join(dependencies, 'zod'),
      relativeType,
    );
    fs.symlinkSync(
      path.relative(path.join(dependencies, '@scope'), path.join(root, 'packages/b')),
      path.join(dependencies, '@scope/b'),
      relativeType,
    );
  } catch (error) {
    if (error.code === 'EPERM') return t.skip('symbolic links are not permitted here');
    throw error;
  }
  fs.mkdirSync(path.join(root, 'packages/b'));

  // The artifact directory sits one level deeper than the package, as artifacts/shared/packages/a does.
  const bridge = path.join(root, 'artifacts/shared/packages/a/node_modules');
  fs.mkdirSync(path.dirname(bridge), { recursive: true });
  linkDependencyDirectory(bridge, dependencies);
  assert.ok(fs.existsSync(path.join(bridge, 'zod/package.json')));
  assert.equal(
    fs.realpathSync.native(path.join(bridge, '@scope/b')),
    fs.realpathSync.native(path.join(root, 'packages/b')),
  );
  assert.equal(dependencyBridgeResolves(bridge, dependencies), true);

  if (process.platform === 'win32') {
    // A junction resolves the relative links against its own location and misses them.
    const junction = path.join(root, 'artifacts/shared/packages/a/junction');
    fs.symlinkSync(dependencies, junction, 'junction');
    assert.equal(dependencyBridgeResolves(junction, dependencies), false);
  }
});
