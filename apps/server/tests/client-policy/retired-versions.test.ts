import { expect, it, onTestFinished } from 'vitest';
import { createApp } from '../../src/app.js';
import {
  readClientPolicy,
  saveClientPolicy,
} from '../../src/data-access/client-policy.repository.js';
import { useIsolatedDatabase } from '../helpers/postgres-test-db.js';

useIsolatedDatabase();

it('仅将桌面与官网 APK 最低版本升至 1.4.0，旧版保留升级出口，临界版本进入常规会话校验', async () => {
  const app = await createApp();
  onTestFinished(() => app.close());
  const unaffected = ['pressay-android-play', 'pressay-ios', 'pressay-harmony'] as const;
  const initial = await Promise.all(unaffected.map(readClientPolicy));
  const lines = { minimumVersion: '1.4.0', recommendedVersion: '1.6.0' };
  for (const kind of ['pressay-macos', 'pressay-windows', 'pressay-android-direct'] as const) {
    await saveClientPolicy(kind, lines);
  }
  for (const [kind, old] of [
    ['pressay-macos', '1.3.1'],
    ['pressay-windows', '1.3.1'],
    ['pressay-android-direct', '1.1.0'],
    ['pressay-android', '1.1.0'],
  ] as const) {
    for (const [version, status] of [
      [old, 'unsupported'],
      ['1.4.0', 'deprecated'],
      ['1.6.0', 'supported'],
    ]) {
      const headers = { 'x-df-client': kind + '/' + version };
      const policy = await app.inject({ url: '/api/client-policy', headers });
      expect(policy.statusCode).toBe(200);
      expect(policy.json()).toEqual({
        ...lines,
        status,
        downloadUrl: 'https://pressay.ai/en/download/',
      });
      const business = await app.inject({ url: '/api/v1/me', headers });
      // A supported but signed-out client reaches the ordinary session check.
      expect(business.statusCode).toBe(version === old ? 403 : 401);
      expect(business.json().code).toBe(version === old ? 'client_unsupported' : 'unauthorized');
    }
  }
  expect(await Promise.all(unaffected.map(readClientPolicy))).toEqual(initial);
});
