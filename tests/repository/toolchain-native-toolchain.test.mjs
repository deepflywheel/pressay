import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import assert from 'node:assert/strict';
import test from 'node:test';
import { rememberToolchain } from '../../scripts/toolchain/scripts/native-toolchain.mjs';

test('工具探针仅在文件身份与选择环境不变时复用，改工具或切换 SDK 后重新探测', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'df-toolchain-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const file = path.join(root, 'compiler'),
    record = path.join(root, 'record.json');
  fs.writeFileSync(file, 'one');
  let calls = 0;
  const probe = () => ({ version: ++calls });
  assert.equal(rememberToolchain(record, [file], probe, { sdk: 'one' }).version, 1);
  assert.equal(rememberToolchain(record, [file], probe, { sdk: 'one' }).version, 1);
  const stamp = fs.statSync(file);
  fs.writeFileSync(file, 'two');
  fs.utimesSync(file, stamp.atime, stamp.mtime);
  assert.equal(rememberToolchain(record, [file], probe, { sdk: 'one' }).version, 2);
  assert.equal(rememberToolchain(record, [file], probe, { sdk: 'two' }).version, 3);
  assert.throws(() => rememberToolchain(record, [path.join(root, 'missing')], probe), /ENOENT/u);
});
