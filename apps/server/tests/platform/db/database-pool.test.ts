import pg from 'pg';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';

const logServerEvent = vi.hoisted(() => vi.fn());
vi.mock('../../../src/platform/logger.js', () => ({ logServerEvent }));

import { createDatabasePool } from '../../../src/platform/db/database.js';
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
});

afterAll(async () => {
  await database.stop();
});

it('空闲连接被数据库断开时只记事件不崩进程，下一次查询自动换新连接', async () => {
  const { pool, close } = trackPoolConnections(createDatabasePool(connectionString));
  try {
    const before = await pool.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
    const pid = before.rows[0]!.pid;

    // Simulate RDS maintenance restart or primary/secondary switch: The server actively disconnects the idle connection in the pool.
    // When there is no error monitoring, this step will end the entire test process without capturing any exceptions.
    const admin = new pg.Client({ connectionString });
    await admin.connect();
    try {
      await admin.query('SELECT pg_terminate_backend($1)', [pid]);
    } finally {
      await admin.end();
    }
    await vi.waitFor(() => {
      expect(logServerEvent).toHaveBeenCalledWith(
        'error',
        expect.objectContaining({
          eventName: 'database.pool.idle_client_error',
        }),
      );
    });

    const after = await pool.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');

    expect(after.rows[0]!.pid).not.toBe(pid);
  } finally {
    await close();
  }
});
