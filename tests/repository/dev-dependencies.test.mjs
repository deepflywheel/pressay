import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  assertDevDependencies,
  dependencyDrift,
  ensureDevDependencies,
  isDevLaunch,
} from '../../scripts/development/dev-dependencies.mjs';

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pressay-dev-deps-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const write = (name, value) => {
    const file = path.join(root, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value));
  };
  const archive = 'packages/speech/releases/0.8.0/package.tgz';
  const specifier = 'file:../../' + archive;
  const lock = JSON.stringify({
    importers: {
      '.': {},
      'apps/desktop': { dependencies: { speech: { specifier, version: 'file:' + archive } } },
    },
  });
  write('package.json', { private: true });
  write('apps/desktop/package.json', { dependencies: { speech: specifier } });
  write(archive, '');
  write('pnpm-lock.yaml', lock);
  const install = (version = '0.8.0') => {
    write('node_modules/.pnpm/lock.yaml', lock);
    write('apps/desktop/node_modules/speech/package.json', { name: 'speech', version });
    return { status: 0 };
  };
  return { root, write, install, lock };
}

test('gate application launches only', () => {
  for (const command of [
    'dev',
    'dev:stream',
    'dev:desktop',
    'dev:server',
    'dev:web',
    'dev:admin',
    'dev:mobile',
    'dev:mobile:ios',
    'dev:mobile:android',
    'dev:infra',
  ]) {
    assert.equal(isDevLaunch(command), true, command);
  }
  for (const command of [
    'dev:doctor',
    'dev:stop',
    'devlog:report',
    'test:product',
    'build:packages',
  ]) {
    assert.equal(isDevLaunch(command), false, command);
  }
});

test('bootstrap, repair changed lock and stale consumer, skip repeated installs', (t) => {
  const { root, install, write, lock } = fixture(t);
  let installs = 0;
  const sync = () =>
    ensureDevDependencies(root, (command, args, options) => {
      assert.equal(command, 'pnpm');
      assert.deepEqual(args, ['install', '--frozen-lockfile', '--optimistic-repeat-install=false']);
      assert.equal(options.cwd, root);
      installs++;
      return install();
    });
  sync();
  sync();
  assert.equal(installs, 1);
  write('node_modules/.pnpm/lock.yaml', 'stale');
  sync();
  assert.equal(installs, 2);
  install('0.7.0');
  assert.match(dependencyDrift(root), /desktop.*speech/);
  sync();
  assert.equal(installs, 3);
  assert.equal(fs.readFileSync(path.join(root, 'pnpm-lock.yaml'), 'utf8'), lock);
});

test('stop on failed installation, unresolved drift or a manifest outside the lock', (t) => {
  const { root, install, write } = fixture(t);
  install('0.7.0');
  assert.throws(() => ensureDevDependencies(root, () => ({ status: 1 })), /sync failed/);
  assert.throws(() => ensureDevDependencies(root, () => ({ status: 0 })), /still out of sync/);
  install();
  write('apps/desktop/package.json', { dependencies: { speech: '1.0.0' } });
  assert.throws(() => ensureDevDependencies(root, () => install()), /desktop.*speech/);
});

test('matrix child rejects drift without running install hooks', (t) => {
  const { root, install } = fixture(t);
  install();
  assertDevDependencies(root);
  install('0.7.0');
  assert.throws(() => assertDevDependencies(root), /desktop.*speech/);
  assert.match(dependencyDrift(root), /desktop.*speech/);
});
