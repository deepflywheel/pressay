import type * as DatabaseModule from '../../src/platform/db/database.js';
import { describe, expect, it, vi } from 'vitest';

process.env['NODE_ENV'] = 'development';

// Database is completely unavailable: any query fails. Survival endpoints must still respond, while ready endpoints are downgraded accordingly.
vi.mock('../../src/platform/db/database.js', async (importOriginal) => ({
  ...(await importOriginal<typeof DatabaseModule>()),
  getPool: () => ({ query: () => Promise.reject(new Error('database unavailable')) }),
}));

import { LIVEZ_ENDPOINT, LIVEZ_RESPONSE_SCHEMA, READYZ_ENDPOINT } from '@pressay/contracts';

describe('存活端点', () => {
  it('[livez.no-dependency-probe] 数据库不可用时 /livez 仍返回 200，/readyz 返回 503', async () => {
    const { createApp } = await import('../../src/app.js');
    const app = await createApp();
    try {
      const live = await app.inject({ method: 'GET', url: LIVEZ_ENDPOINT.path });

      expect(live.statusCode).toBe(200);
      expect(LIVEZ_RESPONSE_SCHEMA.parse(live.json())).toEqual({ status: 'alive' });
      expect(live.headers['cache-control']).toBe('no-store');

      const ready = await app.inject({ method: 'GET', url: READYZ_ENDPOINT.path });

      expect(ready.statusCode).toBe(503);
    } finally {
      await app.close();
    }
  });
});
