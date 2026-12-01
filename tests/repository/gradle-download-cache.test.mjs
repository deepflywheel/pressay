import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import { prepareGradleDownloadCaches } from '../../scripts/development/cache/gradle-download-cache.mjs';
import { codeRoot } from '../../scripts/runtime/local-environment.mjs';

function temporary(t) {
  const base = path.resolve(codeRoot, 'artifacts/commands/verify/tmp');
  fs.mkdirSync(base, { recursive: true });
  const root = fs.mkdtempSync(path.join(base, 'gradle-downloads-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}
function write(root, relative, content) {
  const file = path.join(root, relative);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
  return file;
}

test('仅共享两个下载子目录，不继承共享根的配置和凭据', (t) => {
  const root = temporary(t),
    shared = path.join(root, 'shared');
  write(shared, 'gradle.properties', 'secret=global');
  write(shared, 'init.d/global.gradle', 'global-config');
  const homes = ['first', 'second'].map((name) => path.join(root, name));
  for (const [i, home] of homes.entries()) {
    write(home, 'gradle.properties', `secret=private-${i}`);
    prepareGradleDownloadCaches(home, { DF_GRADLE_DOWNLOAD_CACHE_ROOT: shared });
    for (const relative of ['wrapper/dists', 'caches/modules-2'])
      assert.equal(
        fs.realpathSync(path.join(home, relative)),
        fs.realpathSync(path.join(shared, relative)),
      );
    assert.equal(
      fs.readFileSync(path.join(home, 'gradle.properties'), 'utf8'),
      `secret=private-${i}`,
    );
    assert.equal(fs.existsSync(path.join(home, 'init.d/global.gradle')), false);
    assert.ok(
      fs
        .readFileSync(path.join(home, 'init.d/df-download-cache-retention.gradle'), 'utf8')
        .includes('Cleanup.DISABLED'),
    );
    for (const name of ['daemon', 'workers', 'native'])
      assert.equal(fs.existsSync(path.join(home, name)), false);
  }
});
test('旧依赖只补入内容校验通过的文件，元数据、锁和配置保留在私有备份', (t) => {
  const root = temporary(t),
    home = path.join(root, 'private'),
    shared = path.join(root, 'shared');
  const content = Buffer.from('immutable-artifact'),
    digest = createHash('sha1').update(content).digest('hex');
  const relative = `files-2.1/test/item/1.0/${digest}/item.jar`;
  write(home, 'caches/modules-2/' + relative, content);
  write(home, 'caches/modules-2/metadata-2.999/index.bin', 'private-metadata');
  write(home, 'caches/modules-2/modules-2.lock', 'old-lock');
  const invalid = 'files-2.1/test/bad/1.0/' + '0'.repeat(40) + '/bad.jar';
  write(home, 'caches/modules-2/' + invalid, 'bad-content');
  prepareGradleDownloadCaches(home, { DF_GRADLE_DOWNLOAD_CACHE_ROOT: shared });
  assert.deepEqual(fs.readFileSync(path.join(shared, 'caches/modules-2', relative)), content);
  assert.equal(fs.existsSync(path.join(shared, 'caches/modules-2', invalid)), false);
  assert.equal(fs.existsSync(path.join(shared, 'caches/modules-2/metadata-2.999')), false);
  assert.equal(fs.existsSync(path.join(shared, 'caches/modules-2/modules-2.lock')), false);
  const backups = fs.readdirSync(path.join(home, '.df-previous-downloads'));
  assert.ok(
    backups.some((name) =>
      fs.existsSync(path.join(home, '.df-previous-downloads', name, 'metadata-2.999/index.bin')),
    ),
  );
});
test('只迁移已完成的 Wrapper 发行包，不复制下载锁或半成品', (t) => {
  const root = temporary(t),
    home = path.join(root, 'private'),
    shared = path.join(root, 'shared');
  write(home, 'wrapper/dists/gradle-test-bin/complete/gradle-test/bin/gradle', 'distribution');
  write(home, 'wrapper/dists/gradle-test-bin/complete/gradle-test-bin.zip.ok', '');
  write(home, 'wrapper/dists/gradle-test-bin/complete/gradle-test-bin.zip.lck', 'lock');
  write(home, 'wrapper/dists/gradle-other-bin/partial/gradle-other-bin.zip.part', 'partial');
  prepareGradleDownloadCaches(home, { DF_GRADLE_DOWNLOAD_CACHE_ROOT: shared });
  assert.equal(
    fs.readFileSync(
      path.join(shared, 'wrapper/dists/gradle-test-bin/complete/gradle-test/bin/gradle'),
      'utf8',
    ),
    'distribution',
  );
  assert.equal(
    fs.existsSync(
      path.join(shared, 'wrapper/dists/gradle-test-bin/complete/gradle-test-bin.zip.lck'),
    ),
    false,
  );
  assert.equal(fs.existsSync(path.join(shared, 'wrapper/dists/gradle-other-bin/partial')), false);
  assert.ok(fs.readdirSync(path.join(home, '.df-previous-downloads')).length);
});
test('存活 daemon 阻止旧目录迁移，不删除正在使用的数据', (t) => {
  const root = temporary(t),
    home = path.join(root, 'private'),
    shared = path.join(root, 'shared');
  const original = write(home, 'caches/modules-2/metadata.bin', 'original');
  write(home, `daemon/9.3.1/daemon-${process.pid}.out.log`, 'active');
  assert.throws(
    () => prepareGradleDownloadCaches(home, { DF_GRADLE_DOWNLOAD_CACHE_ROOT: shared }),
    /停止.*daemon/u,
  );
  assert.equal(fs.readFileSync(original, 'utf8'), 'original');
  assert.equal(fs.lstatSync(path.dirname(original)).isSymbolicLink(), false);
});
test('拒绝整体共享 home、不同缓存指向和自引用', (t) => {
  const root = temporary(t),
    home = path.join(root, 'private'),
    shared = path.join(root, 'shared');
  assert.throws(
    () => prepareGradleDownloadCaches(home, { DF_GRADLE_DOWNLOAD_CACHE_ROOT: home }),
    /私有 home/u,
  );
  fs.mkdirSync(shared, { recursive: true });
  fs.symlinkSync(shared, home, process.platform === 'win32' ? 'junction' : 'dir');
  assert.throws(
    () => prepareGradleDownloadCaches(home, { DF_GRADLE_DOWNLOAD_CACHE_ROOT: shared }),
    /整体链接/u,
  );
  fs.rmSync(home);
  fs.mkdirSync(path.join(home, 'wrapper'), { recursive: true });
  fs.symlinkSync(
    shared,
    path.join(home, 'wrapper/dists'),
    process.platform === 'win32' ? 'junction' : 'dir',
  );
  assert.throws(
    () =>
      prepareGradleDownloadCaches(home, {
        DF_GRADLE_DOWNLOAD_CACHE_ROOT: path.join(root, 'different'),
      }),
    /不同指向/u,
  );
});
test('并发初始化同一 home 保持下载链接一致', async (t) => {
  const root = temporary(t),
    home = path.join(root, 'private'),
    shared = path.join(root, 'shared');
  const script = `import {prepareGradleDownloadCaches} from ${JSON.stringify(pathToFileURL(path.join(codeRoot, 'scripts/development/cache/gradle-download-cache.mjs')).href)};prepareGradleDownloadCaches(${JSON.stringify(home)},{DF_GRADLE_DOWNLOAD_CACHE_ROOT:${JSON.stringify(shared)}});`;
  await Promise.all(
    [0, 1, 2].map(
      () =>
        new Promise((resolve, reject) => {
          const child = spawn(process.execPath, ['--input-type=module', '-e', script], {
            stdio: ['ignore', 'pipe', 'pipe'],
          });
          let error = '';
          child.stderr.on('data', (chunk) => {
            error += chunk;
          });
          child.once('error', reject);
          child.once('close', (status) => (status === 0 ? resolve() : reject(new Error(error))));
        }),
    ),
  );
  assert.equal(
    fs.realpathSync(path.join(home, 'caches/modules-2')),
    fs.realpathSync(path.join(shared, 'caches/modules-2')),
  );
});
test('两个 checkout 保持各自 Gradle home、镜像配置和临时状态', async (t) => {
  const root = temporary(t),
    shared = path.join(root, 'shared'),
    product = path.basename(path.dirname(codeRoot)),
    environments = [];
  for (const name of ['first', 'second']) {
    const code = path.join(root, name, 'products', product, 'code');
    fs.mkdirSync(path.join(code, 'scripts'), { recursive: true });
    fs.mkdirSync(path.join(code, 'scripts/toolchain/scripts'), { recursive: true });
    for (const directory of ['scripts/runtime', 'scripts/development']) {
      fs.cpSync(path.join(codeRoot, directory), path.join(code, directory), { recursive: true });
    }
    fs.copyFileSync(
      path.join(codeRoot, 'scripts/toolchain/scripts/turbo.mjs'),
      path.join(code, 'scripts/toolchain/scripts/turbo.mjs'),
    );
    const { localEnvironment: environment } = await import(
      pathToFileURL(path.join(code, 'scripts/runtime/local-environment.mjs'))
    );
    const env = environment({ DF_GRADLE_DOWNLOAD_CACHE_ROOT: shared }, code);
    environments.push(env);
    assert.equal(
      environment(env, code).DF_GRADLE_DOWNLOAD_CACHE_ROOT,
      env.DF_GRADLE_DOWNLOAD_CACHE_ROOT,
    );
  }
  assert.notEqual(environments[0].GRADLE_USER_HOME, environments[1].GRADLE_USER_HOME);
  assert.equal(
    environments[0].DF_GRADLE_DOWNLOAD_CACHE_ROOT,
    environments[1].DF_GRADLE_DOWNLOAD_CACHE_ROOT,
  );
  assert.notEqual(environments[0].TMPDIR, environments[1].TMPDIR);
});
