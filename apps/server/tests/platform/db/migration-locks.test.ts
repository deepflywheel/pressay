import pg from 'pg';
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest';

vi.mock('../../../src/platform/logger.js', () => ({ logServerEvent: vi.fn() }));

import {
  MIGRATION_LOCK_TIMEOUT,
  runPostgresMigrations,
  type Migration,
} from '../../../src/platform/db/migrations.js';
import {
  trackPoolConnections,
  startEmbeddedPostgres,
  type EmbeddedPostgresDatabase,
} from '../../helpers/embedded-postgres.js';

let database: EmbeddedPostgresDatabase;
let connectionString: string;

beforeAll(async () => {
  database = await startEmbeddedPostgres({ migrate: false });
  connectionString = `postgres://postgres:postgres@127.0.0.1:${database.pool.options.port}/postgres`;
  await database.pool.query('CREATE TABLE lock_fixture (id integer PRIMARY KEY, note text)');
  await database.pool.query(
    'INSERT INTO lock_fixture SELECT g, g::text FROM generate_series(1, 200) g',
  );
});

// The test case shares a library and the execution order is random: The probe ID registered by other test cases will be considered as "updated version executed", thereby changing the judgment of this test case.
afterEach(async () => {
  await database.pool.query("DELETE FROM schema_migrations WHERE id LIKE '900%'");
});

afterAll(async () => {
  await database.stop();
});

it('拿不到表锁时迁移在锁等待上限内失败并回滚，不无限排队；连接归还后不带走超时设置', async () => {
  const holder = new pg.Client({ connectionString });
  await holder.connect();
  const { pool, close } = trackPoolConnections(new pg.Pool({ connectionString, max: 1 }));
  try {
    // Simulate a long transaction: Hold the table lock, DDL requires ACCESS EXCLUSIVE and can only queue.
    await holder.query('BEGIN');
    await holder.query('LOCK TABLE lock_fixture IN SHARE MODE');
    const ddl: Migration = {
      id: '9001_lock_probe',
      statements: ['ALTER TABLE lock_fixture ADD COLUMN extra text'],
    };
    const startedAt = Date.now();

    await expect(runPostgresMigrations(pool, [ddl])).rejects.toThrow(
      /lock timeout|9001_lock_probe/u,
    );
    const waitedMs = Date.now() - startedAt;

    expect(waitedMs).toBeLessThan(Number.parseInt(MIGRATION_LOCK_TIMEOUT, 10) * 1000 + 3000);

    const registered = await database.pool.query(
      "SELECT 1 FROM schema_migrations WHERE id = '9001_lock_probe'",
    );

    expect(registered.rows).toHaveLength(0);
    // The same pool connection returned to the business: session timeout has been resolved.
    const settings = await pool.query<{ lock: string; statement: string }>(
      `SELECT current_setting('lock_timeout') AS lock, current_setting('statement_timeout') AS statement`,
    );

    expect(settings.rows[0]).toEqual({ lock: '0', statement: '0' });
  } finally {
    await holder.query('ROLLBACK');
    await holder.end();
    await close();
  }
});

it('concurrent 迁移不包事务以 CONCURRENTLY 建索引，持有普通读写的事务不被阻塞', async () => {
  const { pool, close } = trackPoolConnections(new pg.Pool({ connectionString, max: 2 }));
  const writer = new pg.Client({ connectionString });
  await writer.connect();
  try {
    const index: Migration = {
      id: '9002_concurrent_index',
      concurrent: true,
      statements: [
        'CREATE INDEX CONCURRENTLY IF NOT EXISTS lock_fixture_note_idx ON lock_fixture (note)',
      ],
    };

    await expect(runPostgresMigrations(pool, [index])).resolves.toEqual(['9002_concurrent_index']);

    const valid = await database.pool.query(
      `SELECT i.indisvalid FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid WHERE c.relname = 'lock_fixture_note_idx'`,
    );

    expect(valid.rows).toEqual([{ indisvalid: true }]);
    // Online writing during index creation is allowed: the writer does not need to wait for migration.
    await writer.query("UPDATE lock_fixture SET note = 'after' WHERE id = 1");

    await expect(runPostgresMigrations(pool, [index])).resolves.toEqual([]);
  } finally {
    await writer.end();
    await close();
  }
});

it('concurrent 迁移里混入普通 DDL 即拒绝执行且不登记', async () => {
  const { pool, close } = trackPoolConnections(new pg.Pool({ connectionString, max: 1 }));
  try {
    const mixed: Migration = {
      id: '9003_mixed_concurrent',
      concurrent: true,
      statements: ['ALTER TABLE lock_fixture ADD COLUMN mixed text'],
    };

    await expect(runPostgresMigrations(pool, [mixed])).rejects.toThrow(/只允许 CONCURRENTLY/u);

    const registered = await database.pool.query(
      "SELECT 1 FROM schema_migrations WHERE id = '9003_mixed_concurrent'",
    );

    expect(registered.rows).toHaveLength(0);
  } finally {
    await close();
  }
});

it('concurrent 建唯一索引因重复值失败时删除遗留的无效索引且不登记，修正数据后重跑成功', async () => {
  const { pool, close } = trackPoolConnections(new pg.Pool({ connectionString, max: 1 }));
  const indexState = async (): Promise<{ indisvalid: boolean }[]> =>
    (
      await database.pool.query<{ indisvalid: boolean }>(
        `SELECT i.indisvalid FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid WHERE c.relname = 'dup_fixture_key'`,
      )
    ).rows;
  try {
    await database.pool.query('CREATE TABLE dup_fixture (id integer PRIMARY KEY, k text)');
    await database.pool.query("INSERT INTO dup_fixture VALUES (1, 'a'), (2, 'a'), (3, 'b')");
    const unique: Migration = {
      id: '9004_unique_concurrent',
      concurrent: true,
      statements: [
        'CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS dup_fixture_key ON dup_fixture (k)',
      ],
    };
    // First, confirm the premise: PostgreSQL indeed leaves an index with indisvalid=false after a CONCURRENTLY failure.
    await expect(database.pool.query(unique.statements[0]!)).rejects.toThrow(
      /could not create unique index/u,
    );
    expect(await indexState()).toEqual([{ indisvalid: false }]);

    await database.pool.query('DROP INDEX dup_fixture_key');

    await expect(runPostgresMigrations(pool, [unique])).rejects.toThrow(/9004_unique_concurrent/u);
    // If not cleaned up, IF NOT EXISTS will skip this invalid index during rerun and mark the migration as completed.
    expect(await indexState()).toEqual([]);

    const registered = await database.pool.query(
      "SELECT 1 FROM schema_migrations WHERE id = '9004_unique_concurrent'",
    );

    expect(registered.rows).toHaveLength(0);

    await database.pool.query("UPDATE dup_fixture SET k = 'c' WHERE id = 2");

    await expect(runPostgresMigrations(pool, [unique])).resolves.toEqual([
      '9004_unique_concurrent',
    ]);
    expect(await indexState()).toEqual([{ indisvalid: true }]);
  } finally {
    await close();
  }
});
