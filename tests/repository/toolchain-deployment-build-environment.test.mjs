import assert from 'node:assert/strict';
import test from 'node:test';
import { resolveBuildEnvironment } from '../../scripts/toolchain/scripts/deployment/build-environment.mjs';

test('官网构建保留已激活 feed 的完整 SemVer，包括预发布和构建后缀', () => {
  const registration = {
    buildEnvFeeds: {
      MAC_VERSION: 'https://example.test/mac.yml',
      WIN_VERSION: 'https://example.test/win.yml',
    },
  };
  const feeds = new Map([
    [registration.buildEnvFeeds.MAC_VERSION, "version: '1.0.0-beta.1+build.2'\nfiles: []\n"],
    [registration.buildEnvFeeds.WIN_VERSION, 'version: "0.9.0"\n'],
  ]);
  assert.deepEqual(resolveBuildEnvironment(registration, { readFeed: (url) => feeds.get(url) }), {
    MAC_VERSION: '1.0.0-beta.1+build.2',
    WIN_VERSION: '0.9.0',
  });
  assert.deepEqual(resolveBuildEnvironment({}), {});
});

test('缺失、非法或重复 feed 版本必须在构建前失败', () => {
  const registration = { buildEnvFeeds: { VERSION: 'https://example.test/latest.yml' } };
  for (const feed of [
    'files: []',
    'version: 1.0',
    'version: 1.0.0-beta..1',
    'version: 1.0.0\nversion: 2.0.0',
    'version: [1, 0, 0]',
  ]) {
    assert.throws(() => resolveBuildEnvironment(registration, { readFeed: () => feed }));
  }
  assert.throws(
    () =>
      resolveBuildEnvironment(registration, {
        readFeed: () => {
          throw new Error('feed unavailable');
        },
      }),
    /feed unavailable/u,
  );
});
