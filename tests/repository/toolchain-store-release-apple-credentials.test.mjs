import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  resolveAppleApiCredentials as getApiCredentials,
  resolveAppleReleaseCredentials as getReleaseCredentials,
} from '../../scripts/toolchain/scripts/store-release/apple-credentials.mjs';
const APPLE_ISSUER = 'example-issuer';
const APPLE_STORE_KEYS = { 'fixture-host': 'STOREKEY01', 'other-fixture-host': 'STOREKEY02' };
const APPLE_NOTARIZATION_KEY = 'NOTARYKEY1';
const registry = {
  issuer: APPLE_ISSUER,
  storeKeys: APPLE_STORE_KEYS,
  notarizationKey: APPLE_NOTARIZATION_KEY,
  discoveryNode: 'fixture-host',
};
const resolveAppleApiCredentials = (profile, options) =>
  getApiCredentials(profile, { ...options, registry });
const resolveAppleReleaseCredentials = (profile, options) =>
  getReleaseCredentials(profile, { ...options, registry });

function fixture(t, keyId = APPLE_STORE_KEYS['other-fixture-host']) {
  const root = mkdtempSync(path.join(tmpdir(), 'df-apple-credentials-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const key = path.join(root, `AuthKey_${keyId}.p8`);
  writeFileSync(key, 'fixture, not a credential', { mode: 0o600 });
  return {
    key,
    root,
    env: { APPLE_API_KEY: key, APPLE_API_KEY_ID: keyId, APPLE_API_ISSUER: APPLE_ISSUER },
  };
}
test('节点只接受登记的 API Key，未登记节点与错误发行档案失败', (t) => {
  const { env } = fixture(t);
  assert.equal(
    resolveAppleApiCredentials('app-store', { env, nodeId: 'other-fixture-host' }).keyId,
    APPLE_STORE_KEYS['other-fixture-host'],
  );
  assert.deepEqual(
    resolveAppleReleaseCredentials('app-store', { env, nodeId: 'other-fixture-host' }).env,
    env,
  );
  assert.throws(
    () => resolveAppleReleaseCredentials('app-store', { env, nodeId: 'unknown' }),
    /未登记 app-store Key/u,
  );
  assert.throws(
    () => resolveAppleReleaseCredentials('app-store', { env, nodeId: null }),
    /非 macOS/u,
  );
  assert.throws(
    () => resolveAppleReleaseCredentials('app-store', { env, nodeId: 'fixture-host' }),
    /不匹配/u,
  );
  const other = fixture(t, APPLE_STORE_KEYS['fixture-host']).env;
  assert.equal(
    resolveAppleReleaseCredentials('app-store', { env: other, nodeId: 'fixture-host' }).env
      .APPLE_API_KEY_ID,
    other.APPLE_API_KEY_ID,
  );
  assert.throws(
    () => resolveAppleReleaseCredentials('app-store', { env: other, nodeId: 'other-fixture-host' }),
    /不匹配/u,
  );
  assert.throws(() => resolveAppleApiCredentials('unknown', { env }));
});
test('部分注入、错误 issuer、过宽权限与混合认证均拒绝', (t) => {
  const { key, env } = fixture(t);
  for (const change of [
    { APPLE_API_ISSUER: '' },
    { APPLE_API_ISSUER: 'wrong' },
    { APPLE_KEYCHAIN_PROFILE: 'other' },
    { APPLE_ID: 'fixture' },
  ]) {
    assert.throws(() =>
      resolveAppleApiCredentials('app-store', {
        env: { ...env, ...change },
        nodeId: 'other-fixture-host',
      }),
    );
  }
  chmodSync(key, 0o644);
  assert.throws(
    () => resolveAppleApiCredentials('app-store', { env, nodeId: 'other-fixture-host' }),
    /0600/u,
  );
});
test('仅登记节点可自动发现；缺失或多份发现不放行', (t) => {
  const { key } = fixture(t, APPLE_STORE_KEYS['fixture-host']);
  assert.equal(
    resolveAppleApiCredentials('app-store', {
      env: {},
      platform: 'darwin',
      nodeId: 'fixture-host',
      run: () => `${key}\n`,
    }).keyPath,
    key,
  );
  assert.throws(
    () =>
      resolveAppleApiCredentials('app-store', {
        env: {},
        platform: 'darwin',
        nodeId: 'fixture-host',
        run: () => '',
      }),
    /只能发现/u,
  );
  assert.throws(
    () =>
      resolveAppleApiCredentials('app-store', {
        env: {},
        platform: 'darwin',
        nodeId: 'other-fixture-host',
        run: () => {
          throw new Error('不应执行发现');
        },
      }),
    /未登记本地/u,
  );
});
test('公证使用 API Key 时校验发行档案并返回 notarytool 参数，未登记商店 Key 的节点也可使用', (t) => {
  const { key, env } = fixture(t, APPLE_NOTARIZATION_KEY);
  const result = resolveAppleReleaseCredentials('notarization', { env, nodeId: 'unknown' });
  assert.deepEqual(result.env, env);
  assert.deepEqual(result.notaryArgs, [
    '--key',
    key,
    '--key-id',
    APPLE_NOTARIZATION_KEY,
    '--issuer',
    APPLE_ISSUER,
  ]);
  assert.throws(
    () =>
      resolveAppleReleaseCredentials('notarization', {
        env: { ...env, APPLE_API_KEY_ID: 'wrong' },
      }),
    /不匹配/u,
  );
});
test('公证使用专用产品 Keychain 时只导出档案与路径，拒绝混用 API Key、商店操作和通用 Keychain', (t) => {
  const { root, env } = fixture(t, APPLE_NOTARIZATION_KEY);
  const keychain = path.join(root, 'pressay-release.keychain-db');
  writeFileSync(keychain, 'fixture', { mode: 0o600 });
  const keychainEnv = { APPLE_KEYCHAIN_PROFILE: 'fixture', APPLE_KEYCHAIN: keychain };
  assert.deepEqual(resolveAppleReleaseCredentials('notarization', { env: keychainEnv }), {
    source: 'keychain-profile',
    env: keychainEnv,
    notaryArgs: ['--keychain-profile', 'fixture', '--keychain', keychain],
  });
  assert.throws(
    () => resolveAppleReleaseCredentials('app-store', { env: keychainEnv }),
    /App Store/u,
  );
  assert.throws(
    () =>
      resolveAppleReleaseCredentials('notarization', {
        env: { ...keychainEnv, APPLE_API_KEY_ID: env.APPLE_API_KEY_ID },
      }),
    /同时/u,
  );
  assert.throws(
    () =>
      resolveAppleReleaseCredentials('notarization', {
        env: { ...keychainEnv, APPLE_KEYCHAIN: path.join(root, 'login.keychain-db') },
      }),
    /专用/u,
  );
});
