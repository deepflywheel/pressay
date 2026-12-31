import assert from 'node:assert/strict';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { withLibraries } from '../../scripts/development/cache/test-libraries.mjs';
import {
  baseIdentity,
  imageIdentity,
  recordBase,
  transfer,
} from '../../scripts/development/cache/guest-seed.mjs';

function fixture(t) {
  const root = fs.mkdtempSync(path.join(tmpdir(), 'ci-dependencies-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

test('Only identical, complete native link inputs can be imported into another checkout', (t) => {
  const root = fixture(t);
  const cache = path.join(root, 'cache');
  let builds = 0;
  const run = (checkout, abi) => {
    const file = path.join(root, checkout, 'lib.a');
    const include = path.join(root, checkout, 'include');
    withLibraries(
      { name: 'rime', abi },
      [file, include],
      () => {
        builds++;
        fs.mkdirSync(include, { recursive: true });
        fs.writeFileSync(path.join(include, 'header.h'), abi);
        fs.writeFileSync(file, abi);
      },
      cache,
    );
    assert.equal(fs.readFileSync(file, 'utf8'), abi);
    assert.equal(fs.readFileSync(path.join(include, 'header.h'), 'utf8'), abi);
  };
  run('one', 'arm64');
  fs.writeFileSync(path.join(root, 'one/lib.a'), 'changed locally');
  run('two', 'arm64');
  assert.equal(builds, 1);
  const snapshot = path.join(cache, fs.readdirSync(cache)[0], 'files');
  fs.writeFileSync(path.join(snapshot, '0'), 'damaged');
  run('three', 'arm64');
  assert.equal(builds, 2);
  run('four', 'x64');
  assert.equal(builds, 3);
  assert.throws(
    () =>
      withLibraries(
        { name: 'bad' },
        [],
        () => {
          throw Error('compile failed');
        },
        cache,
      ),
    /compile failed/u,
  );
  assert.equal(fs.readdirSync(cache).length, 2);
});

test(
  'Only stopped seed copies are shared, local base drift invalidates identity and modified disks are refused',
  { skip: process.platform !== 'darwin' },
  (t) => {
    const root = fixture(t);
    const key = 'a'.repeat(64),
      name = 'df-macos-e2e-cache-' + key.slice(0, 40);
    const cache = path.join(root, 'cache');
    const image = (directory) => {
      fs.mkdirSync(directory, { recursive: true });
      for (const file of ['config.json', 'disk.img', 'nvram.bin'])
        fs.writeFileSync(path.join(directory, file), file);
      return directory;
    };
    const base = image(path.join(root, 'base'));
    const origin = imageIdentity(base);
    const checkout = (n) => {
      const home = path.join(root, n);
      const local = image(path.join(home, 'vms/df-macos-e2e-base'));
      recordBase(home, base, origin);
      assert.equal(baseIdentity(home), origin);
      return { home, local, proof: path.join(home, 'proof') };
    };
    const a = checkout('a'),
      b = checkout('b'),
      c = checkout('c');
    image(path.join(a.home, 'vms', name));
    fs.writeFileSync(a.proof, `full_hash=${key}\ncache_vm=${name}\n`);
    transfer('publish', a.home, key, a.proof, cache);
    transfer('restore', b.home, key, b.proof, cache);
    assert.equal(fs.readFileSync(b.proof, 'utf8'), fs.readFileSync(a.proof, 'utf8'));
    fs.writeFileSync(path.join(b.local, 'disk.img'), 'mutated');
    assert.notEqual(baseIdentity(b.home), origin);
    fs.writeFileSync(path.join(cache, key, 'disk.img'), 'corrupt!');
    assert.throws(() => transfer('restore', c.home, key, c.proof, cache), /Invalid shared seed/u);
    assert.equal(fs.existsSync(c.proof), false);
  },
);
