import { generateKeyPairSync } from 'node:crypto';
import { expect, it } from 'vitest';
import { loadServerEnv } from '../../src/config/env.js';
const { privateKey } = generateKeyPairSync('ec', {
  namedCurve: 'prime256v1',
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  publicKeyEncoding: { type: 'spki', format: 'pem' },
});
const config = {
  NODE_ENV: 'test',
  DF_APPLE_CLIENT_ID: 'com.deepflywheel.pressay.web',
  DF_APPLE_TEAM_ID: 'A1B2C3D4E5',
  DF_APPLE_KEY_ID: 'BKS35B9TS6',
  DF_APPLE_PRIVATE_KEY: privateKey.replaceAll('\n', '\\n'),
  DF_APPLE_REDIRECT_URI: 'https://test.trycloudflare.com/api/v1/auth/oauth/apple/callback',
};
it('接受转义的 PEM 内容和 HTTPS 隧道，拒绝路径、缺失配置和回环回调', () => {
  expect(loadServerEnv(config).DF_APPLE_CLIENT_ID).toBe(config.DF_APPLE_CLIENT_ID);
  expect(() => loadServerEnv({ ...config, DF_APPLE_PRIVATE_KEY: '/tmp/key.p8' })).toThrow(
    'DF_APPLE_PRIVATE_KEY',
  );
  expect(() => loadServerEnv({ ...config, DF_APPLE_KEY_ID: '' })).toThrow('DF_APPLE');
  expect(() =>
    loadServerEnv({
      ...config,
      DF_APPLE_REDIRECT_URI: 'http://127.0.0.1:10040/api/v1/auth/oauth/apple/callback',
    }),
  ).toThrow('DF_APPLE_REDIRECT_URI');
  expect(() =>
    loadServerEnv({
      ...config,
      DF_APPLE_REDIRECT_URI:
        'https://test.trycloudflare.com/api/v1/auth/oauth/apple/callback?next=evil',
    }),
  ).toThrow('DF_APPLE_REDIRECT_URI');
  expect(() => loadServerEnv({ ...config, NODE_ENV: 'production' })).toThrow(
    'DF_APPLE_REDIRECT_URI',
  );
});
