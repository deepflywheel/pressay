import { productRepository } from '../../src/data-access/product.repository.js';
import { describe, expect, it, vi } from 'vitest';
import { createApp } from '../../src/app.js';
import { sessionRepository } from '../../src/data-access/session.repository.js';
import { userRepository } from '../../src/data-access/user.repository.js';
import { adminService } from '../../src/modules/admin/service.js';
import { getPool } from '../../src/platform/db/database.js';
import { useIsolatedDatabase } from '../helpers/postgres-test-db.js';

useIsolatedDatabase();

describe('credit 能力退役', () => {
  it('迁移后的数据库不再保留钱包与折算字段', async () => {
    const tables = await getPool().query(
      "SELECT table_name FROM information_schema.tables WHERE table_name = 'credit_entries'",
    );

    expect(tables.rows).toEqual([]);

    const columns = await getPool().query(
      "SELECT column_name FROM information_schema.columns WHERE (table_name = 'cost_records' AND column_name = 'credits') OR (table_name = 'usage_records' AND column_name = 'funding')",
    );

    expect(columns.rows).toEqual([]);
  });

  it('账户与管理视图不返回 credit，赠送路由不存在', async () => {
    const user = await userRepository.findOrCreateByEmail('dev@df.test');
    const session = await sessionRepository.create(user.id, 3600);
    const app = await createApp();
    try {
      const headers = {
        'X-DF-Client': 'pressay-ios/1.2.1',
        authorization: `Bearer ${session.token}`,
      };
      const me = await app.inject({ method: 'GET', url: '/api/v1/me', headers });

      expect(me.statusCode).toBe(200);
      expect(me.json()).not.toHaveProperty('credits');

      const users = await adminService.users();

      expect(users.users[0]).not.toHaveProperty('creditBalance');
      expect(users.users[0]).not.toHaveProperty('creditsThisPeriod');
      // pg-mem does not support ordered-set aggregates; only non-time-consuming fields are verified here. Time-consuming fields are verified using real PostgreSQL in admin-timing.test.ts.
      const timing = vi.spyOn(productRepository, 'timingOverview').mockResolvedValueOnce({
        stopKeyToDeliveryMs: {
          sampleCount: 0,
          avgMs: null,
          minMs: null,
          maxMs: null,
          p80Ms: null,
          p90Ms: null,
          p95Ms: null,
        },
        stopKeyToFailedMs: { sampleCount: 0, avgMs: null, minMs: null, maxMs: null },
        clientLocalOver600MsSampleCount: 0,
        llmRetryDeliverySampleCount: 0,
        llmFailedDeliverySampleCount: 0,
        llmTimeoutDeliverySampleCount: 0,
        networkTransferOver400MsSampleCount: 0,
        stopKeyToAsrFinishedOver600MsSampleCount: 0,
        finalReceivedToDeliveryOver100MsSampleCount: 0,
        llmFailedDeliveryMaxMs: null,
        deliveryWithoutLlmFailureMaxMs: null,
        deliverySamples: [],
      });
      try {
        expect(await adminService.overview()).not.toHaveProperty('creditsThisPeriod');
      } finally {
        timing.mockRestore();
      }

      expect(
        app.hasRoute({ method: 'POST', url: '/api/v1/admin/users/:userId/credit-grants' }),
      ).toBe(false);
    } finally {
      await app.close();
    }
  });
});
