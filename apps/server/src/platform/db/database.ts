import pg from 'pg';
import type { Pool, PoolClient } from 'pg';

import { getServerEnv } from '../../config/env.js';
import { logServerEvent } from '../logger.js';
import { runPostgresMigrations } from './migrations.js';

/**
 * Data layer.
 *
 * All persistent state of the server is stored in the current independent PostgreSQL database (see
 * the product behavior). All SQL statements are stored in the repository.
 * This document is responsible for connecting the pool, migration orchestration, and transaction primitives.
 */

let pool: Pool | null = null;

/**
 * Create a connection pool and set up error monitoring for idle connections.
 *
 * Database restart, maintenance window, or primary/secondary switch may cause idle connections in the pool to receive disconnection errors; PostgreSQL treats them as part of the pool.
 * `error` An event was thrown, and when there was no listening, the EventEmitter directly threw an uncaught exception, causing the entire process to exit.
 * The in-travel narration is lost. PG has removed the faulty connection from the pool, and a new connection will be created for the next query.
 * Record only one event; do not retry or ignore errors in ongoing queries.
 */
export function createDatabasePool(connectionString: string): Pool {
  const next = new pg.Pool({
    connectionString,
    // Bound both opening a connection and waiting in the pool queue.
    connectionTimeoutMillis: 10_000,
    application_name: process.env.PRESSAY_SERVER_SERVICE_NAME ?? 'pressay-server',
    // All within the library use UTC; the ISO strings on the wire are converted by the repository layer.
    options: '-c timezone=UTC',
  });
  next.on('error', (error) => {
    logServerEvent('error', { eventName: 'database.pool.idle_client_error', error });
  });
  return next;
}

export function getPool(): Pool {
  pool ??= createDatabasePool(getServerEnv().databaseUrl);
  return pool;
}

/** Called at startup: Perform migration. If it fails, terminate the process directly. Returns the ID of the newly executed migration. */
export async function initializeDatabase(): Promise<readonly string[]> {
  return runPostgresMigrations(getPool());
}

export async function closeDatabase(): Promise<void> {
  const current = pool;
  pool = null;
  await current?.end();
}

/**
 * Transaction primitives. Write operations such as quota changes, audits, and account deletions must be successful as a whole or roll back as a whole.
 * All executions shall be carried out via the same connection through this function.
 */
/** The storage layer can be executed on pools or transaction connections; multi-table writes within a transaction must share the same client. */
export type DbClient = Pool | PoolClient;

export async function withTransaction<T>(run: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await getPool().connect();
  try {
    await client.query('BEGIN');
    const result = await run(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    try {
      await client.query('ROLLBACK');
    } catch {
      // Retain the original error if the rollback fails.
    }
    throw error;
  } finally {
    client.release();
  }
}

// Keys 1 and 2 in this namespace belong to migrations and analytics.
const maintenanceKeys = { billing: 3, feedback: 4 } as const;

/** Skip a concurrent sweep without holding a transaction across pages or object-store calls. */
export async function runExclusiveMaintenance(
  name: keyof typeof maintenanceKeys,
  run: (client: PoolClient) => Promise<void>,
): Promise<void> {
  const client = await getPool().connect();
  const key = maintenanceKeys[name];
  let discard = true;
  // A disconnect between queries also releases the session lock. The next
  // database operation must fail on this client, never continue on a new one.
  const disconnected = (error: Error) => {
    logServerEvent('error', { eventName: 'database.maintenance.disconnected', error });
  };
  client.on('error', disconnected);
  try {
    const lock = await client.query<{ acquired: boolean }>(
      'SELECT pg_try_advisory_lock(740004, $1) AS acquired',
      [key],
    );
    if (lock.rows[0]?.acquired) {
      await run(client);
      await client.query('SELECT pg_advisory_unlock(740004, $1)', [key]);
    }
    discard = false;
  } finally {
    client.off('error', disconnected);
    client.release(discard);
  }
}

/** For testing the connection pool of Postgres (pg-mem) in memory. */
export function __setPoolForTests(next: Pool | null): void {
  pool = next;
}
