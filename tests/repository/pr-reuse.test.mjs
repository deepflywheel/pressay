import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import test from 'node:test';

function fixture(t) {
  const directory = mkdtempSync(join(tmpdir(), 'pressay-pr-receipts-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const cwd = join(directory, 'code');
  const docs = join(directory, 'specs');
  mkdirSync(join(docs, 'api'), { recursive: true });
  const file = join(docs, 'api', 'sample.md');
  writeFileSync(file, 'private test document');
  for (const name of ['scripts/verification/pr/reuse.mjs', 'scripts/runtime/private-inputs.mjs']) {
    const target = join(cwd, name);
    mkdirSync(dirname(target), { recursive: true });
    copyFileSync(new URL('../../' + name, import.meta.url), target);
  }
  writeFileSync(join(cwd, '.gitignore'), 'artifacts/\nnode_modules/\n');
  const modules = join(cwd, 'node_modules/.modules.yaml');
  for (const tool of ['prettier', 'vitest']) {
    mkdirSync(join(cwd, 'node_modules', tool), { recursive: true });
    mkdirSync(join(cwd, 'node_modules/.bin'), { recursive: true });
    writeFileSync(join(cwd, 'node_modules', tool, 'package.json'), '{"version":"1.0.0"}');
    writeFileSync(
      join(cwd, 'node_modules/.bin', tool + (process.platform === 'win32' ? '.cmd' : '')),
      'runner',
    );
  }
  writeFileSync(modules, 'packageManager: pnpm@10.0.0');
  const built = join(cwd, 'artifacts/shared/packages/contracts/dist/index.js');
  mkdirSync(dirname(built), { recursive: true });
  writeFileSync(built, 'exports.version=1;');
  const parser = join(cwd, 'scripts/toolchain/scripts/contracts/grammar.mjs');
  mkdirSync(dirname(parser), { recursive: true });
  writeFileSync(parser, 'export const version = 1;');
  const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
  function commit() {
    git('add', '.');
    git('-c', 'user.name=CI', '-c', 'user.email=ci@example.invalid', 'commit', '-qm', 'fixture');
    return git('rev-parse', 'HEAD');
  }
  git('init', '-q');
  const environment = {
    PATH: ['./node_modules/.bin', process.env.PATH].join(delimiter),
    DF_PR_HEAD: commit(),
    DF_PRESSAY_PRIVATE_ROOT: directory,
    DF_PRESSAY_PRIVATE_PATHS: JSON.stringify({ contracts: 'specs' }),
  };
  const command = {
    gateId: 'test:product',
    rawCommand: {
      command: 'pnpm',
      args: [
        '--dir',
        '.',
        'exec',
        'vitest',
        'run',
        '--config',
        'config/vitest.product.config.mjs',
        '--reporter=dot',
      ],
    },
  };
  function run({ env = {}, step = command, beforeReturn = '', daily = false } = {}) {
    const log = execFileSync(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `
      import { withReceipt } from './scripts/verification/pr/reuse.mjs';
      import { writeFileSync } from 'node:fs';
      const result = withReceipt(${JSON.stringify(step)}, () => {
        ${beforeReturn}
        return {status:'passed',exitCode:0};
      }, ${JSON.stringify(daily ? { dailyHead: environment.DF_PR_HEAD } : {})});
      console.log(result.reused ? 'hit' : 'miss');
    `,
      ],
      {
        cwd,
        encoding: 'utf8',
        env: { ...environment, ...(daily ? { DF_PR_HEAD: undefined } : {}), ...env },
      },
    );
    assert.ok(!log.includes(directory) && !log.includes('private test document'));
    return log.trim().split('\n').at(-1);
  }
  return { cwd, docs, file, parser, built, modules, command, environment, commit, run };
}

test('契约同路径改写、增删或更名使已通过的产品测试失效，回执不含正文和路径', (t) => {
  const { cwd, docs, file, run } = fixture(t);
  assert.equal(run(), 'miss');
  assert.equal(run(), 'hit');
  const receipt = readFileSync(
    join(cwd, 'artifacts/commands/verify/pr-passes/test-product.json'),
    'utf8',
  );
  assert.ok(
    !receipt.includes(docs) &&
      !receipt.includes('sample.md') &&
      !receipt.includes('private test document'),
  );
  writeFileSync(file, 'private test documenT');
  assert.equal(run(), 'miss');
  const added = join(docs, 'api', 'added.md');
  writeFileSync(added, 'private test document');
  assert.equal(run(), 'miss');
  rmSync(file);
  assert.equal(run(), 'miss');
  assert.equal(run(), 'hit');
});

test('未提供私有目录的独立检出可单独复用，缺失、异常映射和链接都不得写入或复用回执', (t) => {
  const { docs, file, run } = fixture(t);
  const standalone = {
    env: { DF_PRESSAY_PRIVATE_ROOT: undefined, DF_PRESSAY_PRIVATE_PATHS: undefined },
  };
  assert.equal(run(standalone), 'miss');
  assert.equal(run(standalone), 'hit');
  assert.equal(run(), 'miss');
  for (const paths of ['invalid', '{"contracts":"../outside"}', '{"contracts":"absent"}']) {
    for (let attempt = 0; attempt < 2; attempt++)
      assert.equal(run({ env: { DF_PRESSAY_PRIVATE_PATHS: paths } }), 'miss');
  }
  symlinkSync(dirname(file), join(docs, 'alias'), 'junction');
  assert.equal(run(), 'miss');
  assert.equal(run(), 'miss');
});

test('检查过程中契约发生变化不写回执，语法解析器改动后也须实跑', (t) => {
  const { file, run, parser, commit, environment } = fixture(t);
  assert.equal(run({ beforeReturn: `writeFileSync(${JSON.stringify(file)},'edited');` }), 'miss');
  assert.equal(run(), 'miss');
  assert.equal(run(), 'hit');
  writeFileSync(parser, 'export const version = 2;');
  assert.equal(run(), 'miss');
  environment.DF_PR_HEAD = commit();
  assert.equal(run(), 'miss');
  assert.equal(run(), 'hit');
});

test('完整 PR 和普通验证双向复用同一项纯检查，子集、不同命令和新工具链不共用', (t) => {
  const { cwd, run, command, built, modules } = fixture(t);
  const pr = {
    DF_PR_MANAGED_GROUP: '1',
    DF_PRESSAY_DEPENDENCIES_PREPARED: '1',
    DF_PRESSAY_DESKTOP_COLLECTION_PREPARED: '1',
    PNPM_SCRIPT_SRC_DIR: dirname(cwd),
    PWD: dirname(cwd),
    PATH: process.env.PATH,
    npm_lifecycle_event: 'repo:verify:pr',
  };
  const daily = {
    daily: true,
    env: {
      npm_lifecycle_event: 'pressay:verify',
      PNPM_SCRIPT_SRC_DIR: cwd,
      PWD: cwd,
      PATH: [
        './node_modules/.bin',
        join(cwd, 'node_modules/.bin'),
        join(cwd, 'absent/.bin'),
        process.env.PATH,
      ].join(delimiter),
    },
  };
  assert.equal(run({ env: pr }), 'miss');
  assert.equal(run(daily), 'hit');
  const format = {
    gateId: 'format:check',
    rawCommand: { command: 'pnpm', args: ['--dir', '.', 'run', 'format:check', 'web'] },
  };
  assert.equal(run({ ...daily, step: format }), 'miss');
  assert.equal(run({ env: pr, step: format }), 'hit');
  const scoped = structuredClone(command);
  scoped.rawCommand.args.push('tests/server/contract-fields.test.ts');
  assert.equal(run({ step: scoped }), 'miss');
  const redirected = { ...command, environment: { DF_PRESSAY_PRIVATE_ROOT: cwd } };
  assert.equal(run({ step: redirected }), 'miss');
  assert.equal(run({ step: redirected }), 'miss');
  assert.equal(
    run({
      daily: true,
      env: { PATH: [join(cwd, 'extra-tools'), process.env.PATH].join(delimiter) },
    }),
    'miss',
  );
  assert.equal(run({ daily: true, env: { NODE_OPTIONS: '--no-warnings' } }), 'miss');
  assert.equal(run({ daily: true, env: { DF_PRESSAY_PR_FRESH: '1' } }), 'miss');
  assert.equal(run({ daily: true, env: { DF_PRESSAY_RELEASE_FRESH: '1' } }), 'miss');
  writeFileSync(built, 'exports.version=2;');
  assert.equal(run(daily), 'miss');
  writeFileSync(join(cwd, 'node_modules/vitest/package.json'), '{"version":"2.0.0"}');
  assert.equal(run(daily), 'miss');
  writeFileSync(modules, 'packageManager: pnpm@11.0.0');
  assert.equal(run(daily), 'miss');
  assert.equal(run({ env: pr }), 'hit');
});

test('初次安装未完成、缺 Git 元数据或检查不通过时始终执行检查，构建和宿主结果不复用', (t) => {
  const { cwd, modules, run } = fixture(t);
  for (const gateId of [
    'app-deps-build',
    'product-test-deps',
    'web-e2e',
    'test:release',
    'default',
    'mobile:lint',
  ]) {
    for (let i = 0; i < 2; i++) assert.equal(run({ step: { gateId }, daily: true }), 'miss');
  }
  const failure = { daily: true, beforeReturn: "return {status:'failed',exitCode:1};" };
  assert.equal(run(failure), 'miss');
  assert.equal(run({ daily: true }), 'miss');
  assert.equal(run({ daily: true }), 'hit');
  rmSync(modules);
  assert.equal(run({ daily: true }), 'miss');
  assert.equal(run({ daily: true }), 'miss');
  writeFileSync(modules, 'packageManager: pnpm@10.0.0');
  assert.equal(run({ daily: true }), 'hit');
  rmSync(join(cwd, '.git'), { recursive: true, force: true });
  assert.equal(run({ daily: true }), 'miss');
  assert.equal(run(), 'miss');
});
