import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { rehearse } from '../../scripts/verification/pr/rehearse.mjs';

test('在临时对象库组合补丁，拦截冲突、空白错误与落后基线，不改变当前检出', (t) => {
  const cwd = mkdtempSync(path.join(tmpdir(), 'pressay-rehearsal-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const git = (...args) =>
    execFileSync('git', args, { cwd, encoding: 'utf8', stdio: 'pipe' }).trim();
  git('init', '-b', 'main');
  git('config', 'user.name', 'Test');
  git('config', 'user.email', 'test@example.invalid');
  git('config', 'commit.gpgsign', 'false');
  const add = (file, value) => {
    writeFileSync(path.join(cwd, file), value + '\n');
    git('add', file);
    git('commit', '-m', file);
    return git('rev-parse', 'HEAD');
  };
  const base = add('common', 'base');
  git('remote', 'add', 'origin', cwd);
  git('fetch', 'origin', 'main');
  const candidate = (file, value) => {
    git('switch', '--detach', base);
    return add(file, value);
  };
  const one = candidate('common', 'one');
  const two = candidate('other', 'two');
  const conflict = candidate('common', 'three');
  const bad = candidate('other', 'four ');
  const state = () => [
    git('show-ref'),
    git('rev-parse', 'HEAD'),
    git('status', '--porcelain'),
    git('count-objects'),
  ];
  const before = state();
  const result = rehearse([one, two], cwd);
  assert.equal(result.base, base);
  assert.deepEqual(
    result.steps.map((step) => step.head),
    [one, two],
  );
  assert.ok(result.steps.every((step) => step.includesBase));
  assert.throws(() => rehearse([one, conflict], cwd), /position 2/);
  assert.throws(() => rehearse([bad], cwd), /position 1/);
  assert.deepEqual(state(), before);
  git('update-ref', 'refs/heads/main', one);
  assert.throws(() => rehearse([two], cwd), /Fetch origin/);
  git('fetch', 'origin', 'main');
  assert.equal(rehearse([two], cwd).steps[0].includesBase, false);
});
