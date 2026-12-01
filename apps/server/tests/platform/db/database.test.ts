import type { Pool } from 'pg';
import { afterEach, expect, it, vi } from 'vitest';

import { __setPoolForTests, closeDatabase } from '../../../src/platform/db/database.js';

afterEach(() => {
  __setPoolForTests(null);
});

it('关闭数据库时释放现有连接池并清空引用', async () => {
  const end = vi.fn(async () => {});
  __setPoolForTests({ end } as unknown as Pool);

  await closeDatabase();
  await closeDatabase();

  expect(end).toHaveBeenCalledOnce();
});
