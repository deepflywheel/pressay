import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { gitFiles } from '../../scripts/verification/preflight/run.mjs';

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
