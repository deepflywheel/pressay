import { test } from 'vitest';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  assertPressayReleaseSupport,
  candidateClients,
  verifyWebsiteArchive,
  verifyReleaseArchives,
} from './release-inputs.mjs';
import { release } from './acceptance.mjs';
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');
function archive(t, files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'df-frozen-release-'));
  t.onTestFinished(() => fs.rmSync(root, { recursive: true, force: true }));
  const input = path.join(root, 'input');
  fs.mkdirSync(input);
  for (const [name, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(input, name)), { recursive: true });
    fs.writeFileSync(path.join(input, name), content);
  }
  fs.writeFileSync(
    path.join(input, 'checksums.sha256'),
    Object.entries(files)
      .map(([name, bytes]) => `${sha(bytes)}  ${name}`)
      .join('\n') + '\n',
  );
  const file = path.join(root, 'candidate.tgz');
  const pack = () =>
    execFileSync('tar', ['-czf', file, '-C', input, '.'], {
      env: { ...process.env, COPYFILE_DISABLE: '1' },
    });
  pack();
  return { file, input, pack };
}
test('官网读取实际冻结归档并拒绝损坏、漏项与链接，不触发构建', (t) => {
  const releaseArchive = archive(t, {
    'index.html': '<html>candidate</html>',
    'en/index.html': '<html>en</html>',
  });
  assert.doesNotThrow(() => verifyWebsiteArchive(releaseArchive.file));
  fs.writeFileSync(path.join(releaseArchive.input, 'index.html'), 'changed');
  releaseArchive.pack();
  assert.throws(() => verifyWebsiteArchive(releaseArchive.file), /摘要不符/u);
  fs.writeFileSync(path.join(releaseArchive.input, 'index.html'), '<html>candidate</html>');
  fs.writeFileSync(path.join(releaseArchive.input, 'extra.html'), 'unlisted');
  releaseArchive.pack();
  assert.throws(() => verifyWebsiteArchive(releaseArchive.file), /穷尽/u);
  fs.rmSync(path.join(releaseArchive.input, 'extra.html'));
  fs.symlinkSync('index.html', path.join(releaseArchive.input, 'alias.html'));
  releaseArchive.pack();
  assert.throws(() => verifyWebsiteArchive(releaseArchive.file), /链接/u);
});
test('后台复用正式部署包判据并绑定产品与 HEAD，不能只校验外部摘要', async (t) => {
  const head = 'a'.repeat(40);
  const releaseArchive = archive(t, {
    'manifest.json': JSON.stringify({
      schemaVersion: 1,
      stage: 'prod',
      entry: 'bin/start',
      platform: 'linux-x64',
      product: 'pressay',
      gitRef: head,
      releaseId: 'fixture',
      apps: {},
      ciphertext: {},
    }),
    ...Object.fromEntries(
      ['start', 'migrate', 'healthcheck', 'drain'].map((name) => [`bin/${name}`, '#!/bin/sh\n']),
    ),
  });
  const candidate = {
    head,
    platforms: ['backend'],
    platformInputs: { backend: { archive: releaseArchive.file } },
  };
  await assert.doesNotReject(verifyReleaseArchives(candidate, (value) => value));
  await assert.rejects(
    verifyReleaseArchives({ ...candidate, head: 'b'.repeat(40) }, (value) => value),
    /候选 HEAD/u,
  );
});
test('每个平台声明真实输入，iOS 在重型验收前明确失败，Android 必须冻结 APK、校验文件与清单', async () => {
  for (const platform of ['ios']) {
    await assert.rejects(
      release({
        inputs: { candidate: { value: { platforms: [platform] } } },
        execute: () => {
          throw new Error('不应启动验收');
        },
      }),
      /尚未接入/u,
    );
  }
  for (const platform of ['macos', 'windows', 'backend', 'web']) {
    assert.throws(() => assertPressayReleaseSupport({ platforms: [platform] }), /实际候选输入/u);
    const key = ['backend', 'web'].includes(platform) ? 'archive' : 'manifest';
    assert.doesNotThrow(() =>
      assertPressayReleaseSupport({
        platforms: [platform],
        platformInputs: { [platform]: { [key]: 'frozen' } },
      }),
    );
  }
  const files = { apk: 'a.apk', checksum: 'a.apk.sha256', feed: 'latest-android.yml' };
  assert.doesNotThrow(() =>
    assertPressayReleaseSupport({ platforms: ['android'], platformInputs: { android: { files } } }),
  );
  for (const missing of Object.keys(files)) {
    const partial = { ...files, [missing]: undefined };
    assert.throws(
      () =>
        assertPressayReleaseSupport({
          platforms: ['android'],
          platformInputs: { android: { files: partial } },
        }),
      /android 实际候选输入/u,
    );
  }
});

test('实际候选的发布预检保留 Android 移动端范围，每个客户端仅执行一次', () => {
  assert.deepEqual(candidateClients({ platforms: ['web', 'android'] }), ['android']);
  assert.deepEqual(candidateClients({ platforms: ['backend', 'web', 'windows', 'android'] }), [
    'windows',
    'android',
  ]);
  assert.deepEqual(candidateClients({ platforms: ['backend', 'web'] }), []);
});
