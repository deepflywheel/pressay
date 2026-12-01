import assert from 'node:assert/strict';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'vitest';
import { cleanBuild, emptyBuildOutputs } from './clean-build.mjs';

function fixture() {
  const repositoryRoot = realpathSync(mkdtempSync(path.join(tmpdir(), 'pressay-clean-build-')));
  const implementationRoot = path.join(repositoryRoot);
  const project = (relative, manifest) => {
    const root = path.join(implementationRoot, relative);
    mkdirSync(root, { recursive: true });
    return { name: manifest.name, path: root, manifest };
  };
  return {
    repositoryRoot,
    implementationRoot,
    project,
    cleanup: () => rmSync(repositoryRoot, { recursive: true, force: true }),
  };
}

test('构建前清空闭包内每个可构建包的 dist：旧分支留下的模块不能随 release 上线', () => {
  const { repositoryRoot, implementationRoot, project, cleanup } = fixture();
  try {
    const server = project('apps/server', { name: '@pressay/server', scripts: { build: 'tsc' } });
    const dist = path.join(repositoryRoot, 'artifacts/server/build/dist');
    mkdirSync(path.join(dist, 'data-access'), { recursive: true });
    writeFileSync(path.join(dist, 'data-access/credit.repository.js'), 'stale');
    const unbuilt = project('packages/fixtures', { name: '@pressay/fixtures' });
    mkdirSync(path.join(unbuilt.path, 'dist'));
    writeFileSync(path.join(unbuilt.path, 'dist/keep.js'), 'keep');
    const fresh = project('packages/fresh', { name: '@pressay/fresh', scripts: { build: 'tsc' } });

    const emptied = emptyBuildOutputs([server, unbuilt, fresh], {
      repositoryRoot,
      implementationRoot,
    });

    assert.deepEqual(emptied, [dist]);
    assert.equal(existsSync(dist), false);
    assert.equal(
      existsSync(path.join(unbuilt.path, 'dist/keep.js')),
      true,
      '没有 build 脚本的包不由构建产出 dist',
    );
  } finally {
    cleanup();
  }
});

test('发布前清空官网外置构建产物并保留浏览器证据', () => {
  const { repositoryRoot, implementationRoot, project, cleanup } = fixture();
  try {
    const web = project('apps/web', { name: '@pressay/web', scripts: { build: 'astro build' } });
    const artifacts = path.join(repositoryRoot, 'artifacts/web');
    const dist = path.join(artifacts, 'build/dist');
    const evidence = path.join(artifacts, 'verify/test-results');
    mkdirSync(dist, { recursive: true });
    mkdirSync(evidence, { recursive: true });

    assert.deepEqual(emptyBuildOutputs([web], { repositoryRoot, implementationRoot }), [dist]);
    assert.equal(existsSync(dist), false);
    assert.equal(existsSync(evidence), true);
  } finally {
    cleanup();
  }
});

test('原地输出不再接受历史 dist 转接，拒绝后保留链接与目标内容', () => {
  const { repositoryRoot, implementationRoot, project, cleanup } = fixture();
  try {
    const shared = project('packages/contracts', {
      name: '@pressay/contracts',
      scripts: { build: 'tsc' },
    });
    mkdirSync(path.join(shared.path, 'node_modules'));
    const target = path.join(repositoryRoot, 'artifacts/shared/packages/contracts/build');
    mkdirSync(path.join(target, 'cjs'), { recursive: true });
    writeFileSync(path.join(target, 'cjs/removed-module.js'), 'stale');
    symlinkSync(
      path.relative(target, path.join(shared.path, 'node_modules')),
      path.join(target, 'node_modules'),
    );
    symlinkSync(path.relative(shared.path, target), path.join(shared.path, 'dist'));

    assert.throws(
      () => emptyBuildOutputs([shared], { repositoryRoot, implementationRoot }),
      /dist 不允许符号链接/u,
    );

    assert.equal(lstatSync(path.join(shared.path, 'dist')).isSymbolicLink(), true);
    assert.equal(readFileSync(path.join(target, 'cjs/removed-module.js'), 'utf8'), 'stale');
    assert.equal(lstatSync(path.join(target, 'node_modules')).isSymbolicLink(), true);
  } finally {
    cleanup();
  }
});

test('发布清理共享包的外置编译结果与入口链接，保留同级状态', () => {
  const { repositoryRoot, implementationRoot, project, cleanup } = fixture();
  try {
    const outputDirectory = '../../artifacts/shared/packages/contracts';
    const shared = project('packages/contracts', {
      name: '@pressay/contracts',
      scripts: { build: 'tsc' },
      dfLibraryBuild: { outputDirectory, outputs: ['dist'] },
    });
    const directory = path.resolve(shared.path, outputDirectory);
    const dist = path.join(directory, 'dist');
    mkdirSync(dist, { recursive: true });
    writeFileSync(path.join(dist, 'stale.js'), 'stale');
    writeFileSync(path.join(directory, 'package.json'), '{"type":"module"}');
    const link = path.join(shared.path, 'dist');
    symlinkSync(
      process.platform === 'win32' ? dist : path.relative(shared.path, dist),
      link,
      process.platform === 'win32' ? 'junction' : 'dir',
    );

    assert.deepEqual(emptyBuildOutputs([shared], { repositoryRoot, implementationRoot }), [dist]);
    assert.equal(lstatSync(link, { throwIfNoEntry: false }), undefined);
    assert.equal(existsSync(dist), false);
    assert.equal(existsSync(path.join(directory, 'package.json')), true);
  } finally {
    cleanup();
  }
});

test('dist 软链指向登记位置以外时拒绝清理，不跟随链接删除任意目录', () => {
  const { repositoryRoot, implementationRoot, project, cleanup } = fixture();
  try {
    const shared = project('packages/contracts', {
      name: '@pressay/contracts',
      scripts: { build: 'tsc' },
    });
    const elsewhere = path.join(repositoryRoot, 'elsewhere');
    mkdirSync(elsewhere);
    writeFileSync(path.join(elsewhere, 'precious.txt'), 'keep');
    symlinkSync(path.relative(shared.path, elsewhere), path.join(shared.path, 'dist'));

    assert.throws(
      () => emptyBuildOutputs([shared], { repositoryRoot, implementationRoot }),
      /dist 不允许符号链接/u,
    );
    assert.equal(existsSync(path.join(elsewhere, 'precious.txt')), true);
  } finally {
    cleanup();
  }
});

test('先按同一组 filter 解析闭包并清空，再按同一组 filter 构建', () => {
  const calls = [];
  cleanBuild(['@pressay/server...', '@pressay/web...'], {
    listProjects: (filters) => {
      calls.push(['list', filters]);
      return [];
    },
    empty: (projects) => {
      calls.push(['empty', projects]);
      return [];
    },
    build: (filters) => {
      calls.push(['build', filters]);
    },
  });
  assert.deepEqual(calls, [
    ['list', ['@pressay/server...', '@pressay/web...']],
    ['empty', []],
    ['build', ['@pressay/server...', '@pressay/web...']],
  ]);
  assert.throws(() => cleanBuild([]), /至少需要一个 pnpm filter/u);
});

test('公司共享包不进入产品清理闭包，拒绝跨 owner 且保留其原地输出', () => {
  const { repositoryRoot, implementationRoot, project, cleanup } = fixture();
  try {
    project('packages/contracts', { name: '@pressay/contracts' });
    const external = path.join(repositoryRoot, 'packages/example/code');
    mkdirSync(path.join(external, 'dist'), { recursive: true });
    writeFileSync(path.join(external, 'dist/keep.js'), 'immutable consumer boundary');
    const shared = {
      name: '@deepflywheel/example',
      path: external,
      manifest: { scripts: { build: 'tsc' } },
    };
    assert.throws(
      () => emptyBuildOutputs([shared], { repositoryRoot, implementationRoot }),
      /所属 workspace 之外/u,
    );
    assert.equal(
      readFileSync(path.join(external, 'dist/keep.js'), 'utf8'),
      'immutable consumer boundary',
    );
  } finally {
    cleanup();
  }
});
