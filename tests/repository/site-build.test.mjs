import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import test from 'node:test';
import { siteBuild } from '../../scripts/verification/site-build.mjs';

test('同轮站点构建只复用完好产物，跨轮、文件损坏、源码变化和独立命令都重建', (t) => {
  const cwd = mkdtempSync(join(tmpdir(), 'site-build-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', args, { cwd, stdio: 'pipe' });
  git('init', '-q');
  writeFileSync(join(cwd, '.gitignore'), 'artifacts/\n');
  git('add', '.');
  git('-c', 'user.name=test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'fixture');
  const dir = join(cwd, 'artifacts/web/build/dist');
  let calls = 0;
  const build = () => {
    calls++;
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'index.html'), 'ok');
  };
  const run = (id) => siteBuild('web', id, build, cwd);
  run('a');
  run('a');
  assert.equal(calls, 1);
  run('b');
  assert.equal(calls, 2);
  writeFileSync(join(dir, 'index.html'), 'bad');
  run('b');
  assert.equal(calls, 3);
  writeFileSync(join(cwd, 'new.ts'), 'change');
  run('b');
  assert.equal(calls, 4);
  run();
  assert.equal(calls, 5);
  assert.throws(
    () =>
      siteBuild(
        'docs',
        'c',
        () => {
          throw new Error('build failed');
        },
        cwd,
      ),
    /build failed/u,
  );
});
