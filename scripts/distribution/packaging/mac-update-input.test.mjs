import { test } from 'vitest';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { stageFrozenMacUpdateInput } from '../../../apps/desktop/scripts/mac-package/mac-update-input.mjs';

test('冻结更新输入只复制清单文件，原件保持不变且越界链接不能进入客机', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'df-frozen-mac-'));
  try {
    const input = path.join(root, 'input'),
      staged = path.join(root, 'staged');
    fs.mkdirSync(input);
    fs.writeFileSync(path.join(input, 'old.zip'), 'previous published package');
    fs.writeFileSync(path.join(input, 'new.zip'), 'actual release candidate');
    fs.writeFileSync(path.join(input, 'adjacent.txt'), 'unrelated artifact');
    const manifest = { artifacts: [{ zip: { path: 'old.zip' } }, { zip: { path: 'new.zip' } }] };
    fs.writeFileSync(path.join(input, 'build-manifest.json'), JSON.stringify(manifest));
    stageFrozenMacUpdateInput(input, staged);
    assert.deepEqual(fs.readdirSync(staged).sort(), ['build-manifest.json', 'new.zip', 'old.zip']);
    fs.rmSync(staged, { recursive: true });
    assert.equal(fs.readFileSync(path.join(input, 'new.zip'), 'utf8'), 'actual release candidate');
    fs.writeFileSync(path.join(root, 'outside.zip'), 'outside');
    fs.rmSync(path.join(input, 'new.zip'));
    fs.symlinkSync(path.join(root, 'outside.zip'), path.join(input, 'new.zip'));
    assert.throws(() => stageFrozenMacUpdateInput(input, staged), /越界/u);
    assert.equal(fs.existsSync(staged), false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
