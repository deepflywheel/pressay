import pg, { type Pool } from 'pg';
import { afterAll, beforeAll, beforeEach } from 'vitest';
import { __setPoolForTests } from '../../src/platform/db/database.js';
import { runPostgresMigrations } from '../../src/platform/db/migrations.js';
import {
  trackPoolConnections,
  startEmbeddedPostgres,
  type EmbeddedPostgresDatabase,
} from './embedded-postgres.js';

export interface TestPostgresDatabase {
  readonly pool: Pool;
}

/** The migration upgrade scenario requires a truly empty library; the caller is responsible for stopping in the finally block. */
export function createEmptyDatabase(): Promise<EmbeddedPostgresDatabase> {
  return startEmbeddedPostgres({ migrate: false });
}

/**
 * A temporary PostgreSQL cluster per file; the full migration is performed only once, serving as an unwriteable template.
 * Copy an independent database from the template and rebuild the seed, preserving all real constraints, triggers, locks, and rollbacks.
 * Do not use SQL approximations or JavaScript snapshots of pg-mem as evidence for financial migration.
 */
export function useIsolatedDatabase(
  seed?: (database: TestPostgresDatabase) => Promise<void> | void,
): void {
  let cluster: EmbeddedPostgresDatabase | undefined;
  let currentPool: ReturnType<typeof trackPoolConnections> | undefined;

  beforeAll(async () => {
    cluster = await startEmbeddedPostgres({ migrate: false });
    await cluster.pool.query('CREATE DATABASE pressay_fixture_template');
    const template = trackPoolConnections(
      new pg.Pool({
        ...cluster.pool.options,
        password: cluster.pool.options.password,
        database: 'pressay_fixture_template',
      }),
    );
    try {
      await runPostgresMigrations(template.pool);
    } finally {
      await template.close();
    }
  }, 30000);

  beforeEach(async () => {
    if (!cluster) throw new Error('PostgreSQL test cluster was not initialized');
    if (currentPool) await currentPool.close();
    currentPool = undefined;
    __setPoolForTests(null);
    await cluster.pool.query('DROP DATABASE IF EXISTS pressay_fixture_case');
    await cluster.pool.query(
      'CREATE DATABASE pressay_fixture_case TEMPLATE pressay_fixture_template',
    );
    currentPool = trackPoolConnections(
      new pg.Pool({
        ...cluster.pool.options,
        password: cluster.pool.options.password,
        database: 'pressay_fixture_case',
      }),
    );
    __setPoolForTests(currentPool.pool);
    await seed?.({ pool: currentPool.pool });
  }, 30000);

  afterAll(async () => {
    __setPoolForTests(null);
    try {
      if (currentPool) await currentPool.close();
    } finally {
      await cluster?.stop();
    }
  }, 30000);
}
