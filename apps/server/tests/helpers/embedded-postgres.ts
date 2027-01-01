import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import EmbeddedPostgres from 'embedded-postgres';
import pg from 'pg';
import type { Pool } from 'pg';

import { POSTGRES_MIGRATIONS, runPostgresMigrations } from '../../src/platform/db/migrations.js';

/**
 * Real PostgreSQL (embedded-postgres) testing infrastructure: Running real migration chains to build the schema.
 * For testing the behavior of repositories with structure reconciliation and dependency on real locks, isolation, and conflict semantics.
 */

export interface EmbeddedPostgresDatabase {
  readonly pool: Pool;
  stop(): Promise<void>;
}

/** Track the socket from the first connection. If SQL fails, pg-pool will first remove the client from totalCount, and then disconnect asynchronously. */
export function trackPoolConnections(pool: Pool) {
  const sockets = new Set<Promise<void>>();
  pool.on('connect', (client) => {
    const closed = new Promise<void>((resolve) => client.once('end', resolve));
    sockets.add(closed);
    void closed.then(() => sockets.delete(closed));
  });
  return {
    pool,
    async close() {
      await pool.end();
      await Promise.all(sockets);
    },
  };
}

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.unref();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (!address || typeof address === 'string') {
        reject(new Error('无法分配空闲端口'));
        return;
      }
      server.close(() => resolve(address.port));
    });
  });
}

export function createCluster(databaseDir: string, port: number) {
  return new EmbeddedPostgres({
    databaseDir,
    user: 'postgres',
    password: 'postgres',
    port,
    // initdb reads both LANG and all LC_* variables simultaneously; restricted processes like Codex/CI may inherit variables that do not exist in the host.
    // UTF-8 locale, causing failure before the database is even created. The test schema does not rely on local sorting rules, fixed C
    // The use of locale and UTF-8 encoding ensures stability across different hosts, and avoids the default setting of SQL_ASCII.
    initdbFlags: ['--locale=C', '--encoding=UTF8'],
    persistent: false,
    onLog: () => {},
    onError: () => {},
  });
}
/** Launch Postgres with an independent data directory, perform migration, return to the connection pool, and shut down functions. */
export async function startEmbeddedPostgres(
  options: { migrate?: boolean | 'preContraction' } = {},
): Promise<EmbeddedPostgresDatabase> {
  const port = await freePort();
  const databaseDir = mkdtempSync(join(tmpdir(), 'pressay-embedded-pg-'));
  const postgres = createCluster(databaseDir, port);
  let started = false;
  let tracked: ReturnType<typeof trackPoolConnections> | undefined;
  try {
    // CLI probes and focused tests still initialize directly. A coverage run
    // clones only an unstarted, empty cluster, never migrated or user data.
    const template = process.env['VITEST']
      ? (await import('vitest')).inject('pressayBlankCluster')
      : undefined;
    if (template) cpSync(template, databaseDir, { recursive: true });
    else await postgres.initialise();
    await postgres.start();
    started = true;
    tracked = trackPoolConnections(
      new pg.Pool({
        host: '127.0.0.1',
        port,
        user: 'postgres',
        password: 'postgres',
        database: 'postgres',
        options: '-c timezone=UTC',
      }),
    );
    if (options.migrate !== false)
      await runPostgresMigrations(
        tracked.pool,
        options.migrate === 'preContraction'
          ? POSTGRES_MIGRATIONS.filter((m) => m.id < '0112')
          : POSTGRES_MIGRATIONS,
      );
  } catch (error) {
    if (tracked) await tracked.close().catch(() => undefined);
    if (started) await postgres.stop().catch(() => undefined);
    rmSync(databaseDir, { recursive: true, force: true });
    throw error;
  }

  const ready = tracked;

  return {
    pool: ready.pool,
    async stop() {
      const failures: unknown[] = [];
      try {
        await ready.close();
      } catch (error) {
        failures.push(error);
      }
      try {
        await postgres.stop();
      } catch (error) {
        failures.push(error);
      } finally {
        rmSync(databaseDir, { recursive: true, force: true });
      }
      if (failures.length > 0) throw new AggregateError(failures, '关闭 embedded PostgreSQL 失败');
    },
  };
}
