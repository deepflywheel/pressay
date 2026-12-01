import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';

process.env['NODE_ENV'] = 'development';

import { parseMigrateMode, runMigrate } from '../../../src/platform/db/migrate-command.js';
import { __setPoolForTests } from '../../../src/platform/db/database.js';
import {
  PressaySchemaIncompatibleError,
  POSTGRES_MIGRATIONS,
  listPendingPostgresMigrations,
} from '../../../src/platform/db/migrations.js';
import {
  startEmbeddedPostgres,
  type EmbeddedPostgresDatabase,
} from '../../helpers/embedded-postgres.js';

let database: EmbeddedPostgresDatabase;

beforeAll(async () => {
  database = await startEmbeddedPostgres({ migrate: false });
});

beforeEach(() => {
  __setPoolForTests(database.pool);
});

afterAll(async () => {
  __setPoolForTests(null);
  await database.stop();
});

it('只接受 apply 与 status，缺省为 apply', () => {
  expect(parseMigrateMode([])).toBe('apply');
  expect(parseMigrateMode(['status'])).toBe('status');
  expect(() => parseMigrateMode(['drop'])).toThrow(/用法/);
  expect(() => parseMigrateMode(['apply', 'extra'])).toThrow(/用法/);
});

it('status 只读列出待执行迁移，apply 执行后 status 变空；旧代码容忍排在末尾的更新迁移，拒绝夹在中间的未知 id', async () => {
  const allIds = POSTGRES_MIGRATIONS.map((migration) => migration.id);

  const pending = await runMigrate('status');

  expect(pending).toEqual({ mode: 'status', migrations: allIds });
  // Status: Registration form cannot be created. The read-only determination cannot change the determined object.
  const registry = await database.pool.query(
    `SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'schema_migrations'`,
  );

  expect(registry.rows).toHaveLength(0);

  expect(await runMigrate('apply')).toEqual({ mode: 'apply', migrations: allIds });
  expect(await runMigrate('status')).toEqual({ mode: 'status', migrations: [] });
  expect(await runMigrate('apply')).toEqual({ mode: 'apply', migrations: [] });

  // The newly released, migrated libraries contain unknown IDs at the end for the old releases. A zero-disruption release requires that the old tasks continue to run as usual.
  await database.pool.query(
    `INSERT INTO schema_migrations (id, checksum) VALUES ('9999_future', 'x')`,
  );

  await expect(listPendingPostgresMigrations(database.pool)).resolves.toEqual([]);
  expect(await runMigrate('apply')).toEqual({ mode: 'apply', migrations: [] });
  await database.pool.query(`DELETE FROM schema_migrations WHERE id = '9999_future'`);
  // The unknown id sandwiched between a known id cannot be proven to originate from status, as it is rejected similarly to startup.
  await database.pool.query(
    `INSERT INTO schema_migrations (id, checksum) VALUES ('0000_unknown_origin', 'x')`,
  );

  await expect(listPendingPostgresMigrations(database.pool)).rejects.toBeInstanceOf(
    PressaySchemaIncompatibleError,
  );
  await database.pool.query(`DELETE FROM schema_migrations WHERE id = '0000_unknown_origin'`);
});
