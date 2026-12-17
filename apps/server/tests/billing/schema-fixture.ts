import { afterAll, beforeEach } from 'vitest';
import { __setPoolForTests } from '../../src/platform/db/database.js';
import {
  startEmbeddedPostgres,
  type EmbeddedPostgresDatabase,
} from '../helpers/embedded-postgres.js';

declare module 'vitest' {
  interface TaskMeta {
    legacyCommands?: boolean;
  }
}

// Only tests that seed historical Stripe commands need the schema before 0112.
export const legacyCommands = { meta: { legacyCommands: true } };

export function useBillingSchemas(select: (db: EmbeddedPostgresDatabase) => void) {
  let current: EmbeddedPostgresDatabase | undefined;
  let legacy: EmbeddedPostgresDatabase | undefined;
  beforeEach(async ({ task }) => {
    const database = task.meta.legacyCommands
      ? (legacy ??= await startEmbeddedPostgres({ migrate: 'preContraction' }))
      : (current ??= await startEmbeddedPostgres());
    __setPoolForTests(database.pool);
    select(database);
  }, 60000);
  afterAll(async () => {
    __setPoolForTests(null);
    await Promise.all([current?.stop(), legacy?.stop()]);
  }, 60000);
}
