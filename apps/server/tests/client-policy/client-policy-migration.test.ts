import { expect, it, onTestFinished, vi } from 'vitest';

import { runPostgresMigrations } from '../../src/platform/db/migrations.js';
import { startEmbeddedPostgres } from '../helpers/embedded-postgres.js';

it('旧 Android 策略导入两个 Android 渠道，重跑迁移保留对 Google Play 版本线的修改', async () => {
  vi.stubEnv(
    'DF_CLIENT_POLICY',
    JSON.stringify({
      'pressay-android': { minimumVersion: null, recommendedVersion: '2.1.0' },
    }),
  );
  onTestFinished(() => {
    vi.unstubAllEnvs();
  });

  const database = await startEmbeddedPostgres({ migrate: false });
  onTestFinished(() => database.stop());
  const { pool } = database;

  const readVersionLines = async () => {
    const { rows } = await pool.query<{
      kind: string;
      minimum_version: string;
      recommended_version: string;
    }>('SELECT kind, minimum_version, recommended_version FROM client_version_policies');
    return Object.fromEntries(
      rows.map((row) => [
        row.kind,
        {
          minimumVersion: row.minimum_version,
          recommendedVersion: row.recommended_version,
        },
      ]),
    );
  };

  await runPostgresMigrations(pool);

  const importedVersionLines = {
    'pressay-android-direct': { minimumVersion: '0.0.0', recommendedVersion: '2.1.0' },
    'pressay-android-play': { minimumVersion: '0.0.0', recommendedVersion: '2.1.0' },
    'pressay-harmony': { minimumVersion: '0.0.0', recommendedVersion: '0.0.0' },
    'pressay-ios': { minimumVersion: '0.0.0', recommendedVersion: '0.0.0' },
    'pressay-macos': { minimumVersion: '0.0.0', recommendedVersion: '0.0.0' },
    'pressay-windows': { minimumVersion: '0.0.0', recommendedVersion: '0.0.0' },
  };

  expect(await readVersionLines()).toEqual(importedVersionLines);

  await pool.query(
    "UPDATE client_version_policies SET minimum_version = '1.1.0' WHERE kind = 'pressay-android-play'",
  );
  vi.stubEnv('DF_CLIENT_POLICY', '已退役的配置');
  await runPostgresMigrations(pool);

  expect(await readVersionLines()).toEqual({
    ...importedVersionLines,
    'pressay-android-play': { minimumVersion: '1.1.0', recommendedVersion: '2.1.0' },
  });
});
